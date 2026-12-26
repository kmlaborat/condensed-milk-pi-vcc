// Pi Roam adapter for vendored pi-vcc's headless compaction core. Durable selects the compaction cut and supplies live
// Pi Roam messages; this adapter separates the leading compaction marker from fresh messages and delegates structure,
// ranking and merging to the vendored library. No model call is made.

import type { Message } from "@earendil-works/pi-roam/v1/worker";
import { textOf } from "./vendor/pi-vcc/src/core/content.ts";
import { RECALL_NOTE } from "./vendor/pi-vcc/src/core/format.ts";
import { compileRanked } from "./vendor/pi-vcc/src/core/summarize.ts";

export { RECALL_NOTE };

const SUMMARY_WRAP_RE =
	/^\s*(?:The conversation history before this point was compacted into the following summary:\s*)?<summary>([\s\S]*?)<\/summary>/;

export interface SummarizeInput {
	/** Active messages replaced by this summary, oldest first. A leading compaction summary is parsed as prior state. */
	readonly messages: readonly Message[];
	/** Prior summary supplied separately by the caller; otherwise a leading wrapped summary in `messages` is used. */
	readonly previousSummary?: string;
	/** Optional test seam; Pi Roam's own compaction hooks do not pass instructions to this deterministic adapter. */
	readonly instructions?: string;
}

/** Deterministic summary text from vendored pi-vcc, ending with RECALL_NOTE for Pi Roam's raw-history recall. */
export function summarize({ messages, previousSummary }: SummarizeInput): string {
	const fresh: Message[] = [];
	let leading: string | undefined;
	for (const message of messages) {
		const text = message.role === "user" ? textOf(message.content) : "";
		const wrapped = text.length > 0 ? summaryBody(text) : undefined;
		if (wrapped !== undefined && leading === undefined && previousSummary === undefined) {
			leading = wrapped;
			continue;
		}
		if (wrapped !== undefined) continue;
		fresh.push(message);
	}

	const prior = previousSummary !== undefined ? (summaryBody(previousSummary) ?? previousSummary.trim()) : leading;
	return compileRanked({ messages: fresh, previousSummary: prior ?? "" });
}

/** Body of a `<summary>` marker, or undefined when the text is not a compaction checkpoint. */
function summaryBody(text: string): string | undefined {
	const match = SUMMARY_WRAP_RE.exec(text);
	return match ? (match[1] ?? "").trim() : undefined;
}
