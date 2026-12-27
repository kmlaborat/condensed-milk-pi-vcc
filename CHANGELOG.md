## [Unreleased]

### Changed

- Compaction summaries and ranked briefs now run through the vendored pi-vcc headless port rather than a hand-adapted parallel implementation. Pi Roam/Durable still owns compaction cut selection.
- Request compression now follows condensed-milk-pi's static-cutoff policy (30%/45%/60% pressure thresholds with 60%/80%/95% coverage) instead of rolling-window compression of older results. The cutoff is rebuilt from committed assistant usage each request and resets when compaction's summary marker appears.

## [0.1.0]

### Added

- Deterministic compaction summaries adapted from pi-vcc's structured checkpoint idea; Pi Roam selects the compaction cut.
- Request-time compression of older tool outputs, in the spirit of condensed-milk-pi.
- `vcc_recall` direct tool over this conversation's raw Durable entries.
