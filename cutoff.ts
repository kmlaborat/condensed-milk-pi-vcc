// Static-cutoff pressure policy from condensed-milk-pi: a cutoff advances only when context usage crosses a pressure
// threshold, freezes at zone entry, and never regresses. Token counts follow pi-ai's estimator: assistant usage plus
// estimates of the messages after it. Durable hooks cannot write conversation documents, so the state is rebuilt from
// committed transcript history on every request: assistant usage records replay pressure, and a compaction summary
// marker starts a fresh epoch.

import type { Message, Usage } from "@earendil-works/pi-roam/v1/worker";

/** Context-usage thresholds that trigger cutoff advancement, from condensed-milk-pi's default profile. */
export const CUTOFF_THRESHOLDS: readonly number[] = [0.3, 0.45, 0.6];
/** Coverage at each threshold: fraction of the current messages masked when that zone is entered. */
export const CUTOFF_COVERAGE: readonly number[] = [0.6, 0.8, 0.95];
/** Prefix of Durable's compaction summary user message; its presence resets the epoch. */
const SUMMARY_PREFIX =
	"The conversation history before this point was compacted into the following summary:\n\n<summary>\n";
/** Suffix of Durable's compaction summary user message. */
const SUMMARY_SUFFIX = "\n</summary>";

/** Cutoff state in message-position coordinates. `zone` is the highest pressure zone entered (-1 means none). */
export interface CutoffState {
	readonly cutoff: number;
	readonly zone: number;
}

/** The state before any pressure zone was entered. */
export const INITIAL_CUTOFF: CutoffState = { cutoff: 0, zone: -1 };

/** Result of one static-cutoff decision: the state to keep and whether it changed. */
export interface CutoffDecision {
	readonly state: CutoffState;
	readonly advanced: boolean;
}

/** Estimated request token count: the latest assistant usage, plus text after it, or every message when no usage applies. */
export function measureContextTokens(messages: readonly Message[]): number {
	let usageIndex = -1;
	let usageTokens = 0;
	let latestPrefixTimestamp = Number.NEGATIVE_INFINITY;
	for (let index = 0; index < messages.length; index++) {
		const message = messages[index];
		if (message?.role === "assistant") {
			const applies =
				message.timestamp >= latestPrefixTimestamp &&
				message.stopReason !== "aborted" &&
				message.stopReason !== "error";
			const tokens = applies ? calculateContextTokens(message.usage) : 0;
			if (tokens > 0) {
				usageIndex = index;
				usageTokens = tokens;
			}
		}
		latestPrefixTimestamp = Math.max(latestPrefixTimestamp, message?.timestamp ?? 0);
	}
	if (usageIndex >= 0) {
		let trailing = 0;
		for (let index = usageIndex + 1; index < messages.length; index++) {
			const message = messages[index];
			if (message !== undefined) trailing += estimateMessageTokens(message);
		}
		return usageTokens + trailing;
	}
	let total = 0;
	for (const message of messages) total += estimateMessageTokens(message);
	return total;
}

/**
 * Advance or keep the cutoff for `messageCount` messages at `contextUsage` (0..1). A higher zone is entered once,
 * freezing the cutoff at that entry (`coverage[zone] * messageCount`); later turns in the same zone leave it untouched.
 */
export function advanceCutoff(
	state: CutoffState,
	messageCount: number,
	contextUsage: number,
	thresholds: readonly number[] = CUTOFF_THRESHOLDS,
	coverage: readonly number[] = CUTOFF_COVERAGE,
): CutoffDecision {
	let activeZone = -1;
	for (let zone = thresholds.length - 1; zone >= 0; zone--) {
		if (contextUsage >= (thresholds[zone] ?? Number.POSITIVE_INFINITY)) {
			activeZone = zone;
			break;
		}
	}
	if (activeZone <= state.zone) return { state, advanced: false };
	const candidate = Math.floor(messageCount * (coverage[activeZone] ?? 1));
	return { state: { cutoff: Math.max(state.cutoff, candidate), zone: activeZone }, advanced: true };
}

/**
 * Rebuild the static-cutoff state from committed history: replay each assistant usage when its following request was
 * built, treat the last compaction summary as a new epoch, and apply pi-ai's trailing-message estimate. System messages
 * are transparent to position counts, matching Pi's message list where the provider system prompt is separate.
 */
export function deriveCutoffState(messages: readonly Message[], contextWindow: number): CutoffState {
	const summaryIndex = lastCompactionSummary(messages);
	const segmentTimestamp = summaryIndex === -1 ? Number.NEGATIVE_INFINITY : (messages[summaryIndex]?.timestamp ?? 0);
	const counts = logicalCounts(messages);
	const first = summaryIndex === -1 ? 0 : summaryIndex;
	const boundaries = messageBoundaries(messages, first);
	let state = INITIAL_CUTOFF;
	for (let index = first; index < messages.length; index++) {
		const message = messages[index];
		if (message?.role !== "assistant" || message.timestamp < segmentTimestamp) continue;
		if (message.stopReason === "aborted" || message.stopReason === "error") continue;
		const usageTokens = calculateContextTokens(message.usage);
		if (usageTokens <= 0) continue;
		// At the next request this response's usage covers itself and the messages up to the next assistant.
		const end = boundaries[index] ?? messages.length;
		let tokens = usageTokens;
		for (let trailing = index + 1; trailing < end; trailing++) tokens += estimateMessageTokens(messages[trailing]);
		// `end` excludes the next assistant; it counts logical transcript positions from request start.
		const messageCount = counts[end] ?? 0;
		state = advanceCutoff(state, messageCount, contextWindow > 0 ? tokens / contextWindow : 0).state;
	}
	// The current request may have no applicable usage (or an error after it): pi-ai falls back to estimates, and the
	// latest pressure reading still uses the full current transcript count.
	const currentTokens = measureContextTokens(messages);
	const currentCount = counts[messages.length] ?? 0;
	return advanceCutoff(state, currentCount, contextWindow > 0 ? currentTokens / contextWindow : 0).state;
}

/** Index of the newest compaction summary user message, or -1 for a transcript without one. */
function lastCompactionSummary(messages: readonly Message[]): number {
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index];
		if (message?.role !== "user") continue;
		const text = contentString(message.content);
		if (text.startsWith(SUMMARY_PREFIX) && text.endsWith(SUMMARY_SUFFIX)) return index;
	}
	return -1;
}

/** Next assistant index after each array position from `first`, in one reverse pass; `messages.length` when none follows. */
function messageBoundaries(messages: readonly Message[], first: number): readonly number[] {
	const boundaries: number[] = [];
	let nextAssistant = messages.length;
	for (let index = messages.length - 1; index >= first; index--) {
		boundaries[index] = nextAssistant;
		if (messages[index]?.role === "assistant") nextAssistant = index;
	}
	return boundaries;
}

/** Non-system message count before every array position; system messages stay transparent to cutoff coordinates. */
function logicalCounts(messages: readonly Message[]): readonly number[] {
	const counts: number[] = [0];
	let total = 0;
	for (const message of messages) {
		if (message.role !== "system") total++;
		counts.push(total);
	}
	return counts;
}

/** Tokens in one provider usage block. */
function calculateContextTokens(usage: Usage): number {
	return usage.totalTokens > 0 ? usage.totalTokens : usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
}

/** Estimated prompt tokens of one model message; content and tool calls use pi-ai's chars/3.5 rule. */
function estimateMessageTokens(message: Message | undefined): number {
	if (message === undefined) return 0;
	if (message.role === "system") {
		const text = contentString(message.content);
		const sections =
			message.sections === undefined
				? ""
				: Object.values(message.sections)
						.filter((value): value is string => value !== null)
						.join("\n\n");
		let chars = text.length + sections.length;
		if (message.toolsAdded?.length) chars += JSON.stringify(message.toolsAdded).length;
		if (message.toolsRemoved?.length) chars += JSON.stringify(message.toolsRemoved).length;
		return Math.ceil(chars / 3.5);
	}
	if (message.role === "user" || message.role === "toolResult") return Math.ceil(contentChars(message.content) / 3.5);
	let chars = 0;
	for (const block of message.content) {
		if (block.type === "text") chars += block.text.length;
		else if (block.type === "thinking") chars += block.thinking.length;
		else chars += block.name.length + JSON.stringify(block.arguments).length;
	}
	return Math.ceil(chars / 3.5);
}

/** Characters of string or typed text/image content; images use pi-ai's flat estimate. */
function contentChars(content: string | readonly { readonly type: string; readonly text?: string }[]): number {
	if (typeof content === "string") return content.length;
	let chars = 0;
	for (const block of content) chars += block.type === "text" ? (block.text ?? "").length : 4800;
	return chars;
}

/** Text of a system or user message's string or typed content. */
function contentString(content: string | readonly { readonly type: string; readonly text?: string }[]): string {
	if (typeof content === "string") return content;
	return content.flatMap((block) => (block.type === "text" ? [block.text ?? ""] : [])).join("\n");
}
