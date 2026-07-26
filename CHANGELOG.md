# Changelog

All notable changes to Chords Strip are documented in this file.

## [1.3.1] - 2026-07-26

### Added

- A dedicated plugin thumbnail for FeedBack's plugin gallery.
- GitHub Actions checks for the official manifest validator, JavaScript syntax,
  and runtime regression tests.

### Changed

- Label the player and split-screen toggles explicitly as `Chords: on` or
  `Chords: off`, including matching accessibility state and action text.
- Document privacy behavior, support information, and the current
  handshape-only arpeggio limitation.

### Fixed

- Use a chord template's `displayName` when its canonical `name` is empty.

## [1.3.0] - 2026-07-26

### Added

- FeedBack 0.3.0-alpha.1 minimum-host declaration.
- Left-handed chord-diagram rendering.
- Highway visibility handling and privacy-safe client diagnostics.

### Changed

- Use the Host's authoritative string count and difficulty-filtered chords.
- Stop rendering when the player or highway is hidden.
- Cache layout dimensions and reduce per-frame scans and allocations.
- Keep player overlay controls below the v3 chrome layers.

### Fixed

- Make repeated script hydration idempotent, including before `DOMContentLoaded`.
- Preserve wrapper chains installed by other plugins.
- Restore temporary player layout changes during cleanup.

## [1.2.0] - 2026-07-14

### Added

- Chord summary and print-friendly chord sheet.
