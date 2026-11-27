export type StageState = "staged" | "partial" | "unstaged";

export type FileGroupKind = "conflicted" | "tracked" | "untracked";

export type FileStatusCode = "M" | "A" | "D" | "R" | "C" | "?" | "U";

export interface GitFileEntry {
	path: string;
	origPath?: string;
	group: FileGroupKind;
	indexStatus: string;
	worktreeStatus: string;
	displayCode: FileStatusCode;
	stageState: StageState;
	additions: number;
	deletions: number;
	binary: boolean;
}

export interface CommitLogEntry {
	hash: string;
	shortHash: string;
	subject: string;
	author: string;
	relativeDate: string;
}

export interface GitSnapshot {
	repoRoot: string;
	branch: string;
	upstream?: string;
	ahead: number;
	behind: number;
	detached: boolean;
	unbornHead: boolean;
	hasConflicts: boolean;
	files: GitFileEntry[];
	totalAdditions: number;
	totalDeletions: number;
	lastCommit?: CommitLogEntry;
}

export type DiffScope = "all" | "unstaged" | "staged";

export type PanelTab = "changes" | "history";

export type FocusZone = "list" | "commit" | "diff";

export type SyncAction = "fetch" | "pull" | "push";

export interface PanelConfig {
	modelProvider?: string;
	modelId?: string;
	diffWrap?: boolean;
	diffScope?: DiffScope;
}
