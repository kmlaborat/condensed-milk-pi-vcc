# Condensed Milk + VCC

Pi Roam plugin implementing both upstream ideas natively:

- **VCC compaction**: a `beforeCompact` hook writes a deterministic structured summary without a summarizer model call. Pi Roam still selects the cut using Durable's compaction policy.
- **condensed-milk compression**: a `beforeRequest` hook compresses older tool outputs for one request only; stored history stays unchanged.
- **Recall**: a direct `vcc_recall` tool searches or reads raw Durable entries, including tool arguments and output either mechanism omitted.

The npm package is `condensed-milk-pi-vcc`. Pi Roam manifest names need a dot, so its plugin name is `condensed-milk-pi.vcc`.

## Upstream relationship

Pi-vcc's compaction algorithm is tracked from upstream; condensed-milk-pi's request compression remains a native Pi Roam implementation.

- **pi-vcc**: `vendor/pi-vcc/` is a git subtree of `kmlaborat/pi-vcc`, branch `pi-roam-port`. The port branch exposes the compaction core as a headless ES module, with Pi Roam inbound messages normalized by `summarize.ts`. Pi Roam/Durable still selects the compaction cut, so pi-vcc's own cut choice is not reproduced.
- **condensed-milk-pi**: its Pi runtime orchestration (commands, footer status, Pi session files) is deliberately absent. Request-time output compression and raw-history recall are implemented for Pi Roam's Durable hooks.

`THIRD_PARTY_NOTICES.md` records upstream copyrights. Vendor updates are performed in the fork first, then pulled into this repository:

```sh
git subtree pull --prefix=vendor/pi-vcc \
  https://github.com/kmlaborat/pi-vcc.git pi-roam-port \
  --squash -m "Update vendored pi-vcc port"
```

## Develop

```sh
npm install --ignore-scripts
npm run format
npm run check
npm test
```
