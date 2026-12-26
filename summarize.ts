// Deterministic compaction summary for Pi Roam, adapting pi-vcc's structured checkpoint idea without its runtime:
// headers keep files, commits and the user's latest asks; the brief keeps ranked events; a previous summary is merged so
// facts from earlier compactions survive. No model call is made. Earlier raw text remains searchable with vcc_recall.

import type { JsonObject, Message } from "@earendil-works/pi-roam/v1/worker";

/** Formatting version marker embedded nowhere; shape is recognised by section headers. */
const SEPARATOR = "\n\n---\n\n";
const BRIEF_MAX_LINES = 50;
const BRIEF_LINE_CHARS = 220;
const FILES_PER_CATEGORY = 8;
const COMMITS_KEPT = 5;
const USER_MESSAGES_KEPT = 10;

/** Instruction paired with each summary when Pi Roam's recall tool is present. */
export const RECALL_NOTE =
	"Use `vcc_recall` to search for prior work, decisions, and context from before this summary. Do not redo work already completed.";

const SUMMARY_WRAP_RE =
	/^\s*(?:The conversation history before this point was compacted into the following summary:\s*)?<summary>([\s\S]*?)<\/summary>/;
const SKILL_RE = /<skill\b[^>]*>[\s\S]*?<\/skill>/gi;
/** Pi Roam prepends a sender tag to user inputs; it is attribution, not the user's words. */
const SENDER_RE = /<sender\b[^>]*\/>|<sender\b[^>]*>[\s\S]*?<\/sender>/gi;

type Block =
	| { readonly kind: "user"; readonly text: string }
	| { readonly kind: "assistant"; readonly text: string }
	| { readonly kind: "toolCall"; readonly name: string; readonly args: JsonObject; readonly command?: string }
	| { readonly kind: "toolResult"; readonly name: string; readonly text: string; readonly isError: boolean };

type SectionData = {
	readonly files: Readonly<Record<FileCategory, readonly string[]>>;
	readonly commits: readonly string[];
	readonly users: readonly string[];
	readonly brief: string;
};

type FileCategory = "Modified" | "Created" | "Read";
const FILE_CATEGORIES: readonly FileCategory[] = ["Modified", "Created", "Read"];

export interface SummarizeInput {
	/** Active messages replaced by this summary, oldest first. A leading compaction summary is parsed as prior state. */
	readonly messages: readonly Message[];
	/** Prior summary supplied separately by the caller; otherwise a leading wrapped summary in `messages` is used. */
	readonly previousSummary?: string;
	/** Optional test seam: defaults to empty. Strings are joined, this hierarchy is not saved. */
	readonly instructions?: string;
}

/**
 * Deterministic summary text for `input`. The answer ends with RECALL_NOTE so it is a checkpoint the agent can search
 * beyond, never a place where exact instructions are silently discarded.
 */
export function summarize({ messages, previousSummary }: SummarizeInput): string {
	let prior = previousSummary?.trim();
	const blocks = normalize(messages);
	if (prior === undefined || prior.length === 0) {
		const wrapped = blocks.find((block) => block.kind === "user" && SUMMARY_WRAP_RE.test(block.text));
		if (wrapped?.kind === "user") prior = SUMMARY_WRAP_RE.exec(wrapped.text)?.[1]?.trim();
	}
	const data = buildSections(blocks.filter((block) => !(block.kind === "user" && SUMMARY_WRAP_RE.test(block.text))));
	const fresh = formatSummary(data);
	const merged = prior !== undefined && prior.length > 0 ? mergePrevious(prior, fresh) : fresh;
	if (!merged) return "";
	return `${merged}${SEPARATOR}${RECALL_NOTE}`;
}

/** Messages to retained facts, omitting ephemeral thinking and compaction scaffolding. */
function normalize(messages: readonly Message[]): readonly Block[] {
	const blocks: Block[] = [];
	for (const message of messages) {
		if (message.role === "user") {
			const text = textContent(message.content).replace(SENDER_RE, "").trim();
			if (text.length > 0) blocks.push({ kind: "user", text });
		} else if (message.role === "assistant") {
			for (const part of message.content) {
				if (part.type === "text" && part.text.length > 0) blocks.push({ kind: "assistant", text: part.text });
				else if (part.type === "toolCall") {
					const command = part.name === "bash" ? stringArg(part.arguments, "command") : undefined;
					blocks.push({
						kind: "toolCall",
						name: part.name,
						args: part.arguments,
						...(command === undefined ? {} : { command }),
					});
				}
			}
		} else if (message.role === "toolResult") {
			const text = textContent(message.content);
			blocks.push({ kind: "toolResult", name: message.toolName, text, isError: message.isError });
		}
	}
	return blocks;
}

function textContent(content: string | readonly { readonly type: string; readonly text?: string }[]): string {
	if (typeof content === "string") return content;
	const parts: string[] = [];
	for (const part of content) {
		if (part.type === "text" && part.text !== undefined) parts.push(part.text);
		else if (part.type === "image") parts.push("[image]");
	}
	return parts.join("\n");
}

function stringArg(args: JsonObject, name: string): string | undefined {
	const value = args[name];
	return typeof value === "string" ? value : undefined;
}

/** Files touched, commit subjects with optional hashes, recent user asks, and ranked events. */
function buildSections(blocks: readonly Block[]): SectionData {
	const activity = fileActivity(blocks);
	const commits = commitsOf(blocks);
	const users = keepNewest(userLines(blocks), USER_MESSAGES_KEPT);
	const brief = renderBrief(selectBriefBlocks(blocks));
	return {
		files: {
			Modified: recentPaths(activity.modified, FILES_PER_CATEGORY),
			Created: recentPaths(setMinus(activity.created, activity.modified), FILES_PER_CATEGORY),
			Read: recentPaths(activity.read, FILES_PER_CATEGORY),
		},
		commits,
		users,
		brief,
	};
}

function userLines(blocks: readonly Block[]): readonly string[] {
	const out: string[] = [];
	for (const block of blocks) {
		if (block.kind !== "user") continue;
		const text = block.text.replace(SKILL_RE, " ").replace(/\s+/g, " ").trim();
		if (!text || text.startsWith("<") || significantWords(text) < 2) continue;
		out.push(clip(text, 220));
	}
	return out;
}

function significantWords(text: string): number {
	return text.split(/[\s,.;:!?()[\]{}]+/u).filter(Boolean).length;
}

/** Newest-last, duplicate re-touching moves an item forward. */
function keepNewest(lines: readonly string[], cap: number): readonly string[] {
	const seq: string[] = [];
	for (const line of lines) {
		const at = seq.indexOf(line);
		if (at >= 0) seq.splice(at, 1);
		seq.push(line);
	}
	return seq.slice(-cap);
}

function recentPaths(set: ReadonlySet<string>, cap: number): readonly string[] {
	return [...set].slice(-cap);
}

function setMinus(a: ReadonlySet<string>, b: ReadonlySet<string>): ReadonlySet<string> {
	return new Set([...a].filter((value) => !b.has(value)));
}

function fileActivity(blocks: readonly Block[]): {
	readonly read: Set<string>;
	readonly modified: Set<string>;
	readonly created: Set<string>;
} {
	const read = new Set<string>();
	const modified = new Set<string>();
	const created = new Set<string>();
	for (const block of blocks) {
		if (block.kind !== "toolCall") continue;
		const path = pathArg(block.args);
		if (path === undefined) continue;
		const lower = block.name.toLowerCase();
		if (/(?:^|__)(?:read|read_file|view)$/.test(lower)) read.add(path);
		if (
			/(?:^|__)(?:edit|write|edit_file|write_file|multiedit|quick_edit|target_edit|apply_patch|replace)$/.test(lower)
		) {
			modified.add(path);
		}
		if (/(?:^|__)(?:write|write_file)$/.test(lower)) created.add(path);
	}
	return { read, modified, created };
}

function pathArg(args: JsonObject): string | undefined {
	for (const key of ["path", "file", "filePath", "target"]) {
		const value = args[key];
		if (typeof value === "string" && value.length > 0) return value;
	}
	return undefined;
}

/** Subjects of commits run through bash, newest-last; hashes are attached when a following result states one. */
function commitsOf(blocks: readonly Block[]): readonly string[] {
	const pending: { readonly subject: string; readonly hash: string | undefined }[] = [];
	for (const block of blocks) {
		if (block.kind !== "toolCall" || block.command === undefined) continue;
		const subjectsHere = commitSubjects(block.command);
		if (subjectsHere.length === 0) continue;
		const result = nextResultAfter(blocks, block);
		let hash: string | undefined;
		for (const subject of subjectsHere) {
			if (hash === undefined && result?.kind === "toolResult") hash = commitHash(result.text, subject);
		}
		for (const subject of subjectsHere) pending.push({ subject, hash });
	}
	// Newest-last order cannot be known before all calls are seen; pending is call order, which is chronological.
	// Reverse for newest-last, dedupe on subject, then keep the last COMMITS_KEPT.
	const newest: string[] = [];
	const seen = new Set<string>();
	for (const item of pending.toReversed()) {
		const line = item.hash === undefined ? item.subject : `${item.hash}: ${item.subject}`;
		const key = item.subject;
		if (seen.has(key)) continue;
		seen.add(key);
		newest.push(line);
	}
	return newest.reverse().slice(-COMMITS_KEPT);
}

function nextResultAfter(blocks: readonly Block[], call: Block): Block | undefined {
	const index = blocks.indexOf(call);
	if (index < 0) return undefined;
	for (let i = index + 1; i < blocks.length; i++) {
		if (blocks[i]?.kind === "toolResult") return blocks[i];
	}
	return undefined;
}

function commitSubjects(command: string): readonly string[] {
	const out: string[] = [];
	const re =
		/\bgit\s+commit\b[^\n]*?\s(?:-[A-Za-z]*m|--message)(?:=|\s+)?("((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^\s;&|]*))/g;
	for (const match of command.matchAll(re)) {
		const raw = match[2] ?? match[3] ?? match[4] ?? "";
		const text = raw
			.replace(/\\"/g, '"')
			.replace(/\\'/g, "'")
			.split(/\\n|\n/)[0]
			?.trim();
		if (text) out.push(clip(text, 180));
	}
	return out;
}

function commitHash(output: string, subject: string): string | undefined {
	for (const line of output.split(/\r?\n/)) {
		const bracket = line.match(/\[[^\]]*\s+([0-9a-f]{7,12})\]/i);
		if (bracket?.[1] !== undefined && line.includes(subject.slice(0, 20))) return bracket[1];
		const oneline = line.match(/^\s*([0-9a-f]{7,12})\s+\(?([^)]*)\)?\s+(.*)$/i);
		if (oneline?.[1] !== undefined && oneline[3]?.trim().startsWith(subject)) return oneline[1];
	}
	return output.match(/\b([0-9a-f]{7,12})\.\.([0-9a-f]{7,12})\b/)?.[2];
}

/** A small deterministic ranking akin to pi-vcc's brief selection: edits, tests and errors dominate, recency breaks ties. */
function selectBriefBlocks(blocks: readonly Block[]): readonly Block[] {
	const scored = blocks.map((block, index) => ({
		block,
		index,
		score: blockScore(block, index, blocks.length),
	}));
	const important = scored.filter((entry) => entry.score >= 17);
	const selected = new Set<number>();
	for (const entry of important) selected.add(entry.index);
	// Recency window always kept for continuity, whether or not the score crossed the threshold.
	for (let i = Math.max(0, blocks.length - 12); i < blocks.length; i++) selected.add(i);
	// Drop non-error tool outputs and user chatter from the rendered brief; calls already record the operations.
	const out: Block[] = [];
	for (const entry of scored) {
		if (!selected.has(entry.index) || isNoisyResult(entry.block) || isNoisyUser(entry.block)) continue;
		out.push(entry.block);
	}
	return out;
}

function blockScore(block: Block, index: number, total: number): number {
	const recency = total <= 1 ? 0 : Math.round((index / (total - 1)) * 12);
	switch (block.kind) {
		case "user":
			return recency + 18;
		case "assistant":
			return recency + 10;
		case "toolCall": {
			const base = editTool(block.name)
				? 34
				: testCommand(block.command)
					? 26
					: workflowCommand(block.command)
						? 14
						: 12;
			return recency + base;
		}
		case "toolResult":
			return recency + (block.isError ? 20 : 1) + (block.text.length > 1000 ? -4 : 0);
	}
}

function isNoisyResult(block: Block): boolean {
	return block.kind === "toolResult" && !block.isError;
}

/** Prompt-injected tags and one-word replies do not enter the ranked brief. */
function isNoisyUser(block: Block): boolean {
	if (block.kind !== "user") return false;
	const text = block.text.trim();
	return text.startsWith("<") || significantWords(text) < 2;
}

/** Renders ranked blocks as compact chronological transcript lines. Non-error tool outputs are omitted. */
function renderBrief(blocks: readonly Block[]): string {
	const lines: string[] = [];
	for (const block of blocks) {
		switch (block.kind) {
			case "user":
				lines.push(`[user] ${clip(oneLine(block.text), BRIEF_LINE_CHARS - 7)}`);
				break;
			case "assistant":
				lines.push(`[assistant] ${clip(oneLine(block.text), BRIEF_LINE_CHARS - 11)}`);
				break;
			case "toolCall":
				lines.push(`[tool] ${toolCallLine(block)}`);
				break;
			case "toolResult":
				if (block.isError || renderableResult(block)) {
					lines.push(`[result${block.isError ? " error" : ""}] ${block.name}: ${clip(oneLine(block.text), 180)}`);
				}
				break;
		}
	}
	if (lines.length > BRIEF_MAX_LINES) {
		const omitted = lines.length - BRIEF_MAX_LINES;
		const kept = lines.slice(-BRIEF_MAX_LINES);
		return `...(${omitted} earlier lines omitted)\n\n${kept.join("\n")}`;
	}
	return lines.join("\n");
}

function renderableResult(block: Extract<Block, { readonly kind: "toolResult" }>): boolean {
	return EVIDENCE_LINE_RE.test(block.text);
}

function toolCallLine(block: Extract<Block, { readonly kind: "toolCall" }>): string {
	if (block.command !== undefined) return `bash: ${clip(compactCommand(block.command), BRIEF_LINE_CHARS - 18)}`;
	const path = pathArg(block.args);
	const target = path === undefined ? "" : ` ${clip(path, 110)}`;
	return `${block.name}${target}`;
}

const EVIDENCE_LINE_RE =
	/(?:^|\n)\s*(?:error|fatal|fail(?:ed|ure)?|exception|traceback|assertion|panic|failed to|not found|refused|exit code)/i;
const TEST_RE = /\b(?:bun|npm|pnpm|yarn|node|pytest|cargo|go|mvn|gradle)\b[^\n]*(?:test|spec|check|lint|build|tsc)/i;
const WORKFLOW_RE =
	/\bgh\s+(?:pr|issue)\s+[a-z-]+|\bgit\s+(?:commit|push|merge|rebase|revert|cherry-pick|tag|reset|checkout|branch)\b/i;
const EDIT_RE = /(?:^|__)(?:edit|write|edit_file|write_file|multiedit|quick_edit|target_edit|apply_patch|replace)$/i;

function editTool(name: string): boolean {
	return EDIT_RE.test(name.toLowerCase());
}

function testCommand(command: string | undefined): boolean {
	return command !== undefined && TEST_RE.test(command);
}

function workflowCommand(command: string | undefined): boolean {
	return command !== undefined && WORKFLOW_RE.test(command);
}

/** Bash command without its formatting tail or heredoc body; removes shell trivia and keeps the actual work. */
function compactCommand(input: string): string {
	let command = input.replace(/^\s*cd\s+\S+\s*&&\s*/m, "");
	const lines = command.split("\n");
	const first = lines[0]?.trim() ?? command.trim();
	if (lines.length > 1 && /<<-?\s*["']?[A-Za-z_]/.test(first)) command = first;
	else command = first;
	command = command.replace(/\s*\|\s*(?:head|tail|sort|wc|column|tr|cut|awk|uniq|python3|node|bun)(?:\s[^|]*)?$/, "");
	return oneLine(command);
}

function oneLine(text: string): string {
	return text.replace(SKILL_RE, " ").replace(/\s+/g, " ").trim();
}

function clip(text: string, max: number): string {
	return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** Header sections and brief, without the recall note (added once at the end). */
function formatSummary(data: SectionData): string {
	const headers: string[] = [];
	const files = filesSection(data.files);
	if (files) headers.push(files);
	if (data.commits.length > 0) headers.push(`[Commits]\n${data.commits.map((line) => `- ${line}`).join("\n")}`);
	if (data.users.length > 0) headers.push(`[User Messages]\n${data.users.map((line) => `- ${line}`).join("\n")}`);
	const parts: string[] = [];
	if (headers.length > 0) parts.push(headers.join("\n\n"));
	if (data.brief.trim()) parts.push(data.brief.trim());
	return parts.join(SEPARATOR);
}

function filesSection(files: SectionData["files"]): string {
	const lines: string[] = [];
	for (const category of FILE_CATEGORIES) {
		const values = files[category];
		if (values.length > 0) lines.push(`- ${category}: ${values.join(", ")}`);
	}
	return lines.length === 0 ? "" : `[Files And Changes]\n${lines.join("\n")}`;
}

function splitSummary(text: string): { readonly head: string; readonly brief: string } {
	const first = text.split("\n", 1)[0] ?? "";
	if (!/^\[[A-Z]/.test(first)) return { head: "", brief: text.trim() };
	const at = text.indexOf(SEPARATOR);
	if (at < 0) return { head: text.trim(), brief: "" };
	return { head: text.slice(0, at).trim(), brief: text.slice(at + SEPARATOR.length).trim() };
}

function sectionOf(text: string, header: string): string {
	const lines = splitSummary(text).head.split("\n");
	const start = lines.indexOf(`[${header}]`);
	if (start < 0) return "";
	let end = start + 1;
	while (end < lines.length && lines[end]?.trim() !== "") end++;
	return lines.slice(start, end).join("\n").trim();
}

/** Merge a prior summary with a new one, preserving its facts within bounded caps. */
function mergePrevious(prevRaw: string, fresh: string): string {
	const prev = stripRecall(prevRaw);
	const heads: string[] = [];
	const prevFiles = parseFiles(sectionOf(prev, "Files And Changes"));
	const freshFiles = parseFiles(sectionOf(fresh, "Files And Changes"));
	const mergedFiles = mergeFiles(prevFiles, freshFiles);
	const files = filesSection(mergedFiles);
	if (files) heads.push(files);

	const commitsPrev = cleanBullets(sectionOf(prev, "Commits"));
	const commitsFresh = cleanBullets(sectionOf(fresh, "Commits"));
	const commits = mergeCommits(commitsPrev, commitsFresh);
	if (commits.length > 0) heads.push(`[Commits]\n${commits.map((line) => `- ${line}`).join("\n")}`);

	const users = keepNewest(
		[...cleanBullets(sectionOf(prev, "User Messages")), ...cleanBullets(sectionOf(fresh, "User Messages"))],
		USER_MESSAGES_KEPT,
	);
	if (users.length > 0) heads.push(`[User Messages]\n${users.map((line) => `- ${line}`).join("\n")}`);

	const prevBrief = splitSummary(prev).brief;
	const freshBrief = splitSummary(fresh).brief;
	const brief = mergeBrief(prevBrief, freshBrief);
	const parts: string[] = [];
	if (heads.length > 0) parts.push(heads.join("\n\n"));
	if (brief) parts.push(brief);
	return parts.join(SEPARATOR);
}

function stripRecall(text: string): string {
	let out = text.replace(SUMMARY_WRAP_RE, "$1").trim();
	if (out.endsWith(SEPARATOR + RECALL_NOTE)) out = out.slice(0, -(SEPARATOR.length + RECALL_NOTE.length)).trimEnd();
	return out;
}

function cleanBullets(section: string): readonly string[] {
	return section
		.split("\n")
		.filter((line) => line.startsWith("- "))
		.map((line) => line.slice(2).trim());
}

function parseFiles(section: string): Readonly<Record<FileCategory, readonly string[]>> {
	const out: Record<FileCategory, string[]> = { Modified: [], Created: [], Read: [] };
	for (const line of section.split("\n")) {
		const match = line.match(/^- (Modified|Created|Read):\s*(.+)$/);
		if (!match?.[1]) continue;
		const category = match[1] as FileCategory;
		const rest = (match[2] ?? "").replace(/^\s*\(\+\d+ earlier\)\s*/, "");
		for (const item of rest.split(", ")) {
			const value = item.trim();
			if (value.length > 0) out[category].push(value);
		}
	}
	return out;
}

function dedupeTouch(base: readonly string[], added: readonly string[]): string[] {
	const seq = [...base];
	for (const item of added) {
		const at = seq.indexOf(item);
		if (at >= 0) seq.splice(at, 1);
		seq.push(item);
	}
	return seq;
}

function mergeFiles(prev: SectionData["files"], fresh: SectionData["files"]): SectionData["files"] {
	const modified = dedupeTouch(prev.Modified, fresh.Modified);
	// Created loses paths now modified (newest facts decide the category), as pi-vcc does across compactions.
	const created = dedupeTouch(prev.Created, fresh.Created).filter((path) => !modified.includes(path));
	const read = dedupeTouch(prev.Read, fresh.Read);
	return {
		Modified: modified.slice(-FILES_PER_CATEGORY),
		Created: created.slice(-FILES_PER_CATEGORY),
		Read: read.slice(-FILES_PER_CATEGORY),
	};
}

function mergeCommits(prev: readonly string[], fresh: readonly string[]): readonly string[] {
	const seq = dedupeTouch(prev, fresh);
	// A hashless line and its hashed twin are the same commit: prefer the hashed one.
	const out: string[] = [];
	for (const line of seq) {
		const bare = line.replace(/^[0-9a-f]{7,12}:\s*/i, "");
		const hashed = line !== bare;
		if (hashed) {
			const at = out.findIndex((candidate) => candidate.replace(/^[0-9a-f]{7,12}:\s*/i, "") === bare);
			if (at >= 0) out[at] = line;
			else out.push(line);
		} else if (!out.some((candidate) => candidate.replace(/^[0-9a-f]{7,12}:\s*/i, "") === bare)) {
			out.push(line);
		}
	}
	return out.slice(-COMMITS_KEPT);
}

function mergeBrief(prev: string, fresh: string): string {
	if (!prev) return capBrief(fresh);
	if (!fresh) return capBrief(prev);
	const all = prev.split("\n").concat(fresh.split("\n"));
	if (all.length <= BRIEF_MAX_LINES) return all.join("\n");
	const omitted = all.length - BRIEF_MAX_LINES;
	const kept = all.slice(-BRIEF_MAX_LINES);
	const first = kept.findIndex((line) => /^\[[a-z]/.test(line));
	const clean = first > 0 ? kept.slice(first) : kept;
	return `...(${omitted} earlier lines omitted)\n\n${clean.join("\n")}`;
}

function capBrief(text: string): string {
	const lines = text.split("\n");
	if (lines.length <= BRIEF_MAX_LINES) return text;
	const omitted = lines.length - BRIEF_MAX_LINES;
	return `...(${omitted} earlier lines omitted)\n\n${lines.slice(-BRIEF_MAX_LINES).join("\n")}`;
}
