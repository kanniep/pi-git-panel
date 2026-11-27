import type { Api, Model } from "@earendil-works/pi-ai";
import {
	type ExtensionContext,
	getSelectListTheme,
	type Theme,
} from "@earendil-works/pi-coding-agent";
import {
	type Component,
	Editor,
	type EditorTheme,
	type Focusable,
	Key,
	matchesKey,
	type TUI,
	type TuiMouseEvent,
	type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import {
	getCandidateModels,
	loadPanelConfig,
	resolveInitialCommitModel,
	savePanelConfig,
	streamCommitMessage,
} from "../commit-llm.js";
import { formatUnifiedDiff } from "../diff-format.js";
import {
	commitChanges,
	discardFile,
	getCommitContextForLLM,
	getCommitDiff,
	getFileDiff,
	getHistory,
	getSnapshot,
	type GitRunner,
	runSync,
	stageAll,
	stageFiles,
	unstageAll,
	unstageFiles,
} from "../git.js";
import type {
	CommitLogEntry,
	FileGroupKind,
	FocusZone,
	GitFileEntry,
	GitSnapshot,
	PanelConfig,
	PanelTab,
	SyncAction,
} from "../types.js";
import { DiffPane } from "./diff-pane.js";
import { fitLine, type HitRegion, hitTest, joinRow } from "./layout.js";
import { buildChangeRows, type ChangeRow, renderLeftPane } from "./left-pane.js";

export interface GitPanelOptions {
	tui: TUI;
	theme: Theme;
	ctx: ExtensionContext;
	runner: GitRunner;
	initialSnapshot: GitSnapshot;
	done: (result: { committed: boolean }) => void;
}

export class GitPanelComponent implements Component, Focusable {
	private tui: TUI;
	private theme: Theme;
	private ctx: ExtensionContext;
	private runner: GitRunner;
	private done: (result: { committed: boolean }) => void;

	private snapshot: GitSnapshot;
	private history: CommitLogEntry[] = [];
	private historyLoaded = false;
	private activeTab: PanelTab = "changes";
	private focusZone: FocusZone = "list";
	private collapsedGroups = new Set<FileGroupKind>();
	private rows: ChangeRow[] = [];
	private cursorIndex = 0;
	private listScroll = 0;
	private lastListHeight = 10;
	private lastDiffHeight = 16;
	private lastDiffWidth = 50;
	private lastSplitMode = true;
	private compactShowDiff = false;

	private editor: Editor;
	private diffPane = new DiffPane();
	private diffCache = new Map<string, string[]>();
	private diffRequestId = 0;

	private config: PanelConfig;
	private modelCandidates: Model<Api>[];
	private selectedModel?: Model<Api>;
	private modelPickerOpen = false;
	private modelPickerIndex = 0;

	private generating = false;
	private abortController: AbortController | null = null;
	private commitBusy = false;
	private syncBusy: SyncAction | null = null;
	private pendingDiscard: GitFileEntry | null = null;
	private statusMessage: { text: string; kind: "info" | "success" | "warning" | "error" } | null = null;
	private anyCommitted = false;

	private hitRegions: HitRegion[] = [];
	private leftBounds = { x1: 0, y1: 0, x2: 0, y2: 0 };
	private diffBounds = { x1: 0, y1: 0, x2: 0, y2: 0 };

	private _focused = true;
	get focused(): boolean {
		return this._focused;
	}
	set focused(value: boolean) {
		this._focused = value;
		this.syncEditorFocus();
	}

	readonly capturesViewportInput = true;

	constructor(opts: GitPanelOptions) {
		this.tui = opts.tui;
		this.theme = opts.theme;
		this.ctx = opts.ctx;
		this.runner = opts.runner;
		this.snapshot = opts.initialSnapshot;
		this.done = opts.done;

		this.config = loadPanelConfig();
		if (this.config.diffWrap) this.diffPane.wrap = true;
		if (this.config.diffScope) this.diffPane.scope = this.config.diffScope;

		this.modelCandidates = getCandidateModels(this.ctx);
		this.selectedModel = resolveInitialCommitModel(this.ctx, this.modelCandidates, this.config);

		const editorTheme: EditorTheme = {
			borderColor: (s: string) => this.theme.fg("border", s),
			selectList: getSelectListTheme(),
		};
		this.editor = new Editor(this.tui, editorTheme, { paddingX: 1 });
		this.editor.disableSubmit = true;
		this.syncEditorFocus();

		this.rebuildRows();
		// Jump cursor to first file row if available
		const firstFileIdx = this.rows.findIndex((r) => r.kind === "file");
		if (firstFileIdx >= 0) this.cursorIndex = firstFileIdx;

		void this.loadActiveDiff();
	}

	invalidate(): void {
		this.editor.invalidate();
		this.diffCache.clear();
	}

	dispose(): void {
		if (this.abortController) {
			this.abortController.abort();
			this.abortController = null;
		}
	}

	private syncEditorFocus(): void {
		this.editor.focused = this._focused && this.focusZone === "commit" && !this.modelPickerOpen && !this.pendingDiscard;
	}

	private setFocusZone(zone: FocusZone): void {
		this.focusZone = zone;
		this.syncEditorFocus();
		this.tui.requestRender();
	}

	private setStatus(text: string | null, kind: "info" | "success" | "warning" | "error" = "info"): void {
		this.statusMessage = text ? { text, kind } : null;
		this.tui.requestRender();
	}

	private rebuildRows(preservePath?: string): void {
		this.rows = buildChangeRows(this.snapshot.files, this.collapsedGroups);
		if (preservePath) {
			const idx = this.rows.findIndex((r) => r.kind === "file" && r.file.path === preservePath);
			if (idx >= 0) {
				this.cursorIndex = idx;
				return;
			}
		}
		if (this.activeTab === "changes") {
			this.cursorIndex = Math.max(0, Math.min(Math.max(0, this.rows.length - 1), this.cursorIndex));
		} else {
			this.cursorIndex = Math.max(0, Math.min(Math.max(0, this.history.length - 1), this.cursorIndex));
		}
	}

	private getFocusedFile(): GitFileEntry | undefined {
		if (this.activeTab !== "changes") return undefined;
		const row = this.rows[this.cursorIndex];
		return row?.kind === "file" ? row.file : undefined;
	}

	private async refreshAll(preservePath?: string): Promise<void> {
		try {
			const targetPath = preservePath ?? this.getFocusedFile()?.path;
			this.snapshot = await getSnapshot(this.runner, this.snapshot.repoRoot);
			this.diffCache.clear();
			this.rebuildRows(targetPath);
			if (this.activeTab === "history") {
				this.history = await getHistory(this.runner, 50);
				this.historyLoaded = true;
				this.cursorIndex = Math.max(0, Math.min(Math.max(0, this.history.length - 1), this.cursorIndex));
			}
			this.tui.requestRender();
			await this.loadActiveDiff();
		} catch (err) {
			this.setStatus(err instanceof Error ? err.message : String(err), "error");
		}
	}

	private async switchTab(tab: PanelTab): Promise<void> {
		if (this.activeTab === tab) return;
		this.activeTab = tab;
		this.cursorIndex = 0;
		this.listScroll = 0;
		this.compactShowDiff = false;
		this.pendingDiscard = null;
		this.modelPickerOpen = false;
		if (this.focusZone === "commit") this.setFocusZone("list");

		if (tab === "changes") {
			const firstFile = this.rows.findIndex((r) => r.kind === "file");
			if (firstFile >= 0) this.cursorIndex = firstFile;
		} else if (!this.historyLoaded) {
			this.history = await getHistory(this.runner, 50);
			this.historyLoaded = true;
		}
		this.tui.requestRender();
		await this.loadActiveDiff();
	}

	private async loadActiveDiff(): Promise<void> {
		const reqId = ++this.diffRequestId;

		if (this.activeTab === "history") {
			const commit = this.history[this.cursorIndex];
			if (!commit) {
				this.diffPane.setContent("History", "", [this.theme.fg("dim", "No commit selected.")]);
				this.tui.requestRender();
				return;
			}
			const cacheKey = `commit:${commit.hash}`;
			const cached = this.diffCache.get(cacheKey);
			if (cached) {
				this.diffPane.setContent(`${commit.shortHash} ${commit.subject}`, commit.relativeDate, cached);
				this.tui.requestRender();
				return;
			}
			this.diffPane.setLoading(`${commit.shortHash} ${commit.subject}`);
			this.tui.requestRender();

			const raw = await getCommitDiff(this.runner, commit.hash);
			if (reqId !== this.diffRequestId) return;
			const formatted = formatUnifiedDiff(raw, this.theme);
			this.diffCache.set(cacheKey, formatted);
			this.diffPane.setContent(`${commit.shortHash} ${commit.subject}`, commit.relativeDate, formatted);
			this.tui.requestRender();
			return;
		}

		const file = this.getFocusedFile();
		if (!file) {
			const msg =
				this.snapshot.files.length === 0
					? "Working tree is clean."
					: "Select a file to inspect its diff.";
			this.diffPane.setContent("Diff", "", [this.theme.fg("dim", msg)]);
			this.tui.requestRender();
			return;
		}

		const cacheKey = `file:${file.path}:${this.diffPane.scope}`;
		const stats = file.binary
			? this.theme.fg("dim", "bin")
			: [
					file.additions > 0 ? this.theme.fg("success", `+${file.additions}`) : "",
					file.deletions > 0 ? this.theme.fg("error", `-${file.deletions}`) : "",
				]
					.filter(Boolean)
					.join(" ");

		const cached = this.diffCache.get(cacheKey);
		if (cached) {
			this.diffPane.setContent(file.path, stats, cached);
			this.tui.requestRender();
			return;
		}

		this.diffPane.setLoading(file.path);
		this.tui.requestRender();

		const raw = await getFileDiff(
			this.runner,
			this.snapshot.repoRoot,
			file,
			this.diffPane.scope,
			this.snapshot.unbornHead,
		);
		if (reqId !== this.diffRequestId) return;
		const formatted = formatUnifiedDiff(raw, this.theme);
		this.diffCache.set(cacheKey, formatted);
		this.diffPane.setContent(file.path, stats, formatted);
		this.tui.requestRender();
	}

	private async toggleStageAt(index: number): Promise<void> {
		if (this.activeTab !== "changes") return;
		const row = this.rows[index];
		if (!row) return;
		try {
			if (row.kind === "group") {
				const allStaged = row.files.every((f) => f.stageState === "staged");
				const paths = row.files.map((f) => f.path);
				if (allStaged) {
					await unstageFiles(this.runner, paths, this.snapshot.unbornHead);
				} else {
					await stageFiles(this.runner, paths);
				}
			} else {
				const targetPaths = row.file.origPath ? [row.file.path, row.file.origPath] : [row.file.path];
				if (row.file.stageState === "staged") {
					await unstageFiles(this.runner, targetPaths, this.snapshot.unbornHead);
				} else {
					await stageFiles(this.runner, [row.file.path]);
				}
			}
			this.setStatus(null);
			await this.refreshAll(row.kind === "file" ? row.file.path : undefined);
		} catch (err) {
			this.setStatus(err instanceof Error ? err.message : String(err), "error");
		}
	}

	private async toggleStageAll(force?: "stage" | "unstage"): Promise<void> {
		if (this.snapshot.files.length === 0) return;
		try {
			const allStaged = this.snapshot.files.every((f) => f.stageState === "staged");
			const shouldUnstage = force === "unstage" || (force === undefined && allStaged);
			if (shouldUnstage) {
				await unstageAll(this.runner, this.snapshot.unbornHead);
				this.setStatus("Unstaged all changes", "info");
			} else {
				await stageAll(this.runner);
				this.setStatus("Staged all changes", "info");
			}
			await this.refreshAll();
		} catch (err) {
			this.setStatus(err instanceof Error ? err.message : String(err), "error");
		}
	}

	private async executeDiscard(file: GitFileEntry): Promise<void> {
		this.pendingDiscard = null;
		try {
			await discardFile(this.runner, this.snapshot.repoRoot, file, this.snapshot.unbornHead);
			this.setStatus(`Discarded ${file.path}`, "info");
			await this.refreshAll();
		} catch (err) {
			this.setStatus(err instanceof Error ? err.message : String(err), "error");
		}
	}

	private async executeCommit(): Promise<void> {
		if (this.commitBusy) return;
		if (this.snapshot.hasConflicts) {
			this.setStatus("Resolve merge conflicts before committing", "error");
			return;
		}
		if (this.snapshot.files.length === 0) {
			this.setStatus("No changes to commit", "warning");
			return;
		}

		const message = this.editor.getExpandedText().trim();
		if (!message) {
			this.setStatus("Enter a commit message or press Ctrl+G to generate one", "warning");
			this.setFocusZone("commit");
			return;
		}

		const stagedCount = this.snapshot.files.filter(
			(f) => f.stageState === "staged" || f.stageState === "partial",
		).length;
		const trackedCount = this.snapshot.files.filter((f) => f.group === "tracked").length;

		if (stagedCount === 0 && trackedCount === 0) {
			this.setStatus("Only untracked files present — stage files with Space first", "warning");
			return;
		}

		this.commitBusy = true;
		this.setStatus("Committing...", "info");
		try {
			const commitAllTracked = stagedCount === 0;
			await commitChanges(this.runner, message, commitAllTracked);
			this.anyCommitted = true;
			this.editor.setText("");
			this.historyLoaded = false;
			this.setFocusZone("list");
			this.setStatus("Committed changes", "success");
			await this.refreshAll();
		} catch (err) {
			this.setStatus(err instanceof Error ? err.message : String(err), "error");
		} finally {
			this.commitBusy = false;
			this.tui.requestRender();
		}
	}

	private async executeSync(action: SyncAction): Promise<void> {
		if (this.syncBusy) return;
		this.syncBusy = action;
		this.setStatus(`Running git ${action}...`, "info");
		try {
			const res = await runSync(this.runner, action, Boolean(this.snapshot.upstream));
			this.historyLoaded = false;
			this.setStatus(res.message, "success");
			await this.refreshAll();
		} catch (err) {
			this.setStatus(err instanceof Error ? err.message : String(err), "error");
		} finally {
			this.syncBusy = null;
			this.tui.requestRender();
		}
	}

	private async triggerGenerateMessage(): Promise<void> {
		if (this.generating) {
			this.abortController?.abort();
			return;
		}

		if (!this.selectedModel) {
			this.setStatus("No authenticated LLM model available", "error");
			return;
		}

		const stagedCount = this.snapshot.files.filter(
			(f) => f.stageState === "staged" || f.stageState === "partial",
		).length;
		const trackedCount = this.snapshot.files.filter((f) => f.group === "tracked").length;
		if (stagedCount === 0 && trackedCount === 0) {
			this.setStatus("Stage untracked files first so the LLM has a diff to read", "warning");
			return;
		}

		const controller = new AbortController();
		this.abortController = controller;
		this.generating = true;
		this.setStatus(`Generating via ${this.selectedModel.id}...`, "info");

		try {
			const ctxData = await getCommitContextForLLM(this.runner, stagedCount, this.snapshot.unbornHead);
			if (!ctxData.diff.trim() && !ctxData.stat.trim()) {
				throw new Error(`No ${ctxData.scopeLabel} diff found`);
			}

			await streamCommitMessage({
				ctx: this.ctx,
				model: this.selectedModel,
				stat: ctxData.stat,
				diff: ctxData.diff,
				recentSubjects: ctxData.recentSubjects,
				signal: controller.signal,
				onUpdate: (text) => {
					this.editor.setText(text);
					this.tui.requestRender();
				},
			});

			this.setStatus(`Generated (${ctxData.scopeLabel})`, "success");
		} catch (err) {
			if (controller.signal.aborted) {
				this.setStatus("Generation stopped", "warning");
			} else {
				this.setStatus(err instanceof Error ? err.message : String(err), "error");
			}
		} finally {
			this.generating = false;
			this.abortController = null;
			this.tui.requestRender();
		}
	}

	private openModelPicker(): void {
		if (this.modelCandidates.length === 0) {
			this.setStatus("No authenticated models available", "warning");
			return;
		}
		this.modelPickerOpen = true;
		const curIdx = this.selectedModel
			? this.modelCandidates.findIndex(
					(m) => m.provider === this.selectedModel!.provider && m.id === this.selectedModel!.id,
				)
			: 0;
		this.modelPickerIndex = Math.max(0, curIdx);
		this.syncEditorFocus();
		this.tui.requestRender();
	}

	private pickModelAt(index: number): void {
		const m = this.modelCandidates[index];
		if (!m) return;
		this.selectedModel = m;
		this.modelPickerOpen = false;
		this.config.modelProvider = m.provider;
		this.config.modelId = m.id;
		savePanelConfig(this.config);
		this.syncEditorFocus();
		this.setStatus(`Commit model: ${m.provider}/${m.id}`, "info");
	}

	private closePanel(): void {
		this.dispose();
		this.done({ committed: this.anyCommitted });
	}

	private moveCursor(delta: number): void {
		const len = this.activeTab === "changes" ? this.rows.length : this.history.length;
		if (len === 0) return;
		const next = Math.max(0, Math.min(len - 1, this.cursorIndex + delta));
		if (next === this.cursorIndex) return;
		this.cursorIndex = next;
		this.tui.requestRender();
		void this.loadActiveDiff();
	}

	handleInput(data: string): void {
		// 1. Pending discard confirmation
		if (this.pendingDiscard) {
			if (data === "y" || data === "Y" || matchesKey(data, Key.enter)) {
				void this.executeDiscard(this.pendingDiscard);
			} else if (data === "n" || data === "N" || matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("c"))) {
				this.pendingDiscard = null;
				this.syncEditorFocus();
				this.tui.requestRender();
			}
			return;
		}

		// 2. Inline model picker
		if (this.modelPickerOpen) {
			if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("c"))) {
				this.modelPickerOpen = false;
				this.syncEditorFocus();
				this.tui.requestRender();
			} else if (matchesKey(data, Key.up) || data === "k") {
				this.modelPickerIndex =
					(this.modelPickerIndex - 1 + this.modelCandidates.length) % this.modelCandidates.length;
				this.tui.requestRender();
			} else if (matchesKey(data, Key.down) || data === "j") {
				this.modelPickerIndex = (this.modelPickerIndex + 1) % this.modelCandidates.length;
				this.tui.requestRender();
			} else if (matchesKey(data, Key.enter)) {
				this.pickModelAt(this.modelPickerIndex);
			}
			return;
		}

		// 3. Global panel shortcuts
		if (matchesKey(data, Key.ctrl("c"))) {
			if (this.generating) {
				this.abortController?.abort();
				return;
			}
			this.closePanel();
			return;
		}

		if (matchesKey(data, Key.escape)) {
			if (this.generating) {
				this.abortController?.abort();
				return;
			}
			if (this.compactShowDiff && !this.lastSplitMode) {
				this.compactShowDiff = false;
				this.setFocusZone("list");
				return;
			}
			if (this.focusZone !== "list") {
				this.setFocusZone("list");
				return;
			}
			this.closePanel();
			return;
		}

		if (matchesKey(data, Key.ctrl("g"))) {
			void this.triggerGenerateMessage();
			return;
		}

		if (matchesKey(data, Key.ctrl("enter")) || matchesKey(data, Key.alt("enter"))) {
			void this.executeCommit();
			return;
		}

		if (matchesKey(data, Key.tab) || matchesKey(data, Key.shift("tab"))) {
			const reverse = matchesKey(data, Key.shift("tab"));
			const order: FocusZone[] =
				this.activeTab === "changes" ? ["list", "commit", "diff"] : ["list", "diff"];
			const idx = order.indexOf(this.focusZone);
			const nextIdx = (idx + (reverse ? -1 : 1) + order.length) % order.length;
			const nextZone = order[nextIdx]!;
			if (!this.lastSplitMode) {
				this.compactShowDiff = nextZone === "diff";
			}
			this.setFocusZone(nextZone);
			return;
		}

		// 4. Commit editor zone
		if (this.focusZone === "commit") {
			this.editor.handleInput(data);
			this.tui.requestRender();
			return;
		}

		// 5. Diff zone
		if (this.focusZone === "diff") {
			if (matchesKey(data, Key.up) || data === "k") {
				this.diffPane.scrollBy(-1, this.lastDiffHeight, this.lastDiffWidth);
			} else if (matchesKey(data, Key.down) || data === "j") {
				this.diffPane.scrollBy(1, this.lastDiffHeight, this.lastDiffWidth);
			} else if (matchesKey(data, Key.pageUp) || matchesKey(data, Key.ctrl("u"))) {
				this.diffPane.scrollBy(-Math.max(4, Math.floor(this.lastDiffHeight / 2)), this.lastDiffHeight, this.lastDiffWidth);
			} else if (matchesKey(data, Key.pageDown) || matchesKey(data, Key.ctrl("d"))) {
				this.diffPane.scrollBy(Math.max(4, Math.floor(this.lastDiffHeight / 2)), this.lastDiffHeight, this.lastDiffWidth);
			} else if (matchesKey(data, Key.left) || data === "h") {
				this.diffPane.scrollHorizontal(-6);
			} else if (matchesKey(data, Key.right) || data === "l") {
				this.diffPane.scrollHorizontal(6);
			} else if (data === "g") {
				this.diffPane.scrollToTop();
			} else if (data === "G") {
				this.diffPane.scrollToBottom(this.lastDiffHeight, this.lastDiffWidth);
			} else if (data === "w") {
				this.config.diffWrap = this.diffPane.toggleWrap();
				savePanelConfig(this.config);
			} else if (data === "v" && this.activeTab === "changes") {
				this.config.diffScope = this.diffPane.cycleScope();
				savePanelConfig(this.config);
				void this.loadActiveDiff();
			} else if (data === "q") {
				this.closePanel();
				return;
			}
			this.tui.requestRender();
			return;
		}

		// 6. List zone (Changes or History)
		if (matchesKey(data, Key.up) || data === "k") {
			this.moveCursor(-1);
		} else if (matchesKey(data, Key.down) || data === "j") {
			this.moveCursor(1);
		} else if (matchesKey(data, Key.pageUp)) {
			this.moveCursor(-Math.max(3, Math.floor(this.lastListHeight / 2)));
		} else if (matchesKey(data, Key.pageDown)) {
			this.moveCursor(Math.max(3, Math.floor(this.lastListHeight / 2)));
		} else if (data === "1" || data === "[") {
			void this.switchTab("changes");
		} else if (data === "2" || data === "]") {
			void this.switchTab("history");
		} else if (data === "r") {
			void this.refreshAll();
		} else if (data === "q") {
			this.closePanel();
		} else if (data === "w") {
			this.config.diffWrap = this.diffPane.toggleWrap();
			savePanelConfig(this.config);
			this.tui.requestRender();
		} else if (data === "v" && this.activeTab === "changes") {
			this.config.diffScope = this.diffPane.cycleScope();
			savePanelConfig(this.config);
			void this.loadActiveDiff();
		} else if (matchesKey(data, Key.space) && this.activeTab === "changes") {
			void this.toggleStageAt(this.cursorIndex);
		} else if (matchesKey(data, Key.enter)) {
			if (this.activeTab === "changes") {
				const row = this.rows[this.cursorIndex];
				if (row?.kind === "group") {
					if (this.collapsedGroups.has(row.group)) this.collapsedGroups.delete(row.group);
					else this.collapsedGroups.add(row.group);
					this.rebuildRows();
					this.tui.requestRender();
				} else if (row?.kind === "file") {
					if (!this.lastSplitMode) this.compactShowDiff = true;
					this.setFocusZone("diff");
				}
			} else if (this.history[this.cursorIndex]) {
				if (!this.lastSplitMode) this.compactShowDiff = true;
				this.setFocusZone("diff");
			}
		} else if (data === "a" && this.activeTab === "changes") {
			void this.toggleStageAll("stage");
		} else if (data === "u" && this.activeTab === "changes") {
			void this.toggleStageAll("unstage");
		} else if (data === "x" && this.activeTab === "changes") {
			const file = this.getFocusedFile();
			if (file) {
				this.pendingDiscard = file;
				this.syncEditorFocus();
				this.tui.requestRender();
			}
		} else if (data === "c" && this.activeTab === "changes") {
			this.setFocusZone("commit");
		} else if (data === "g" && this.activeTab === "changes") {
			void this.triggerGenerateMessage();
		} else if (data === "m" && this.activeTab === "changes") {
			this.openModelPicker();
		} else if (data === "f" && this.activeTab === "changes") {
			void this.executeSync("fetch");
		} else if (data === "p" && this.activeTab === "changes") {
			void this.executeSync("pull");
		} else if (data === "P" && this.activeTab === "changes") {
			void this.executeSync("push");
		}
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (event.type === "wheel" && typeof event.wheelDelta === "number") {
			const inDiff =
				event.x >= this.diffBounds.x1 &&
				event.x <= this.diffBounds.x2 &&
				event.y >= this.diffBounds.y1 &&
				event.y <= this.diffBounds.y2;
			if (inDiff) {
				this.diffPane.scrollBy(event.wheelDelta, this.lastDiffHeight, this.lastDiffWidth);
				return { handled: true, render: true };
			}
			const inLeft =
				event.x >= this.leftBounds.x1 &&
				event.x <= this.leftBounds.x2 &&
				event.y >= this.leftBounds.y1 &&
				event.y <= this.leftBounds.y2;
			if (inLeft) {
				this.moveCursor(event.wheelDelta > 0 ? 1 : -1);
				return { handled: true, render: true };
			}
			return { handled: true, render: false };
		}

		if (event.type === "press") {
			return { handled: true, focus: true, render: false };
		}
		if (event.type !== "click") {
			return undefined;
		}

		const hit = hitTest(this.hitRegions, event.x, event.y);
		if (!hit) {
			if (
				event.x >= this.diffBounds.x1 &&
				event.x <= this.diffBounds.x2 &&
				event.y >= this.diffBounds.y1 &&
				event.y <= this.diffBounds.y2
			) {
				this.setFocusZone("diff");
				return { handled: true, focus: true, render: true };
			}
			return { handled: true, render: false };
		}

		switch (hit.id) {
			case "tab:changes":
				void this.switchTab("changes");
				break;
			case "tab:history":
				void this.switchTab("history");
				break;
			case "btn:stage-all":
				void this.toggleStageAll();
				break;
			case "list:select": {
				const idx = hit.payload as number;
				this.cursorIndex = idx;
				this.setFocusZone("list");
				void this.loadActiveDiff();
				break;
			}
			case "list:toggle-stage": {
				const idx = hit.payload as number;
				this.cursorIndex = idx;
				this.setFocusZone("list");
				void this.toggleStageAt(idx);
				break;
			}
			case "history:select": {
				const idx = hit.payload as number;
				this.cursorIndex = idx;
				this.setFocusZone("list");
				void this.loadActiveDiff();
				break;
			}
			case "btn:fetch":
				void this.executeSync("fetch");
				break;
			case "btn:pull":
				void this.executeSync("pull");
				break;
			case "btn:push":
				void this.executeSync("push");
				break;
			case "focus:commit":
				this.setFocusZone("commit");
				break;
			case "btn:generate":
				void this.triggerGenerateMessage();
				break;
			case "btn:model":
				this.openModelPicker();
				break;
			case "btn:commit":
				void this.executeCommit();
				break;
			case "model:pick":
				this.pickModelAt(hit.payload as number);
				break;
		}

		return { handled: true, focus: true, render: true };
	}

	render(width: number): string[] {
		const th = this.theme;
		const termRows = this.tui.terminal?.rows ?? 34;
		const panelHeight = Math.max(18, Math.min(Math.floor(termRows * 0.86), 44));
		const innerHeight = panelHeight - 2; // top & bottom border
		const innerWidth = Math.max(20, width - 2);
		const split = innerWidth >= 86;
		this.lastSplitMode = split;
		this.hitRegions = [];

		const borderCol = (s: string) => th.fg("border", s);
		const lines: string[] = [];

		if (split) {
			const leftWidth = Math.max(38, Math.min(54, Math.floor(innerWidth * 0.42)));
			const rightWidth = innerWidth - leftWidth - 1; // 1 col vertical divider

			this.leftBounds = { x1: 1, y1: 1, x2: leftWidth, y2: innerHeight };
			this.diffBounds = { x1: leftWidth + 2, y1: 1, x2: leftWidth + 1 + rightWidth, y2: innerHeight };
			this.lastDiffWidth = rightWidth;
			this.lastDiffHeight = Math.max(1, innerHeight - 2);

			// Top border
			lines.push(
				borderCol("┌" + "─".repeat(leftWidth) + "┬" + "─".repeat(rightWidth) + "┐"),
			);

			const leftResult = renderLeftPane(
				{
					snapshot: this.snapshot,
					history: this.history,
					rows: this.rows,
					activeTab: this.activeTab,
					focusZone: this.focusZone,
					cursorIndex: this.cursorIndex,
					listScroll: this.listScroll,
					editor: this.editor,
					editorFocused: this.editor.focused,
					generating: this.generating,
					commitBusy: this.commitBusy,
					syncBusy: this.syncBusy,
					selectedModel: this.selectedModel,
					modelPickerOpen: this.modelPickerOpen,
					modelCandidates: this.modelCandidates,
					modelPickerIndex: this.modelPickerIndex,
					pendingDiscard: this.pendingDiscard,
					statusMessage: this.statusMessage,
				},
				leftWidth,
				innerHeight,
				1,
				1,
				th,
				this.hitRegions,
			);
			this.lastListHeight = leftResult.listHeight;
			this.listScroll = leftResult.newListScroll;

			const diffLines: string[] = [
				this.diffPane.renderHeader(rightWidth, this.focusZone === "diff", th, this.activeTab === "changes"),
				th.fg("dim", "─".repeat(rightWidth)),
				...this.diffPane.renderBody(rightWidth, this.lastDiffHeight, th),
			];

			for (let r = 0; r < innerHeight; r++) {
				const l = leftResult.lines[r] ?? " ".repeat(leftWidth);
				const d = diffLines[r] ?? " ".repeat(rightWidth);
				lines.push(borderCol("│") + l + borderCol("│") + d + borderCol("│"));
			}

			// Bottom border with keybinding hint
			const leftHint = th.fg("dim", " Space stage · a/u all · x discard · g gen ");
			const rightHint = th.fg("dim", " Tab focus · v scope · w wrap · Esc close ");
			const bLeft = fitLine(leftHint, leftWidth);
			const bRight = fitLine(rightHint, rightWidth);
			lines.push(borderCol("└") + bLeft + borderCol("┴") + bRight + borderCol("┘"));
		} else {
			// Compact single-column mode
			this.leftBounds = { x1: 1, y1: 1, x2: innerWidth, y2: innerHeight };
			this.diffBounds = this.compactShowDiff
				? { x1: 1, y1: 1, x2: innerWidth, y2: innerHeight }
				: { x1: -1, y1: -1, x2: -1, y2: -1 };
			this.lastDiffWidth = innerWidth;
			this.lastDiffHeight = Math.max(1, innerHeight - 2);

			lines.push(borderCol("┌" + "─".repeat(innerWidth) + "┐"));

			if (this.compactShowDiff) {
				const body = [
					this.diffPane.renderHeader(innerWidth, true, th, this.activeTab === "changes"),
					th.fg("dim", "─".repeat(innerWidth)),
					...this.diffPane.renderBody(innerWidth, this.lastDiffHeight, th),
				];
				for (let r = 0; r < innerHeight; r++) {
					lines.push(borderCol("│") + (body[r] ?? " ".repeat(innerWidth)) + borderCol("│"));
				}
				const hint = fitLine(th.fg("dim", " j/k scroll · v scope · w wrap · Esc back "), innerWidth);
				lines.push(borderCol("└") + hint + borderCol("┘"));
			} else {
				const leftResult = renderLeftPane(
					{
						snapshot: this.snapshot,
						history: this.history,
						rows: this.rows,
						activeTab: this.activeTab,
						focusZone: this.focusZone,
						cursorIndex: this.cursorIndex,
						listScroll: this.listScroll,
						editor: this.editor,
						editorFocused: this.editor.focused,
						generating: this.generating,
						commitBusy: this.commitBusy,
						syncBusy: this.syncBusy,
						selectedModel: this.selectedModel,
						modelPickerOpen: this.modelPickerOpen,
						modelCandidates: this.modelCandidates,
						modelPickerIndex: this.modelPickerIndex,
						pendingDiscard: this.pendingDiscard,
						statusMessage: this.statusMessage,
					},
					innerWidth,
					innerHeight,
					1,
					1,
					th,
					this.hitRegions,
				);
				this.lastListHeight = leftResult.listHeight;
				this.listScroll = leftResult.newListScroll;
				for (let r = 0; r < innerHeight; r++) {
					lines.push(borderCol("│") + (leftResult.lines[r] ?? " ".repeat(innerWidth)) + borderCol("│"));
				}
				const hint = joinRow(
					th.fg("dim", " Space stage · Enter diff · g gen"),
					th.fg("dim", "Tab focus · Esc close "),
					innerWidth,
				);
				lines.push(borderCol("└") + hint + borderCol("┘"));
			}
		}

		return lines;
	}
}
