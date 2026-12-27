// Deterministic request-time tool output compression matching condensed-milk-pi's static cutoff: results before the
// cutoff keep their failure evidence and boundaries while their middle is dropped, and everything at or after the
// cutoff stays whole. Changes apply to one provider request only; Durable's stored transcript keeps every original.
// Position coordinates count non-system messages from the request start, matching `deriveCutoffState`.

import type { Message, ToolCall, ToolResultMessage } from "@earendil-works/pi-roam/v1/worker";

/** Results before the cutoff smaller than this gain nothing from compression. */
const MIN_COMPRESS_CHARS = 700;
/** Character budget for an older result after compression. */
const OLD_RESULT_CHARS = 900;
/** Cap results guarded by a false-positive command match (git status has its own filter). */
const EVIDENCE_RE =
	/(?:^|\s)(?:error|fatal|fail(?:ed|ure)?|exception|traceback|assertion|panic|not found|refused|denied|exit code|cannot|unable|timeout|warning)(?:[: ]|\s)/i;
const SOURCE_RE = /^(?:\s*at\s+\S+|\s*(?:\d+:\d+|[a-z0-9_.-]+\.[a-z0-9]+)|diff --git\s|(?:---|\+\+\+) )/im;
const GIT_HINT_RE = /^\s*\(use "git .*\)\s*$/;
const GIT_TRAILING_HINT_RE = /\s+\(use "git [^)]*\)\s*$/;

/** Message shape with a Pi tool result narrowed away from its images. */
type TextResult = ToolResultMessage & { readonly content: readonly [{ readonly type: "text"; readonly text: string }] };

/**
 * The request messages as they go to the model, with tool outputs before logical `cutoff` compressed. `cutoff` counts
 * non-system messages from the request start, as `deriveCutoffState` returns it. Deterministic, and a no-op when no
 * result qualifies, so repeated requests send the same prefix bytes.
 */
export function compressMessages(messages: readonly Message[], cutoff: number): readonly Message[] {
	const calls = new Map<string, string>();
	for (let index = 0; index < messages.length; index++) {
		const message = messages[index];
		if (message?.role === "assistant") {
			for (const part of message.content)
				if (part.type === "toolCall" && part.name === "bash") calls.set(part.id, commandText(part));
		}
	}
	let changed = false;
	let position = 0;
	const out = messages.map((message) => {
		if (message?.role === "system") return message;
		const logical = position++;
		if (message?.role !== "toolResult") return message;
		const narrow = textResult(message);
		if (narrow === undefined) return message;
		const raw = narrow.content[0].text;
		const command = calls.get(narrow.toolCallId);
		const cleaned = stripAnsi(raw);
		const text = (command !== undefined ? filterBash(cleaned, command) : undefined) ?? cleaned;
		if (logical >= cutoff) {
			if (text === raw) return narrow;
			changed = true;
			return replaced(narrow, text);
		}
		if (!command?.trim().startsWith("git status") && text.length < MIN_COMPRESS_CHARS) {
			if (text === raw) return narrow;
			changed = true;
			return replaced(narrow, text);
		}
		const compressed = condense(text, command);
		if (compressed.length >= text.length) {
			if (text === raw) return narrow;
			changed = true;
			return replaced(narrow, text);
		}
		changed = true;
		return replaced(narrow, compressed);
	});
	return changed ? out : messages;
}

/** Bash command of a `bash` tool call; other calls are not command-filtered. */
function commandText(call: ToolCall): string {
	const command = call.arguments.command;
	return typeof command === "string" ? command : "";
}

/** Only pure text results can be rewritten without dropping attachments. */
function textResult(message: ToolResultMessage): TextResult | undefined {
	return message.content.length === 1 && message.content[0]?.type === "text" ? (message as TextResult) : undefined;
}

function replaced(message: ToolResultMessage, text: string): ToolResultMessage {
	return { ...message, content: [{ type: "text" as const, text }] };
}

/** Names the loss when a result is summarized, never claiming the original was invalid. */
function cut(text: string, original: number): string {
	return `${text}\n[condensed: ${original} characters; original output is not in this request]`;
}

/**
 * Command-specific lossless cleanup for a result at or after the cutoff: `git status` keeps its state and paths, dropping
 * only Git's interaction hints and ANSI/blank-line formatting. Undefined for commands without a specific filter.
 */
function filterBash(text: string, command: string): string | undefined {
	if (!command.trimStart().startsWith("git status")) return undefined;
	const lines = stripAnsi(text)
		.split("\n")
		.map((line) => line.replace(GIT_TRAILING_HINT_RE, "").trimEnd())
		.filter((line) => !GIT_HINT_RE.test(line));
	if (lines.every((line) => line.trim() === "")) return undefined;
	return lines.join("\n").trim();
}

/**
 * Bounded older result: starts, failure evidence and ends. A short result is returned unchanged; the caller compares
 * lengths and keeps whichever is smaller.
 */
function condense(raw: string, command: string | undefined): string {
	const cleaned = stripAnsi(raw).replace(/\r\n?/g, "\n");
	if (command?.trimStart().startsWith("git status")) {
		const status = filterBash(cleaned, command);
		if (status !== undefined) return cut(status, raw.length);
	}
	const lines = cleaned.split("\n").map((line) => line.trimEnd());
	const nonEmpty = lines.filter((line) => line.trim() !== "");
	if (nonEmpty.length === 0) return "";

	const evidence = nonEmpty.filter((line) => EVIDENCE_RE.test(line) || SOURCE_RE.test(line)).slice(0, 24);
	const head = nonEmpty.slice(0, 4);
	const tail = nonEmpty.slice(-5);
	const selected: string[] = [];
	const push = (line: string) => {
		const clipped = clip(line, 220);
		if (!selected.includes(clipped)) selected.push(clipped);
	};
	for (const line of head) push(line);
	for (const line of evidence) {
		if (selected.includes(clip(line, 220))) continue;
		push(line);
	}
	for (const line of tail) {
		if (selected.includes(clip(line, 220))) continue;
		push(line);
	}
	let body = selected.join("\n");
	if (body.length > OLD_RESULT_CHARS) body = clip(body, OLD_RESULT_CHARS - 1);
	return cut(body, raw.length);
}

/** Removes CSI escape sequences (`ESC [` … final byte 0x40-0x7e) without a control-character regex. */
function stripAnsi(text: string): string {
	let out = "";
	let at = 0;
	while (at < text.length) {
		if (text.charCodeAt(at) === 27 && text.charCodeAt(at + 1) === 91) {
			let end = at + 2;
			while (end < text.length && !(text.charCodeAt(end) >= 64 && text.charCodeAt(end) <= 126)) end++;
			if (end < text.length) {
				at = end + 1;
				continue;
			}
		}
		out += text[at];
		at++;
	}
	return out;
}

function clip(text: string, max: number): string {
	return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}
