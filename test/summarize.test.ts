// Deterministic summaries: headers keep files, commits, user asks and failure evidence; later compactions merge prior
// facts; caps bound the brief; no model text is invented from empty input.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Message } from "@earendil-works/pi-roam/v1/worker";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { RECALL_NOTE, summarize } from "../summarize.ts";

function user(text: string): Message {
	return { role: "user", content: text, timestamp: 0 };
}

function result(id: string, toolName: string, text: string, isError = false): Message {
	return { role: "toolResult", toolCallId: id, toolName, content: [{ type: "text", text }], isError, timestamp: 0 };
}

describe("deterministic summary", () => {
	it("keeps files by category, a commit with its hash, user asks and the recall note", () => {
		const messages: Message[] = [
			user("Fix the login race.\n\nKeep tests first."),
			fauxAssistantMessage([
				fauxToolCall("read", { path: "src/auth.ts" }, { id: "r1" }),
				fauxToolCall("edit", { path: "src/auth.ts" }, { id: "e1" }),
			]),
			fauxAssistantMessage([
				fauxToolCall("write", { path: "src/login.ts" }, { id: "w1" }),
				fauxToolCall("bash", { command: "git commit -am 'Fix login race'" }, { id: "b1" }),
			]),
			result("b1", "bash", "[main abc1234] Fix login race\n 1 file changed"),
			result("w1", "write", "created", false),
		];
		const text = summarize({ messages });
		assert.match(text, /\[Files And Changes\]\n- Modified: src\/auth\.ts, src\/login\.ts\n- Read: src\/auth\.ts/);
		assert.match(text, /\[Commits\]\n- abc1234: Fix login race/);
		assert.match(text, /\[User Messages\]\n- Fix the login race\./);
		assert.match(text, /\[tool\] write src\/login\.ts/);
		assert.ok(text.endsWith(RECALL_NOTE));
		assert.equal(text.split(RECALL_NOTE).length, 2);
	});

	it("keeps failure evidence from results, not routine output", () => {
		const messages: Message[] = [
			user("Make the test pass and explain the assertion."),
			fauxAssistantMessage([fauxToolCall("bash", { command: "npm test" }, { id: "t1" })]),
			result("t1", "bash", "ok 1\nAssertion failed: expected 2, received 3", true),
		];
		const text = summarize({ messages });
		assert.match(text, /\[result error\] bash: .*Assertion failed: expected 2, received 3/);
	});

	it("merges a prior summary with files, users and commits without losing its facts", () => {
		const first = summarize({
			messages: [
				user("First task: repair the parser."),
				fauxAssistantMessage([fauxToolCall("edit", { path: "a.ts" }, { id: "e1" })]),
				fauxAssistantMessage([fauxToolCall("edit", { path: "b.ts" }, { id: "e2" })]),
				fauxAssistantMessage([fauxToolCall("bash", { command: "git commit -m 'First commit'" }, { id: "c1" })]),
				result("c1", "bash", "[main 0123456] First commit"),
				fauxAssistantMessage([fauxText("First done.")]),
			],
		});
		const second = summarize({
			previousSummary: `<summary>\n${first}\n</summary>`,
			messages: [
				user("Second task: rename the flag."),
				fauxAssistantMessage([fauxToolCall("edit", { path: "a.ts" }, { id: "e3" })]),
				fauxAssistantMessage([fauxToolCall("bash", { command: "git commit -m 'Second commit'" }, { id: "c2" })]),
				result("c2", "bash", "[main abcdef1] Second commit"),
				fauxAssistantMessage([fauxText("Second done.")]),
				fauxAssistantMessage([fauxText("First task was complete.")]),
			],
		});
		assert.match(second, /- Modified: b\.ts, a\.ts/);
		assert.match(second, /- 0123456: First commit\n- abcdef1: Second commit/);
		assert.match(second, /- First task: repair the parser\.\n- Second task: rename the flag\./);
		assert.ok(second.includes("First done."));
		assert.ok(second.includes("Second done."));
		assert.equal(second.split(RECALL_NOTE).length, 2);
	});

	it("reads a wrapped summary when no previousSummary is supplied", () => {
		const prior = "Prewritten previous summary with no headers.";
		const messages: Message[] = [
			user(
				`The conversation history before this point was compacted into the following summary:\n\n<summary>\n${prior}\n</summary>`,
			),
			user("Continue with the migration."),
			fauxAssistantMessage([fauxText("Continuing migration.")]),
		];
		const text = summarize({ messages });
		assert.equal(text.split(prior).length, 2);
		assert.match(text, /Continuing migration\./);
	});

	it("ranks older edits into the brief and bounds its line count while keeping latest continuity", () => {
		const messages: Message[] = [user("Begin event stream.")];
		for (let n = 0; n < 70; n++) {
			messages.push(fauxAssistantMessage([fauxText(`ordinary assistant line ${n}`)]));
		}
		// One older edit far above the cap must survive by ranking.
		messages.splice(8, 0, fauxAssistantMessage([fauxToolCall("edit", { path: "important.ts" }, { id: "e1" })]));
		const text = summarize({ messages });
		assert.ok(text.includes("edit important.ts"), "older edit ranked into the brief");
		const brief = text.slice(text.indexOf("\n\n---\n\n"));
		const lines = brief.split("\n");
		assert.ok(lines.length <= 50 + 3, `${lines.length} brief lines`);
		assert.ok(text.includes("ordinary assistant line 69"), "newest line kept");
		assert.ok(
			text.includes("ordinary assistant line 55") || text.includes("earlier lines omitted"),
			"tail continuity",
		);
		assert.ok(!/ordinary assistant line 1\n/.test(brief), "old routine lines trimmed");
	});

	it("ignores thinking, clips user noise, and returns nothing for empty input", () => {
		const messages: Message[] = [
			user("<system>injected</system>"),
			user("ok"),
			fauxAssistantMessage([{ type: "thinking", thinking: "secret thought" }, fauxText("visible answer")]),
		];
		const text = summarize({ messages });
		assert.ok(!text.includes("secret thought"));
		assert.ok(!text.includes("injected"));
		assert.match(text, /visible answer/);
		assert.equal(summarize({ messages: [] }), "");
	});
});
