# Curated plugin candidacy: Chords Strip

Use this text as the body of the initial FeedBack Discussion or issue.

## Summary

I would like to propose **Chords Strip** for inclusion in FeedBack's curated
plugin list.

- Repository: https://github.com/glferrari1969/feedBack-plugin-chordsstrip
- Plugin ID: `chordsstrip`
- Current version: `1.3.1`
- Category: `practice`
- License: MIT
- Minimum FeedBack version: `0.3.0-alpha.1`

Chords Strip displays synchronized chord diagrams in a renderer-independent
overlay during playback. It supports the main player and split-screen highway
instances, follows the active difficulty and string count, supports left-handed
and inverted layouts, and provides printable chord summaries.

## Compliance and validation

- The manifest validates against feedBack-plugin-spec v1.0.0.
- The plugin declares `plugin-runtime-idempotent.v1`.
- Repeated hydration preserves existing wrapper chains and does not duplicate
  listeners or wrappers.
- Rendering stops while the player/highway is hidden.
- Layout dimensions and chord scans are cached to avoid per-frame DOM queries
  and broad mutation observers.
- The plugin has no Python dependencies, routes, or external network access.
- Automated syntax, manifest, and runtime tests run in GitHub Actions.

## Public APIs used

- `window.createHighway`
- highway lifecycle methods (`init`, `stop`, `resize`)
- `getFilteredChords()` / `getChords()`
- `getChordTemplates()`
- `getTime()`, `getBeats()`, `getSongInfo()`
- public string-count, inversion, left-handed, and visibility state exposed by
  the active highway
- FeedBack's local song-information endpoint for printable summary metadata

## Known limitation

Arpeggios represented only by `handShapes` cannot currently be shown by the
renderer-independent strip because the public highway API does not expose a
handshape getter. The plugin deliberately avoids reaching into core-private or
3D-renderer-private state. Chord templates with a public `displayName` are
supported.

## Review request

Please confirm:

1. whether a curated-list entry should be proposed directly in a pull request;
2. which repository/file currently owns that list; and
3. whether maintainers want a separate proposal for a public
   `getFilteredHandShapes()` API.

I am happy to address review feedback and maintain compatibility with future
FeedBack releases.

---

Submission commits to FeedBack must include a DCO `Signed-off-by` trailer.
