// The Pi Roam worker facet: two Durable hooks and one direct tool. Every conversation gets deterministic compaction (no
// summary model call), request-time compression of older tool outputs, and raw-history recall for what either omitted.

import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { CompactionTask, defineExtension, GenerationTask, hook } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
import { compressMessages } from "./compress.ts";
import { condensedPlugin } from "./plugin.ts";
import { recallTool } from "./recall.ts";
import { RECALL_NOTE, summarize } from "./summarize.ts";

export default defineFacet((host) => {
	contribute(host, condensedPlugin.id("agent"), (part) => {
		part.contribute(HarnessPlugins, [
			defineExtension({
				name: condensedPlugin.id("agent"),
				hooks: [
					hook(GenerationTask, {
						beforeRequest: (request) => ({ messages: compressMessages(request.messages) }),
					}),
					hook(CompactionTask, {
						beforeCompact: (compaction) => {
							const summary = summarize({ messages: compaction.messages });
							return { kind: "summary", summary: summary || `No facts were extracted.\n\n${RECALL_NOTE}` };
						},
					}),
				],
				tools: [recallTool()],
			}),
		]);
	});
});
