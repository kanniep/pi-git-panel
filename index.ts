import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createPiGitRunner, getRepoRoot, getSnapshot } from "./git.js";
import { GitPanelComponent } from "./ui/panel.js";

let panelOpen = false;

async function updateFooterBadge(pi: ExtensionAPI, ctx: ExtensionContext): Promise<void> {
	if (!ctx.hasUI) return;
	try {
		const root = await getRepoRoot(createPiGitRunner(pi, ctx.cwd));
		if (!root) {
			ctx.ui.setStatus("git-panel", undefined);
			return;
		}
		const runner = createPiGitRunner(pi, root);
		const snap = await getSnapshot(runner, root);
		const count = snap.files.length;
		if (count === 0) {
			ctx.ui.setStatus("git-panel", undefined);
			return;
		}
		const staged = snap.files.filter(
			(f) => f.stageState === "staged" || f.stageState === "partial",
		).length;
		const badge = staged > 0 ? `⎇ ${snap.branch} *${count} (${staged}✓)` : `⎇ ${snap.branch} *${count}`;
		ctx.ui.setStatus("git-panel", ctx.ui.theme.fg("muted", badge));
	} catch {
		// Ignore non-git or transient errors
	}
}

async function openGitPanel(pi: ExtensionAPI, ctx: ExtensionContext): Promise<void> {
	if (panelOpen) return;
	if (ctx.mode !== "tui") {
		ctx.ui.notify("/git panel requires interactive TUI mode", "warning");
		return;
	}

	const repoRoot = await getRepoRoot(createPiGitRunner(pi, ctx.cwd));
	if (!repoRoot) {
		ctx.ui.notify("Not inside a git repository", "warning");
		return;
	}
	const runner = createPiGitRunner(pi, repoRoot);

	let snapshot;
	try {
		snapshot = await getSnapshot(runner, repoRoot);
	} catch (err) {
		ctx.ui.notify(`Git panel error: ${err instanceof Error ? err.message : String(err)}`, "error");
		return;
	}

	panelOpen = true;
	let panelRef: GitPanelComponent | null = null;
	try {
		await ctx.ui.custom<{ committed: boolean }>(
			(tui, theme, _kb, done) => {
				panelRef = new GitPanelComponent({
					tui,
					theme,
					ctx,
					runner,
					initialSnapshot: snapshot,
					done,
				});
				return panelRef;
			},
			{
				overlay: true,
				blocked: { kind: "question", message: "Git Panel" },
				overlayOptions: {
					anchor: "center",
					width: "92%",
					minWidth: 60,
					maxHeight: "90%",
				},
			},
		);
	} finally {
		panelRef?.dispose();
		panelOpen = false;
		await updateFooterBadge(pi, ctx);
	}
}

export default function (pi: ExtensionAPI) {
	pi.registerCommand("git", {
		description: "Open interactive Zed-style Git panel (stage, diff, LLM commit, sync, history)",
		handler: async (_args, ctx) => {
			await openGitPanel(pi, ctx);
		},
	});

	pi.registerShortcut("alt+g", {
		description: "Open interactive Git panel",
		handler: async (ctx) => {
			await openGitPanel(pi, ctx);
		},
	});

	pi.on("session_start", async (_event, ctx) => {
		await updateFooterBadge(pi, ctx);
	});

	pi.on("agent_end", async (_event, ctx) => {
		await updateFooterBadge(pi, ctx);
	});
}
