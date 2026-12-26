# Condensed Milk + VCC

Pi Roam plugin implementing both upstream ideas natively:

- **VCC compaction**: a `beforeCompact` hook writes a deterministic structured summary without a summarizer model call. Pi Roam still selects the cut using Durable's compaction policy.
- **condensed-milk compression**: a `beforeRequest` hook compresses older tool outputs for one request only; stored history stays unchanged.
- **Recall**: a direct `vcc_recall` tool searches or reads raw Durable entries, including tool arguments and output either mechanism omitted.

The npm package is `condensed-milk-pi-vcc`. Pi Roam manifest names need a dot, so its plugin name is `condensed-milk-pi.vcc`.

## Upstream relationship

This is a native Pi Roam port, not a runtime bridge. It keeps the algorithms' observable ideas (structured headers, merged earlier summaries, ranked brief, output filtering, raw-history recall) in plain modules and does not depend on pi-coding-agent's extension runtime.

- pi-vcc's compaction cut is selected by Pi Roam/Durable, so this plugin cannot reproduce pi-vcc's exact boundaries. Its summary/ranking/filter changes are adapted here by hand when upstream improves them.
- condensed-milk-pi's Pi runtime orchestration (commands, footer status, Pi session files) is deliberately absent; its filtering purpose is implemented for Pi Roam's Durable request hooks.

Both upstream projects are MIT-licensed; their copyright notices and licenses remain with their repositories.

## Develop

```sh
npm install --ignore-scripts
npm run format
npm run check
npm test
```
