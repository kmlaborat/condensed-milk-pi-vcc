# Third-Party Notices

This repository is based on and adapted from two MIT-licensed projects. The pi-vcc compaction core is vendored in `vendor/pi-vcc/`; the condensed-milk-pi request compression and recall ideas are reimplemented for Pi Roam in native modules. The copyright notices and MIT permission terms are retained here and in `licenses/`.

## pi-vcc

- Source: https://github.com/sting8k/pi-vcc
- Copyright: Copyright (c) 2026 sting8k
- License: MIT. The full text is in `licenses/pi-vcc.MIT.txt` and `vendor/pi-vcc/LICENSE`.

## condensed-milk-pi

- Source: https://github.com/tomooshi/condensed-milk-pi
- Copyright: Copyright (c) 2026 tomooshi
- License: MIT. The full text is in `licenses/condensed-milk-pi.MIT.txt`.
- Relationship: `compress.ts` and `cutoff.ts` are native Pi Roam implementations inspired by condensed-milk-pi's static-cutoff policy and output filtering ideas. They are not copied source files; Pi runtime commands, session orchestration, and UI are not included.

The top-level `LICENSE` covers this repository's own code under MIT.

