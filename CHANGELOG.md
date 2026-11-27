# Changelog

## [0.1.0] - 2026-11-27

### Added
- Initial release of `@kanniep/pi-git-panel`.
- Interactive split-pane Git overlay (`/git` and `alt+g`) with collapsible `Conflicted`, `Tracked`, and `Untracked` file groups, selective staging, and `+N -M` numstats.
- Live scrollable file diff pane with Pi's `renderDiff()` intra-line highlighting, scope cycling, and wrap toggle.
- Inline multiline commit editor with streaming LLM commit message generation via `ctx.modelRegistry.streamSimple()` and persistent in-panel model picker.
- Discard with confirmation, `Fetch` / `Pull` / `Push` sync controls, `History` tab, footer status badge, and fullscreen mouse support.
