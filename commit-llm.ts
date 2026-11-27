import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { PanelConfig } from "./types.js";

const CONFIG_PATH = join(homedir(), ".pi", "agent", "git-panel.json");

export function loadPanelConfig(): PanelConfig {
	try {
		const raw = readFileSync(CONFIG_PATH, "utf-8");
		const parsed = JSON.parse(raw) as PanelConfig;
		return typeof parsed === "object" && parsed !== null ? parsed : {};
	} catch {
		return {};
	}
}

export function savePanelConfig(config: PanelConfig): void {
	try {
		mkdirSync(dirname(CONFIG_PATH), { recursive: true });
		writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2) + "\n", "utf-8");
	} catch {
		// Best-effort persistence
	}
}

export function getCandidateModels(ctx: ExtensionContext): Model<Api>[] {
	const seen = new Set<string>();
	const models: Model<Api>[] = [];

	const addIfValid = (m: Model<Api> | undefined) => {
		if (!m) return;
		const key = `${m.provider}/${m.id}`;
		if (seen.has(key)) return;
		if (!ctx.modelRegistry.hasConfiguredAuth(m)) return;
		seen.add(key);
		models.push(m);
	};

	if (ctx.scopedModels && ctx.scopedModels.length > 0) {
		for (const entry of ctx.scopedModels) {
			addIfValid(entry.model);
		}
	}

	if (models.length === 0) {
		for (const m of ctx.modelRegistry.getAvailable()) {
			addIfValid(m);
		}
	}

	// Ensure active session model is always included if authed
	addIfValid(ctx.model);
	return models;
}

export function resolveInitialCommitModel(
	ctx: ExtensionContext,
	candidates: Model<Api>[],
	config: PanelConfig,
): Model<Api> | undefined {
	if (config.modelProvider && config.modelId) {
		const saved = candidates.find(
			(m) => m.provider === config.modelProvider && m.id === config.modelId,
		);
		if (saved) return saved;
	}
	if (ctx.model) {
		const active = candidates.find(
			(m) => m.provider === ctx.model!.provider && m.id === ctx.model!.id,
		);
		if (active) return active;
	}
	return candidates[0];
}

export function budgetDiffForPrompt(rawDiff: string, maxTotalChars = 16000, maxPerFileChars = 3200): string {
	if (!rawDiff.trim()) return "";
	const sections = rawDiff.split(/(?=^diff --git )/m);
	const out: string[] = [];
	let remaining = maxTotalChars;

	for (const section of sections) {
		if (!section.trim()) continue;
		if (remaining <= 0) {
			out.push("\n... (remaining file diffs omitted due to size budget)");
			break;
		}
		const limit = Math.min(maxPerFileChars, remaining);
		if (section.length > limit) {
			out.push(section.slice(0, limit) + "\n... (file diff truncated)\n");
			remaining -= limit;
		} else {
			out.push(section);
			remaining -= section.length;
		}
	}

	return out.join("");
}

export function cleanCommitMessage(raw: string): string {
	let text = raw.trim();
	// Strip markdown code fences if the model wrapped its output
	const fenceMatch = text.match(/^\`\`\`(?:[a-zA-Z0-9_-]*)?\n([\s\S]*?)\n\`\`\`$/);
	if (fenceMatch) {
		text = fenceMatch[1]!.trim();
	} else {
		text = text.replace(/^\`\`\`(?:[a-zA-Z0-9_-]*)?\n?/, "").replace(/\n?\`\`\`$/, "").trim();
	}
	// Strip common echoed prefix
	text = text.replace(/^(?:Commit message|Message):\s*/i, "").trim();
	return text;
}

export interface StreamCommitOptions {
	ctx: ExtensionContext;
	model: Model<Api>;
	stat: string;
	diff: string;
	recentSubjects: string[];
	signal: AbortSignal;
	onUpdate: (text: string) => void;
}

export async function streamCommitMessage(opts: StreamCommitOptions): Promise<string> {
	const { ctx, model, stat, diff, recentSubjects, signal, onUpdate } = opts;

	const styleSection =
		recentSubjects.length > 0
			? [
					"Match the style and convention of this repository's recent commits:",
					...recentSubjects.map((s) => `  - ${s}`),
				].join("\n")
			: "Write a clear, concise imperative subject line (<= 72 chars, no trailing period). Add a brief bulleted body only when multiple distinct changes need explanation.";

	const systemPrompt = [
		"You generate concise, accurate git commit messages from diffs.",
		styleSection,
		"",
		"Rules:",
		"- Output ONLY the raw commit message text.",
		"- No markdown code fences, no quotes, no preamble or explanation.",
		"- Keep the first line <= 72 characters.",
		"- Focus on what changed and why based strictly on the diff.",
	].join("\n");

	const budgetedDiff = budgetDiffForPrompt(diff);
	const userText = [
		stat ? `Diff stat:\n${stat}` : "",
		budgetedDiff ? `Diff:\n${budgetedDiff}` : "",
	]
		.filter(Boolean)
		.join("\n\n");

	if (!userText.trim()) {
		throw new Error("No diff available to generate a commit message");
	}

	const stream = ctx.modelRegistry.streamSimple(
		model,
		{
			systemPrompt,
			messages: [
				{
					role: "user",
					content: [{ type: "text", text: userText }],
					timestamp: Date.now(),
				},
			],
		},
		{
			reasoning: "minimal",
			signal,
		},
	);

	let accumulated = "";
	for await (const event of stream) {
		if (signal.aborted) {
			throw new Error("Generation cancelled");
		}
		if (event.type === "text_delta") {
			accumulated += event.delta;
			onUpdate(cleanCommitMessage(accumulated));
		} else if (event.type === "error") {
			const msg = event.error?.errorMessage || "LLM stream failed";
			throw new Error(msg);
		}
	}

	const finalMsg = cleanCommitMessage(accumulated);
	if (!finalMsg) {
		throw new Error("Model returned an empty commit message");
	}
	onUpdate(finalMsg);
	return finalMsg;
}
