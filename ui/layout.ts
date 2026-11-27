import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

export interface HitRegion {
	x1: number;
	y1: number;
	x2: number;
	y2: number;
	id: string;
	payload?: unknown;
}

export function padRight(text: string, width: number): string {
	const w = visibleWidth(text);
	if (w >= width) return text;
	return text + " ".repeat(width - w);
}

export function fitLine(text: string, width: number): string {
	if (width <= 0) return "";
	const truncated = visibleWidth(text) > width ? truncateToWidth(text, width, "…") : text;
	return padRight(truncated, width);
}

export function fitLineRaw(text: string, width: number): string {
	if (width <= 0) return "";
	const truncated = visibleWidth(text) > width ? truncateToWidth(text, width, "") : text;
	return padRight(truncated, width);
}

export function joinRow(left: string, right: string, width: number): string {
	if (width <= 0) return "";
	const rightW = visibleWidth(right);
	if (rightW >= width) {
		return fitLine(right, width);
	}
	const maxLeft = Math.max(0, width - rightW - 1);
	const leftFit = visibleWidth(left) > maxLeft ? truncateToWidth(left, maxLeft, "…") : left;
	const leftW = visibleWidth(leftFit);
	const gap = Math.max(1, width - leftW - rightW);
	return fitLine(leftFit + " ".repeat(gap) + right, width);
}

export function hitTest(regions: readonly HitRegion[], x: number, y: number): HitRegion | undefined {
	// Reverse order so later (topmost) regions win
	for (let i = regions.length - 1; i >= 0; i--) {
		const r = regions[i]!;
		if (x >= r.x1 && x <= r.x2 && y >= r.y1 && y <= r.y2) {
			return r;
		}
	}
	return undefined;
}
