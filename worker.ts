// The Pi Roam worker facet: two Durable hooks and one direct tool. Every conversation gets deterministic compaction (no
// summary model call), static-cutoff request compression of older tool outputs, and raw-history recall for what either
// omitted.

import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { CompactionTask, defineExtension, GenerationTask, hook } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
import { compressMessages } from "./compress.ts";
import { deriveCutoffState } from "./cutoff.ts";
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
						beforeRequest: async (request, api, context) => {
							const ref = (await api.agent(context)).model;
							const model = ref === undefined ? undefined : api.models.getModel(ref.provider, ref.modelId);
							if (model === undefined) return undefined;
							const { cutoff } = deriveCutoffState(request.messages, model.contextWindow);
							return { messages: compressMessages(request.messages, cutoff) };
						},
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
