import type { Theme } from "@earendil-works/pi-coding-agent";
import { sliceByColumn, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { DiffScope } from "../types.js";
import { fitLine, joinRow, padRight } from "./layout.js";

export class DiffPane {
	private lines: string[] = [];
	private wrappedCache?: { width: number; version: number; lines: string[] };
	private version = 0;

	title = "";
	subtitle = "";
	loading = false;
	scrollY = 0;
	scrollX = 0;
	wrap = false;
	scope: DiffScope = "all";

	setContent(title: string, subtitle: string, lines: string[]): void {
		this.title = title;
		this.subtitle = subtitle;
		this.lines = lines;
		this.loading = false;
		this.scrollY = 0;
		this.scrollX = 0;
		this.version++;
		this.wrappedCache = undefined;
	}

	setLoading(title: string): void {
		this.title = title;
		this.subtitle = "";
		this.loading = true;
		this.version++;
	}

	toggleWrap(): boolean {
		this.wrap = !this.wrap;
		this.scrollX = 0;
		this.wrappedCache = undefined;
		return this.wrap;
	}

	cycleScope(): DiffScope {
		this.scope = this.scope === "all" ? "unstaged" : this.scope === "unstaged" ? "staged" : "all";
		return this.scope;
	}

	getScopeLabel(): string {
		if (this.scope === "all") return "Uncommitted";
		if (this.scope === "unstaged") return "Unstaged";
		return "Staged";
	}

	scrollBy(delta: number, viewportHeight: number, width: number): void {
		const total = this.getDisplayLineCount(width);
		const maxScroll = Math.max(0, total - Math.max(1, viewportHeight));
		this.scrollY = Math.max(0, Math.min(maxScroll, this.scrollY + delta));
	}

	scrollHorizontal(delta: number): void {
		if (this.wrap) return;
		this.scrollX = Math.max(0, this.scrollX + delta);
	}

	scrollToTop(): void {
		this.scrollY = 0;
	}

	scrollToBottom(viewportHeight: number, width: number): void {
		const total = this.getDisplayLineCount(width);
		this.scrollY = Math.max(0, total - Math.max(1, viewportHeight));
	}

	private getDisplayLines(contentWidth: number): string[] {
		if (!this.wrap) return this.lines;
		if (
			this.wrappedCache &&
			this.wrappedCache.width === contentWidth &&
			this.wrappedCache.version === this.version
		) {
			return this.wrappedCache.lines;
		}
		const wrapped: string[] = [];
		const w = Math.max(10, contentWidth);
		for (const line of this.lines) {
			const parts = wrapTextWithAnsi(line, w);
			if (parts.length === 0) wrapped.push("");
			else wrapped.push(...parts);
		}
		this.wrappedCache = { width: contentWidth, version: this.version, lines: wrapped };
		return wrapped;
	}

	private getDisplayLineCount(paneWidth: number): number {
		const contentWidth = Math.max(1, paneWidth - 2);
		return this.getDisplayLines(contentWidth).length;
	}

	renderHeader(width: number, focused: boolean, theme: Theme, showScope: boolean): string {
		const titleColor = focused ? "accent" : "text";
		const leftParts = [
			focused ? theme.fg("accent", "▸ ") : "  ",
			theme.fg(titleColor, theme.bold(this.title || "Diff")),
		];
		if (showScope) {
			leftParts.push(" ", theme.fg("dim", `[${this.getScopeLabel()}]`));
		}
		const rightParts: string[] = [];
		if (this.subtitle) rightParts.push(this.subtitle);
		if (this.wrap) rightParts.push(theme.fg("dim", "wrap"));
		return joinRow(leftParts.join(""), rightParts.join(" "), width);
	}

	renderBody(width: number, height: number, theme: Theme): string[] {
		if (height <= 0 || width <= 0) return [];
		if (this.loading) {
			const out = [fitLine(theme.fg("dim", "  Loading diff..."), width)];
			while (out.length < height) out.push(" ".repeat(width));
			return out;
		}

		const contentWidth = Math.max(1, width - 2);
		const displayLines = this.getDisplayLines(contentWidth);
		const total = displayLines.length;
		const maxScroll = Math.max(0, total - height);
		if (this.scrollY > maxScroll) this.scrollY = maxScroll;

		const hasScrollbar = total > height;
		const thumbSize = hasScrollbar ? Math.max(1, Math.round((height / total) * height)) : 0;
		const thumbStart =
			hasScrollbar && maxScroll > 0
				? Math.round((this.scrollY / maxScroll) * (height - thumbSize))
				: 0;

		const out: string[] = [];
		for (let row = 0; row < height; row++) {
			const idx = this.scrollY + row;
			let lineText = "";
			if (idx < total) {
				const raw = displayLines[idx]!;
				if (this.wrap) {
					lineText = padRight(raw, contentWidth);
				} else {
					const sliced = this.scrollX > 0 ? sliceByColumn(raw, this.scrollX, contentWidth) : sliceByColumn(raw, 0, contentWidth);
					lineText = padRight(sliced, contentWidth);
				}
			} else {
				lineText = " ".repeat(contentWidth);
			}

			let bar = " ";
			if (hasScrollbar) {
				const inThumb = row >= thumbStart && row < thumbStart + thumbSize;
				bar = inThumb ? theme.fg("accent", "┃") : theme.fg("dim", "│");
			}
			const full = " " + lineText + bar;
			out.push(visibleWidth(full) > width ? fitLine(full, width) : padRight(full, width));
		}

		return out;
	}
}
