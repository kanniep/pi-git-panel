# @kanniep/pi-git-panel

Zed-style interactive split Git panel extension for [Pi](https://pi.dev) with zero runtime dependencies.

## Features

- **Changed Files Tree**: Collapsible `Conflicted`, `Tracked`, and `Untracked` groups with `+N -M` numstats and selective `[✓]` / `[~]` / `[ ]` staging checkboxes.
- **Live File Diff Pane**: Syntax & intra-line highlighted diffs powered by Pi's native `renderDiff()`, with vertical/horizontal scrolling, scrollbar, line wrap toggle, and scope cycling (`Uncommitted` / `Unstaged` / `Staged`).
- **Streaming LLM Commit Messages**: Inline multiline commit editor with streaming message generation via `ctx.modelRegistry.streamSimple()` (compatible with all configured providers), auto-matching your repository's recent `git log` commit style, plus an in-panel model picker persisted in `~/.pi/agent/git-panel.json`.
- **Git Sync & Discard**: One-key `Fetch`, `Pull (--ff-only)`, `Push`, and per-file `Discard` (with inline `y/n` confirmation).
- **Commit History Tab**: Browse recent commits and inspect their full diffs in the right pane.
- **Keyboard + Fullscreen Mouse Support**: Responsive split-pane layout (`>= 86` cols) with compact fallback and full mouse click/wheel support.
- **Footer Status Badge**: Shows `⎇ branch *N (M✓)` in Pi's status bar.

## Install

```bash
# Install permanently
pi install git:github.com/kanniep/pi-git-panel

# Or pin to a release tag
pi install git:github.com/kanniep/pi-git-panel@v0.1.0

# Or try for a single session
pi -e git:github.com/kanniep/pi-git-panel
```

## Usage

Open the Git panel inside any git repository with **`/git`** or **`alt+g`**.

### Keybindings & Mouse

| Input | Action |
|---|---|
| `j` / `k` or `↑` / `↓` | Navigate files or commits (auto-loads live diff) |
| `Space` or click `[ ]` | Stage / unstage focused file or entire group |
| `a` / `u` | Stage All / Unstage All |
| `x` | Discard file changes (inline `y/n` confirmation) |
| `c` or `Tab` | Focus commit editor (`Tab` cycles Files → Commit → Diff) |
| `g` (or `Ctrl+G` anywhere) | Stream LLM commit message (press again / `Esc` to stop) |
| `m` or click `[model ▾]` | Pick LLM model for commit generation |
| `Ctrl+Enter` / `Alt+Enter` | Commit (`Commit (N)` if staged, else `Commit Tracked`) |
| `f` / `p` / `P` | `git fetch` / `git pull --ff-only` / `git push` |
| `1` / `2` or `[` / `]` | Switch `Changes` ↔ `History` tab |
| `v` / `w` | Cycle diff scope / toggle line wrap |
| `r` | Refresh git status and diff |
| `Esc` / `q` | Cancel stream/picker → exit editor → close panel |

## License

MIT
