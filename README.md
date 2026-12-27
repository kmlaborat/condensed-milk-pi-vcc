# Condensed Milk + VCC

Pi Roam plugin implementing both upstream ideas natively:

- **VCC compaction**: a `beforeCompact` hook writes a deterministic structured summary without a summarizer model call. Pi Roam still selects the cut using Durable's compaction policy.
- **condensed-milk compression**: a `beforeRequest` hook applies condensed-milk-pi's static-cutoff policy in memory for one request only. The cutoff stays fixed until context usage crosses a pressure threshold (30%, 45%, or 60%, covering 60%, 80%, 95% of messages); it never slides with the newest messages, so earlier request bytes stay cache-stable. The state is rebuilt from committed assistant usage on every request, and a compaction summary starts a new epoch. Results before the cutoff are compressed; the rest stay whole. Stored history stays unchanged.
- **Recall**: a direct `vcc_recall` tool searches or reads raw Durable entries, including tool arguments and output either mechanism omitted.

The npm package is `condensed-milk-pi-vcc`. Pi Roam manifest names need a dot, so its plugin name is `condensed-milk-pi.vcc`.

## Upstream relationship

Pi-vcc's compaction algorithm is tracked from upstream; condensed-milk-pi's request compression remains a native Pi Roam implementation. Both upstream projects are acknowledged in `THIRD_PARTY_NOTICES.md` and their MIT license texts are retained in `licenses/`.

- **pi-vcc** ([sting8k/pi-vcc](https://github.com/sting8k/pi-vcc)): `vendor/pi-vcc/` is a git subtree of `kmlaborat/pi-vcc`, branch `pi-roam-port`. The port branch exposes the compaction core as a headless ES module, with Pi Roam inbound messages normalized by `summarize.ts`. Pi Roam/Durable still selects the compaction cut, so pi-vcc's own cut choice is not reproduced.
- **condensed-milk-pi** ([tomooshi/condensed-milk-pi](https://github.com/tomooshi/condensed-milk-pi)): this plugin's request-time compression is a native rewrite inspired by its static-cutoff policy and tool-output filtering ideas; its Pi runtime orchestration (commands, footer status, Pi session files) is deliberately absent. Copyright and MIT terms are retained; `compress.ts` and `cutoff.ts` are not copied source files.

`THIRD_PARTY_NOTICES.md` records upstream copyrights.

### Updating pi-vcc

Port upstream changes to the fork's `pi-roam-port` branch first, test it there, and push it. Then pull the branch into this repository's subtree.

```sh
# Fork checkout: apply upstream changes on top of the Pi Roam port.
git fetch upstream
git switch pi-roam-port
git merge upstream/master
# Resolve port conflicts, run the core tests and typecheck, then publish the port.
git push origin pi-roam-port

# Integration checkout: vendor the updated port.
git subtree pull --prefix=vendor/pi-vcc \
  https://github.com/kmlaborat/pi-vcc.git pi-roam-port \
  --squash -m "Update vendored pi-vcc port"
```

The fork's upstream is `https://github.com/sting8k/pi-vcc.git`; `master` tracks it unchanged. Pi Roam port changes stay on `pi-roam-port`.

## Develop

```sh
npm install --ignore-scripts
npm run format
npm run check
npm test
```
