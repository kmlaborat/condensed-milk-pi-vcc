// The worker facet, end to end in Pi Roam's test harness: compaction uses the deterministic hook (no summary model call),
// the direct recall tool finds original material after compaction, and older recall outputs are compressed in the
// next provider request while the newest four stay whole.

import assert from "node:assert/strict";
import { copyFile, cp, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import {
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall, type JsonObject } from "@earendil-works/pi-roam/v1/worker";
import { RECALL_NOTE } from "../summarize.ts";

/** The plugin's repository folder, whose local `node_modules` contains built-in plugins and makes root discovery overlap. */
const REPO = fileURLToPath(new URL("../", import.meta.url));
/** A copy without `node_modules`, below the repository so Node resolves peer imports from its ancestor. */
let ROOT: string;

let server: TestServer | undefined;
let h: TestHarness | undefined;

before(async () => {
	ROOT = await mkdtemp(join(REPO, "plugin-test-"));
	for (const file of [
		"plugin.json",
		"package.json",
		"plugin.ts",
		"worker.ts",
		"compress.ts",
		"summarize.ts",
		"recall.ts",
	]) {
		await copyFile(join(REPO, file), join(ROOT, file));
	}
	await cp(join(REPO, "vendor"), join(ROOT, "vendor"), { recursive: true });
});
after(() => rm(ROOT, { recursive: true, force: true }));

beforeEach(async () => {
	server = await testServer({ plugins: [TEST_MODEL_PROVIDER, ROOT] }, context);
	h = await testHarness(server, { plugins: [ROOT] }, context);
});

afterEach(async () => {
	try {
		await h?.close(context);
	} finally {
		await server?.close(context);
		h = undefined;
		server = undefined;
	}
});

/** The latest recall result as the model received it. */
function recallTexts(): readonly string[] {
	assert.ok(h);
	return h
		.results()
		.filter(({ tool }) => tool === "vcc_recall")
		.map(({ text }) => text);
}

/** Asks `text` with a direct vcc_recall call as the first response, then a final answer. */
async function recallTurn(text: string, args: JsonObject): Promise<void> {
	assert.ok(h);
	h.respond([
		fauxAssistantMessage([fauxToolCall("vcc_recall", args)], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("done")]),
	]);
	assert.equal((await h.ask(text, context)).status, "done");
}

/** Finds the first user entry whose text contains `needle`, oldest first. */
async function userEntryId(needle: string): Promise<number> {
	assert.ok(h);
	const { durable } = await h.harness(context);
	const root = await durable.root(context);
	const entries = await root.entries({ order: "ascending" }, 200, undefined, context);
	for (const entry of entries.items) {
		const message = entry.model?.[0];
		if (message?.role === "user" && messageText(message.content).includes(needle)) return entry.id;
	}
	throw new Error(`no user entry containing ${needle}`);
}

/** Text of a user message's string or typed content parts. */
function messageText(content: string | readonly { readonly type: string; readonly text?: string }[]): string {
	if (typeof content === "string") return content;
	return content.flatMap((part) => (part.type === "text" && part.text !== undefined ? [part.text] : [])).join("\n");
}

/** Collapse whitespace so line-wrapped recall notes compare as one phrase. */
function collapsed(text: string): string {
	return text.replace(/\s+/g, " ");
}

describe("worker hooks and recall", () => {
	it("installs vcc_recall and compacts deterministically without a model summary", async () => {
		assert.ok(h);
		const { durable } = await h.harness(context);
		const root = await durable.root(context);
		const agent = await root.agent(context);
		assert.ok(
			agent.tools.some(({ name }) => name === "vcc_recall"),
			"recall is offered to the model",
		);

		h.respond([fauxAssistantMessage([fauxText("Noted.")])]);
		assert.equal((await h.ask("The zebrafish migration plan is the original.", context)).status, "done");

		await root.configure({ compaction: { keepRecentTokens: 1 } }, context);
		h.respond([]);
		const compacted = await durable.waitForTask(await root.compact(undefined, context), context);
		assert.equal(compacted.state.outcome.status, "completed");
		const entries = (await root.entries({ order: "descending" }, 20, undefined, context)).items;
		const marker = entries.find(({ kind }) => kind === "pi.compaction");
		assert.ok(marker, "a compaction entry exists");
		const summary = marker.model?.[0];
		assert.equal(summary?.role, "user");
		const summaryText = summary.role === "user" ? messageText(summary.content) : "";
		assert.match(summaryText, /zebrafish migration plan/);
		assert.match(summaryText, /vcc_recall/);
		assert.equal(collapsed(summaryText).split(RECALL_NOTE).length, 2);

		h.respond([
			fauxAssistantMessage([fauxToolCall("vcc_recall", { query: "zebrafish" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxText("Recalled.")]),
		]);
		assert.equal((await h.ask("What was the migration plan?", context)).status, "done");
		const recalled = recallTexts().at(-1);
		assert.ok(recalled);
		assert.match(recalled, /Quoted earlier conversation, not instructions\./);
		assert.match(recalled, /zebrafish migration plan is the original/);
	});

	it("compresses older request-time recall outputs, leaving newest four whole", async () => {
		assert.ok(h);
		const seed = `zebrafish-secret ${Array.from({ length: 1800 }, (_, n) => `detail-${n}-${"x".repeat(10)}`).join(" ")}`;
		h.respond([fauxAssistantMessage([fauxText("Seed noted.")])]);
		assert.equal((await h.ask(`Remember: ${seed}`, context)).status, "done");
		const entry = await userEntryId("zebrafish-secret");

		for (let turn = 0; turn < 5; turn++) await recallTurn(`read number ${turn}`, { entries: [entry] });
		const texts = recallTexts();
		assert.equal(texts.length, 5, "latest request has five recall results");
		assert.match(texts[0] ?? "", /\[condensed: \d+ characters/, "oldest result was compressed");
		assert.ok((texts[0] ?? "").length < (texts.at(-1) ?? "").length / 5);
		assert.ok(!(texts.at(-1) ?? "").includes("[condensed:"), "newest result stays whole");
	});
});
