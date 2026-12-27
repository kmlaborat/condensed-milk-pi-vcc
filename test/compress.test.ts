// Deterministic request compression: recent outputs stay whole, older outputs keep evidence and boundaries, git hints
// disappear without losing state, images and unchanged requests pass through.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Message } from "@earendil-works/pi-roam/v1/worker";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { compressMessages } from "../compress.ts";

function bash(id: string, command: string): Message {
	return fauxAssistantMessage([fauxToolCall("bash", { command }, { id })]);
}

function result(id: string, text: string, isError = false): Message {
	return {
		role: "toolResult",
		toolCallId: id,
		toolName: "bash",
		content: [{ type: "text", text }],
		isError,
		timestamp: 0,
	};
}

function textOf(message: Message | undefined): string {
	assert.equal(message?.role, "toolResult");
	return message.content.map((part) => (part.type === "text" ? part.text : "[image]")).join("\n");
}

describe("compressMessages", () => {
	it("drops git status hints for the newest result and keeps its state", () => {
		const raw = [
			"On branch main",
			"Changes not staged for commit:",
			'  (use "git add <file>..." to update what will be committed)',
			"\tmodified: src/a.ts",
			'no changes added to commit (use "git add" and/or "git commit -a")',
		].join("\n");
		const messages: Message[] = [bash("c1", "git status"), result("c1", raw)];
		const out = compressMessages(messages, 0);
		assert.equal(
			textOf(out[1]),
			[
				"On branch main",
				"Changes not staged for commit:",
				"",
				"\tmodified: src/a.ts",
				"no changes added to commit",
			].join("\n"),
		);
	});

	it("compresses an output before the cutoff and leaves everything after it whole", () => {
		const noisy = Array.from({ length: 600 }, (_, index) =>
			index === 450 ? "Assertion failed: expected 2, received 3" : `noise line ${index} ${"word ".repeat(12)}`,
		).join("\n");
		const messages: Message[] = [bash("old", "node script.js"), result("old", noisy)];
		for (let n = 0; n < 4; n++) {
			messages.push(bash(`c${n}`, "echo ok"), result(`c${n}`, `short output ${n}`));
		}
		const out = compressMessages(messages, 2);
		const oldText = textOf(out[1]);
		assert.match(oldText, /noise line 0/);
		assert.match(oldText, /Assertion failed: expected 2, received 3/);
		assert.match(oldText, /\[condensed: \d+ characters/);
		assert.ok(oldText.length < noisy.length / 5);
		assert.ok(!oldText.includes("noise line 60"));
		for (let n = 0; n < 4; n++) assert.equal(textOf(out.at(-1)), "short output 3".replace("3", String(3)));
	});

	it("is a no-op with no qualifying old result, including images", () => {
		const small = [bash("c1", "echo hi"), result("c1", "hi")];
		assert.equal(compressMessages(small, 0), small);
		const withImage: Message = {
			role: "toolResult",
			toolCallId: "image",
			toolName: "read",
			content: [
				{ type: "text", text: "x".repeat(2000) },
				{ type: "image", mimeType: "image/png", data: "bytes" },
			],
			isError: false,
			timestamp: 0,
		};
		const messages = [bash("c1", "echo hi"), withImage];
		assert.equal(compressMessages(messages, 2), messages);
	});

	it("removes ANSI CSI codes and does not mutate stored messages", () => {
		const raw = `\u001b[31merror: missing source\u001b[0m\n${"tail ".repeat(200)}`;
		const source = result("c1", raw);
		const before = structuredClone(source);
		const messages: Message[] = [bash("c1", "make"), source];
		const out = compressMessages(messages, 2);
		assert.match(textOf(out[1]), /error: missing source/);
		assert.ok(!textOf(out[1]).includes("\u001b"));
		assert.deepEqual(source, before, "stored message is unchanged");
	});

	it("keeps error lines from an older result and is deterministic", () => {
		const body = `${Array.from({ length: 800 }, (_, index) => `padding ${index} ${"x".repeat(20)}`).join("\n")}\nfatal: not a git repository\n`;
		const messages: Message[] = [bash("c1", "git make"), result("c1", body, true)];
		const first = compressMessages(messages, 2);
		const second = compressMessages(messages, 2);
		assert.ok(textOf(first[1]).includes("fatal: not a git repository"));
		assert.deepEqual(first, second);
	});

	it("keeps the prefix before a fixed cutoff byte-identical when the transcript grows", () => {
		const base: Message[] = [bash("old", "node script.js"), result("old", "x".repeat(4000))];
		for (let n = 0; n < 12; n++) base.push(bash(`c${n}`, "echo ok"), result(`c${n}`, `output ${n}`));
		const grown = [...base, bash("new", "echo appended"), result("new", "appended output")];
		const before = compressMessages(base, 4);
		const after = compressMessages(grown, 4);
		assert.deepEqual(after.slice(0, base.length), before, "old messages do not change on append");
		assert.equal(textOf(after.at(-1)), "appended output");
	});
});
