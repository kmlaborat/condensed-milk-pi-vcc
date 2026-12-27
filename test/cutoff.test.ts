// Static-cutoff state: pressure zones freeze the cutoff at entry, replayed assistant usage derives the same state across
// requests, compaction starts a fresh epoch, and system messages stay transparent to position counts.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Message, Usage } from "@earendil-works/pi-roam/v1/worker";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-roam/v1/worker";
import {
	advanceCutoff,
	CUTOFF_COVERAGE,
	CUTOFF_THRESHOLDS,
	deriveCutoffState,
	INITIAL_CUTOFF,
	measureContextTokens,
} from "../cutoff.ts";

function usage(tokens: number): Usage {
	return {
		input: tokens,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: tokens,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
}

function assistant(timestamp: number, tokens: number): Message {
	const message = fauxAssistantMessage([fauxText("answer")]);
	return { ...message, timestamp, usage: usage(tokens), stopReason: "stop" };
}

function user(text: string, timestamp: number): Message {
	return { role: "user", content: [{ type: "text", text }], timestamp };
}

function summary(timestamp: number): Message {
	return user(
		"The conversation history before this point was compacted into the following summary:\n\n<summary>\nkept\n</summary>",
		timestamp,
	);
}

describe("advanceCutoff", () => {
	it("uses condensed-milk thresholds and coverage and freezes at zone entry", () => {
		assert.deepEqual(CUTOFF_THRESHOLDS, [0.3, 0.45, 0.6]);
		assert.deepEqual(CUTOFF_COVERAGE, [0.6, 0.8, 0.95]);
		const first = advanceCutoff(INITIAL_CUTOFF, 10, 0.3);
		assert.deepEqual(first.state, { cutoff: 6, zone: 0 });
		assert.equal(first.advanced, true);
		const sameZone = advanceCutoff(first.state, 20, 0.44);
		assert.deepEqual(sameZone.state, first.state);
		assert.equal(sameZone.advanced, false);
		const nextZone = advanceCutoff(sameZone.state, 20, 0.45);
		assert.deepEqual(nextZone.state, { cutoff: 16, zone: 1 });
		const finalZone = advanceCutoff(nextZone.state, 40, 0.6);
		assert.deepEqual(finalZone.state, { cutoff: 38, zone: 2 });
		const none = advanceCutoff(INITIAL_CUTOFF, 40, 0.29);
		assert.equal(none.state.cutoff, 0);
		assert.equal(none.state.zone, -1);
	});
});

describe("deriveCutoffState", () => {
	it("replays committed assistant usage at each request and keeps the cutoff frozen to later append operations", () => {
		const contextWindow = 100;
		const request1: Message[] = [user("start", 1)];
		assert.deepEqual(deriveCutoffState(request1, contextWindow), INITIAL_CUTOFF);

		const request2: Message[] = [...request1, assistant(2, 30), user("ok", 3)];
		const state2 = deriveCutoffState(request2, contextWindow);
		assert.deepEqual(state2, { cutoff: 1, zone: 0 });

		const request3: Message[] = [...request2, assistant(4, 50), user("more", 5)];
		const state3 = deriveCutoffState(request3, contextWindow);
		assert.deepEqual(state3, { cutoff: 4, zone: 1 });
		const request4: Message[] = [...request3, assistant(6, 55), user("next", 7)];
		assert.deepEqual(deriveCutoffState(request4, contextWindow), state3, "higher-pressure entry stays frozen");
	});

	it("starts a new epoch at a compaction summary and ignores retained pre-compaction usage", () => {
		const contextWindow = 100;
		const messages: Message[] = [summary(1000), assistant(200, 150)];
		for (let n = 0; n < 6; n++) messages.push(user(`kept ${n}`, 300 + n));
		messages.push(assistant(1100, 30), user("current", 1200));
		assert.deepEqual(deriveCutoffState(messages, contextWindow), { cutoff: 6, zone: 0 });
	});

	it("enters pressure from estimated input when no assistant usage applies yet", () => {
		const system: Message = { role: "system", content: "x", timestamp: 0 };
		const messages: Message[] = [system, user("large input", 1), user("follow-up", 2)];
		const tokens = measureContextTokens(messages);
		assert.ok(tokens > 0);
		assert.deepEqual(deriveCutoffState(messages, Math.floor(tokens / 0.3)), { cutoff: 1, zone: 0 });
	});

	it("keeps system messages transparent to position counts", () => {
		const system: Message = { role: "system", content: "x", timestamp: 0 };
		const messages: Message[] = [system, user("start", 1), assistant(2, 30)];
		assert.deepEqual(deriveCutoffState(messages, 100), { cutoff: 1, zone: 0 });
	});
});
