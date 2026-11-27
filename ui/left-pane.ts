import { basename, dirname } from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { CURSOR_MARKER, type Editor, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type {
	CommitLogEntry,
	FileGroupKind,
	FocusZone,
	GitFileEntry,
	GitSnapshot,
	PanelTab,
	StageState,
	SyncAction,
} from "../types.js";
import { fitLine, fitLineRaw, type HitRegion, joinRow, padRight } from "./layout.js";

export type ChangeRow =
	| { kind: "group"; group: FileGroupKind; label: string; files: GitFileEntry[]; collapsed: boolean }
	| { kind: "file"; file: GitFileEntry };

export interface LeftPaneRenderState {
	snapshot: GitSnapshot;
	history: CommitLogEntry[];
	rows: ChangeRow[];
	activeTab: PanelTab;
	focusZone: FocusZone;
	cursorIndex: number;
	listScroll: number;
	editor: Editor;
	editorFocused: boolean;
	generating: boolean;
	commitBusy: boolean;
	syncBusy: SyncAction | null;
	selectedModel?: Model<Api>;
	modelPickerOpen: boolean;
	modelCandidates: Model<Api>[];
	modelPickerIndex: number;
	pendingDiscard: GitFileEntry | null;
	statusMessage: { text: string; kind: "info" | "success" | "warning" | "error" } | null;
}

export function buildChangeRows(
	files: GitFileEntry[],
	collapsedGroups: ReadonlySet<FileGroupKind>,
): ChangeRow[] {
	const groups: Array<{ kind: FileGroupKind; label: string }> = [
		{ kind: "conflicted", label: "Conflicted" },
		{ kind: "tracked", label: "Tracked" },
		{ kind: "untracked", label: "Untracked" },
	];

	const rows: ChangeRow[] = [];
	for (const g of groups) {
		const groupFiles = files.filter((f) => f.group === g.kind);
		if (groupFiles.length === 0) continue;
		const collapsed = collapsedGroups.has(g.kind);
		rows.push({ kind: "group", group: g.kind, label: g.label, files: groupFiles, collapsed });
		if (!collapsed) {
			for (const f of groupFiles) {
				rows.push({ kind: "file", file: f });
			}
		}
	}
	return rows;
}

function groupStageState(files: GitFileEntry[]): StageState {
	if (files.length === 0) return "unstaged";
	let staged = 0;
	let partial = 0;
	for (const f of files) {
		if (f.stageState === "staged") staged++;
		else if (f.stageState === "partial") partial++;
	}
	if (staged === files.length) return "staged";
	if (staged > 0 || partial > 0) return "partial";
	return "unstaged";
}

function renderCheckbox(state: StageState, theme: Theme): string {
	if (state === "staged") return theme.fg("success", "[✓]");
	if (state === "partial") return theme.fg("warning", "[~]");
	return theme.fg("dim", "[ ]");
}

function renderStatusBadge(file: GitFileEntry, theme: Theme): string {
	switch (file.displayCode) {
		case "A":
			return theme.fg("success", "A");
		case "D":
			return theme.fg("error", "D");
		case "R":
		case "C":
			return theme.fg("accent", file.displayCode);
		case "U":
			return theme.fg("error", theme.bold("!"));
		case "?":
			return theme.fg("muted", "?");
		default:
			return theme.fg("warning", "M");
	}
}

function renderFileStats(file: GitFileEntry, theme: Theme): string {
	if (file.binary) return theme.fg("dim", "bin");
	const parts: string[] = [];
	if (file.additions > 0) parts.push(theme.fg("success", `+${file.additions}`));
	if (file.deletions > 0) parts.push(theme.fg("error", `-${file.deletions}`));
	return parts.join(" ");
}

function extractEditorBodyLines(editor: Editor, width: number, maxLines: number, theme: Theme): string[] {
	const raw = editor.render(Math.max(8, width));
	// Editor renders top border line [0] and bottom border line [length - 1]
	const inner = raw.length >= 2 ? raw.slice(1, -1) : raw;
	const text = editor.getText();
	if (!editor.focused && text.trim().length === 0) {
		const out = [fitLine(" " + theme.fg("dim", "Enter commit message..."), width)];
		while (out.length < maxLines) out.push(" ".repeat(width));
		return out;
	}

	let start = 0;
	if (inner.length > maxLines) {
		const cursorIdx = inner.findIndex((l) => l.includes(CURSOR_MARKER));
		if (cursorIdx >= 0) {
			start = Math.max(0, Math.min(inner.length - maxLines, cursorIdx - maxLines + 1));
		} else {
			start = Math.max(0, inner.length - maxLines);
		}
	}

	const slice = inner.slice(start, start + maxLines);
	const out = slice.map((l) => fitLineRaw(l, width));
	while (out.length < maxLines) out.push(" ".repeat(width));
	return out;
}

export function renderLeftPane(
	state: LeftPaneRenderState,
	width: number,
	totalHeight: number,
	originX: number,
	originY: number,
	theme: Theme,
	hitRegions: HitRegion[],
): { lines: string[]; listHeight: number; newListScroll: number } {
	const lines: string[] = [];
	const { snapshot } = state;

	// ── Row 0: Tabs + Summary + Stage All ────────────────────────
	const changesLabel = `Changes (${snapshot.files.length})`;
	const historyLabel = "History";
	const tabChangesText =
		state.activeTab === "changes"
			? theme.style(` ${changesLabel} `, { fg: "accent", bold: true })
			: theme.fg("muted", ` ${changesLabel} `);
	const tabHistoryText =
		state.activeTab === "history"
			? theme.style(` ${historyLabel} `, { fg: "accent", bold: true })
			: theme.fg("muted", ` ${historyLabel} `);

	const changesTabW = visibleWidth(tabChangesText);
	const historyTabW = visibleWidth(tabHistoryText);
	hitRegions.push({
		x1: originX,
		y1: originY,
		x2: originX + changesTabW - 1,
		y2: originY,
		id: "tab:changes",
	});
	hitRegions.push({
		x1: originX + changesTabW + 1,
		y1: originY,
		x2: originX + changesTabW + historyTabW,
		y2: originY,
		id: "tab:history",
	});

	const allStaged =
		snapshot.files.length > 0 && snapshot.files.every((f) => f.stageState === "staged");
	const stageBtnLabel = allStaged ? "[Unstage All]" : "[Stage All]";
	const stageBtn = snapshot.files.length > 0 ? theme.fg("accent", stageBtnLabel) : "";
	const summaryParts: string[] = [];
	if (snapshot.totalAdditions > 0) summaryParts.push(theme.fg("success", `+${snapshot.totalAdditions}`));
	if (snapshot.totalDeletions > 0) summaryParts.push(theme.fg("error", `-${snapshot.totalDeletions}`));
	const rightTop = [summaryParts.join(" "), stageBtn].filter(Boolean).join(" ");

	if (stageBtn) {
		const btnW = visibleWidth(stageBtn);
		hitRegions.push({
			x1: originX + width - btnW,
			y1: originY,
			x2: originX + width - 1,
			y2: originY,
			id: "btn:stage-all",
		});
	}

	lines.push(joinRow(`${tabChangesText} ${tabHistoryText}`, rightTop, width));

	// ── Row 1: Separator ─────────────────────────────────────────
	lines.push(theme.fg("dim", "─".repeat(width)));

	// Calculate bottom dock height (only shown on changes tab; on history tab show compact footer)
	const editorLinesCount = 3;
	const bottomDockHeight = state.activeTab === "changes" ? 1 + 1 + 1 + editorLinesCount + 1 + 1 : 2;
	const listHeight = Math.max(3, totalHeight - 2 - bottomDockHeight);
	const listOriginY = originY + 2;

	let newListScroll = state.listScroll;

	// ── Model Picker Overlay inside List Area ────────────────────
	if (state.modelPickerOpen) {
		lines.push(fitLine(" " + theme.fg("accent", theme.bold("Select Commit LLM Model (↑/↓, Enter, Esc)")), width));
		const visibleRows = Math.max(1, listHeight - 1);
		const start = Math.max(
			0,
			Math.min(
				Math.max(0, state.modelCandidates.length - visibleRows),
				state.modelPickerIndex - Math.floor(visibleRows / 2),
			),
		);
		for (let i = 0; i < visibleRows; i++) {
			const idx = start + i;
			const model = state.modelCandidates[idx];
			if (!model) {
				lines.push(" ".repeat(width));
				continue;
			}
			const isSelected = idx === state.modelPickerIndex;
			const isCurrent =
				state.selectedModel &&
				model.provider === state.selectedModel.provider &&
				model.id === state.selectedModel.id;
			const prefix = isSelected ? theme.fg("accent", " ▸ ") : "   ";
			const check = isCurrent ? theme.fg("success", "● ") : "  ";
			const label = `${model.id} ${theme.fg("dim", `(${model.provider})`)}`;
			const rowText = fitLine(prefix + check + label, width);
			lines.push(isSelected ? theme.bg("selectedBg", rowText) : rowText);
			hitRegions.push({
				x1: originX,
				y1: listOriginY + 1 + i,
				x2: originX + width - 1,
				y2: listOriginY + 1 + i,
				id: "model:pick",
				payload: idx,
			});
		}
	} else if (state.activeTab === "changes") {
		const totalRows = state.rows.length;
		if (totalRows === 0) {
			const padTop = Math.max(0, Math.floor((listHeight - 2) / 2));
			for (let i = 0; i < listHeight; i++) {
				if (i === padTop) {
					lines.push(fitLine("  " + theme.fg("success", "✓ Working tree clean"), width));
				} else if (i === padTop + 1) {
					lines.push(fitLine("  " + theme.fg("dim", "Press 2 for History or r to refresh"), width));
				} else {
					lines.push(" ".repeat(width));
				}
			}
		} else {
			if (state.cursorIndex < newListScroll) newListScroll = state.cursorIndex;
			if (state.cursorIndex >= newListScroll + listHeight) {
				newListScroll = state.cursorIndex - listHeight + 1;
			}
			newListScroll = Math.max(0, Math.min(Math.max(0, totalRows - listHeight), newListScroll));

			for (let i = 0; i < listHeight; i++) {
				const idx = newListScroll + i;
				const row = state.rows[idx];
				const rowY = listOriginY + i;
				if (!row) {
					lines.push(" ".repeat(width));
					continue;
				}
				const isCursor = idx === state.cursorIndex;
				const isFocused = state.focusZone === "list";

				if (row.kind === "group") {
					const arrow = row.collapsed ? "▸" : "▾";
					const gState = groupStageState(row.files);
					const checkbox = renderCheckbox(gState, theme);
					const left = ` ${isCursor && isFocused ? theme.fg("accent", "▸") : " "} ${theme.fg("muted", `${arrow} ${row.label}`)}`;
					const right = `${theme.fg("dim", String(row.files.length))} ${checkbox} `;
					const rendered = joinRow(left, right, width);
					lines.push(isCursor && isFocused ? theme.bg("selectedBg", rendered) : rendered);

					hitRegions.push({
						x1: originX,
						y1: rowY,
						x2: originX + width - 5,
						y2: rowY,
						id: "list:select",
						payload: idx,
					});
					hitRegions.push({
						x1: originX + width - 4,
						y1: rowY,
						x2: originX + width - 1,
						y2: rowY,
						id: "list:toggle-stage",
						payload: idx,
					});
				} else {
					const file = row.file;
					const badge = renderStatusBadge(file, theme);
					const stats = renderFileStats(file, theme);
					const checkbox = renderCheckbox(file.stageState, theme);
					const right = `${stats ? stats + " " : ""}${checkbox} `;

					const name = basename(file.path);
					const dir = dirname(file.path);
					const dirSuffix = dir && dir !== "." ? " " + theme.fg("dim", dir) : "";
					const cursorMark = isCursor ? (isFocused ? theme.fg("accent", "▸") : theme.fg("muted", "▸")) : " ";
					const nameStyled = isCursor ? theme.bold(name) : name;
					const left = ` ${cursorMark} ${badge} ${nameStyled}${dirSuffix}`;

					const rendered = joinRow(left, right, width);
					lines.push(isCursor && isFocused ? theme.bg("selectedBg", rendered) : rendered);

					hitRegions.push({
						x1: originX,
						y1: rowY,
						x2: originX + width - 5,
						y2: rowY,
						id: "list:select",
						payload: idx,
					});
					hitRegions.push({
						x1: originX + width - 4,
						y1: rowY,
						x2: originX + width - 1,
						y2: rowY,
						id: "list:toggle-stage",
						payload: idx,
					});
				}
			}
		}
	} else {
		// History tab
		const totalCommits = state.history.length;
		if (totalCommits === 0) {
			for (let i = 0; i < listHeight; i++) {
				lines.push(i === 1 ? fitLine("  " + theme.fg("dim", "No commits yet"), width) : " ".repeat(width));
			}
		} else {
			if (state.cursorIndex < newListScroll) newListScroll = state.cursorIndex;
			if (state.cursorIndex >= newListScroll + listHeight) {
				newListScroll = state.cursorIndex - listHeight + 1;
			}
			newListScroll = Math.max(0, Math.min(Math.max(0, totalCommits - listHeight), newListScroll));

			for (let i = 0; i < listHeight; i++) {
				const idx = newListScroll + i;
				const commit = state.history[idx];
				const rowY = listOriginY + i;
				if (!commit) {
					lines.push(" ".repeat(width));
					continue;
				}
				const isCursor = idx === state.cursorIndex;
				const isFocused = state.focusZone === "list";
				const mark = isCursor ? theme.fg("accent", "▸") : " ";
				const left = ` ${mark} ${theme.fg("warning", commit.shortHash)} ${isCursor ? theme.bold(commit.subject) : commit.subject}`;
				const right = theme.fg("dim", commit.relativeDate) + " ";
				const rendered = joinRow(left, right, width);
				lines.push(isCursor && isFocused ? theme.bg("selectedBg", rendered) : rendered);

				hitRegions.push({
					x1: originX,
					y1: rowY,
					x2: originX + width - 1,
					y2: rowY,
					id: "history:select",
					payload: idx,
				});
			}
		}
	}

	// ── Bottom Dock ──────────────────────────────────────────────
	const dockY = originY + lines.length;
	lines.push(theme.fg("dim", "─".repeat(width)));

	if (state.activeTab === "history") {
		const c = state.history[state.cursorIndex];
		const info = c
			? ` ${theme.fg("warning", c.shortHash)} ${theme.fg("muted", c.author)} · ${theme.fg("dim", c.relativeDate)}`
			: theme.fg("dim", " Select a commit to inspect its diff");
		lines.push(fitLine(info, width));
		return { lines, listHeight, newListScroll };
	}

	// Row: Branch + Sync actions
	const syncRowY = dockY + 1;
	const abParts: string[] = [];
	if (snapshot.ahead > 0) abParts.push(theme.fg("success", `↑${snapshot.ahead}`));
	if (snapshot.behind > 0) abParts.push(theme.fg("warning", `↓${snapshot.behind}`));
	const branchText = ` ${theme.fg("accent", "⎇")} ${theme.bold(snapshot.branch)}${abParts.length ? " " + abParts.join(" ") : ""}`;

	const fetchBtn = state.syncBusy === "fetch" ? theme.fg("warning", "[…Fetch]") : theme.fg("muted", "[Fetch]");
	const pullBtn = state.syncBusy === "pull" ? theme.fg("warning", "[…Pull]") : theme.fg("muted", "[Pull]");
	const pushBtn = state.syncBusy === "push" ? theme.fg("warning", "[…Push]") : theme.fg("muted", "[Push]");
	const syncBtns = `${fetchBtn} ${pullBtn} ${pushBtn} `;

	const pushW = visibleWidth(pushBtn);
	const pullW = visibleWidth(pullBtn);
	const fetchW = visibleWidth(fetchBtn);
	const pushX1 = originX + width - 1 - pushW;
	const pullX1 = pushX1 - 1 - pullW;
	const fetchX1 = pullX1 - 1 - fetchW;

	hitRegions.push({ x1: fetchX1, y1: syncRowY, x2: fetchX1 + fetchW - 1, y2: syncRowY, id: "btn:fetch" });
	hitRegions.push({ x1: pullX1, y1: syncRowY, x2: pullX1 + pullW - 1, y2: syncRowY, id: "btn:pull" });
	hitRegions.push({ x1: pushX1, y1: syncRowY, x2: pushX1 + pushW - 1, y2: syncRowY, id: "btn:push" });

	lines.push(joinRow(branchText, syncBtns, width));

	// Row: Commit editor header
	const edHeaderY = syncRowY + 1;
	const edFocused = state.focusZone === "commit";
	const edLabel = edFocused
		? theme.fg("accent", theme.bold(" ▸ Commit Message"))
		: theme.fg("muted", "   Commit Message");
	const edHint = state.generating
		? theme.fg("warning", "streaming… (Esc) ")
		: theme.fg("dim", "^G gen · ^↵ commit ");
	lines.push(joinRow(edLabel, edHint, width));

	// Rows: Commit editor body (3 lines)
	const edBodyY = edHeaderY + 1;
	const edBody = extractEditorBodyLines(state.editor, width, editorLinesCount, theme);
	for (let i = 0; i < edBody.length; i++) {
		lines.push(edBody[i]!);
	}
	hitRegions.push({
		x1: originX,
		y1: edHeaderY,
		x2: originX + width - 1,
		y2: edBodyY + editorLinesCount - 1,
		id: "focus:commit",
	});

	// Row: Action bar (Generate + Model picker + Commit button)
	const actionY = edBodyY + editorLinesCount;
	const genBtn = state.generating ? theme.fg("warning", "[■ Stop]") : theme.fg("accent", "[✨ Gen]");
	const stagedCount = snapshot.files.filter(
		(f) => f.stageState === "staged" || f.stageState === "partial",
	).length;
	const commitText = state.commitBusy
		? "[Committing…]"
		: stagedCount > 0
			? `[Commit (${stagedCount})]`
			: "[Commit Tracked]";
	const canCommit = !state.commitBusy && !snapshot.hasConflicts && snapshot.files.length > 0;
	const commitBtn = canCommit ? theme.style(commitText, { fg: "success", bold: true }) : theme.fg("dim", commitText);

	const rawModelName = state.selectedModel?.id ?? "no model";
	const modelBudget = Math.max(6, width - visibleWidth(genBtn) - visibleWidth(commitBtn) - 8);
	const shortModel = truncateToWidth(rawModelName, modelBudget, "…");
	const modelBtn = theme.fg("muted", `[${shortModel} ▾]`);

	const genW = visibleWidth(genBtn);
	const modelW = visibleWidth(modelBtn);
	const commitW = visibleWidth(commitBtn);

	hitRegions.push({ x1: originX + 1, y1: actionY, x2: originX + genW, y2: actionY, id: "btn:generate" });
	hitRegions.push({
		x1: originX + 2 + genW,
		y1: actionY,
		x2: originX + 1 + genW + modelW,
		y2: actionY,
		id: "btn:model",
	});
	hitRegions.push({
		x1: originX + width - 1 - commitW,
		y1: actionY,
		x2: originX + width - 2,
		y2: actionY,
		id: "btn:commit",
	});

	lines.push(joinRow(` ${genBtn} ${modelBtn}`, `${commitBtn} `, width));

	// Row: Footer (Discard confirmation OR Status message OR Last Commit)
	let footerLine: string;
	if (state.pendingDiscard) {
		footerLine = theme.style(
			` Discard ${state.pendingDiscard.path}? [y] Confirm  [n/Esc] Cancel`,
			{ fg: "error", bold: true },
		);
	} else if (state.statusMessage) {
		const color =
			state.statusMessage.kind === "error"
				? "error"
				: state.statusMessage.kind === "warning"
					? "warning"
					: state.statusMessage.kind === "success"
						? "success"
						: "accent";
		footerLine = " " + theme.fg(color, state.statusMessage.text);
	} else if (snapshot.lastCommit) {
		footerLine =
			" " +
			theme.fg("dim", "↳ ") +
			theme.fg("muted", snapshot.lastCommit.shortHash + " ") +
			theme.fg("dim", snapshot.lastCommit.subject);
	} else {
		footerLine = " " + theme.fg("dim", "No commits yet");
	}
	lines.push(fitLine(footerLine, width));

	return { lines, listHeight, newListScroll };
}
