import { renderDiff, type Theme } from "@earendil-works/pi-coding-agent";

function flushHunk(hunkLines: string[], out: string[]): void {
	if (hunkLines.length === 0) return;
	const rendered = renderDiff(hunkLines.join("\n"));
	if (rendered) {
		out.push(...rendered.split("\n"));
	}
	hunkLines.length = 0;
}

/**
 * Format raw `git diff` or `git show` unified patch text into ANSI-colored lines,
 * routing hunk bodies through Pi's `renderDiff()` for word-level intra-line highlighting.
 */
export function formatUnifiedDiff(rawDiff: string, theme: Theme): string[] {
	if (!rawDiff || !rawDiff.trim()) {
		return [theme.fg("dim", "No diff content for current view.")];
	}

	const inputLines = rawDiff.replace(/\r\n/g, "\n").split("\n");
	const out: string[] = [];
	const hunkBuf: string[] = [];

	let inHunk = false;
	let oldLine = 0;
	let newLine = 0;
	let lineNumWidth = 4;

	for (const line of inputLines) {
		if (line.startsWith("diff --git ")) {
			flushHunk(hunkBuf, out);
			inHunk = false;
			if (out.length > 0) out.push("");
			out.push(theme.fg("accent", theme.bold(line)));
			continue;
		}

		if (
			line.startsWith("index ") ||
			line.startsWith("old mode ") ||
			line.startsWith("new mode ") ||
			line.startsWith("new file mode ") ||
			line.startsWith("deleted file mode ") ||
			line.startsWith("similarity index ") ||
			line.startsWith("rename from ") ||
			line.startsWith("rename to ") ||
			line.startsWith("--- ") ||
			line.startsWith("+++ ")
		) {
			flushHunk(hunkBuf, out);
			inHunk = false;
			out.push(theme.fg("dim", line));
			continue;
		}

		if (line.startsWith("Binary files ") || line.startsWith("Binary file ")) {
			flushHunk(hunkBuf, out);
			inHunk = false;
			out.push(theme.fg("warning", line));
			continue;
		}

		const hunkMatch = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/);
		if (hunkMatch) {
			flushHunk(hunkBuf, out);
			inHunk = true;
			oldLine = Number.parseInt(hunkMatch[1]!, 10) || 1;
			const oldLen = Number.parseInt(hunkMatch[2] ?? "1", 10) || 1;
			newLine = Number.parseInt(hunkMatch[3]!, 10) || 1;
			const newLen = Number.parseInt(hunkMatch[4] ?? "1", 10) || 1;
			const maxLine = Math.max(oldLine + oldLen, newLine + newLen);
			lineNumWidth = Math.max(3, String(maxLine).length);

			const rangePart = line.slice(0, line.indexOf("@@", 2) + 2);
			const contextPart = hunkMatch[5] ?? "";
			out.push(theme.fg("accent", rangePart) + (contextPart ? theme.fg("muted", contextPart) : ""));
			continue;
		}

		if (inHunk) {
			if (line.startsWith("-")) {
				const num = String(oldLine).padStart(lineNumWidth, " ");
				hunkBuf.push(`-${num} ${line.slice(1)}`);
				oldLine++;
				continue;
			}
			if (line.startsWith("+")) {
				const num = String(newLine).padStart(lineNumWidth, " ");
				hunkBuf.push(`+${num} ${line.slice(1)}`);
				newLine++;
				continue;
			}
			if (line.startsWith(" ")) {
				const num = String(newLine).padStart(lineNumWidth, " ");
				hunkBuf.push(` ${num} ${line.slice(1)}`);
				oldLine++;
				newLine++;
				continue;
			}
			if (line.startsWith("\\ No newline at end of file")) {
				flushHunk(hunkBuf, out);
				out.push(theme.fg("dim", line));
				continue;
			}
		}

		// Commit header / stat lines in `git show`
		flushHunk(hunkBuf, out);
		inHunk = false;
		if (line.startsWith("commit ")) {
			out.push(theme.fg("warning", theme.bold(line)));
		} else if (line.startsWith("Author:") || line.startsWith("Date:") || line.startsWith("Merge:")) {
			out.push(theme.fg("muted", line));
		} else {
			out.push(theme.fg("text", line));
		}
	}

	flushHunk(hunkBuf, out);
	return out;
}
