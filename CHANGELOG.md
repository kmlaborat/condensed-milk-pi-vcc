## [Unreleased]

### Changed

- Compaction summaries and ranked briefs now run through the vendored pi-vcc headless port rather than a hand-adapted parallel implementation. Pi Roam/Durable still owns compaction cut selection.

## [0.1.0]

### Added

- Deterministic compaction summaries adapted from pi-vcc's structured checkpoint idea; Pi Roam selects the compaction cut.
- Request-time compression of older tool outputs, in the spirit of condensed-milk-pi.
- `vcc_recall` direct tool over this conversation's raw Durable entries.
