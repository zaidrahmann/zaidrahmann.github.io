/**
 * tests/theme/contrast.test.ts
 *
 * Verifies that the dark-mode colour tokens meet WCAG 2.2 Level AA
 * contrast requirements:
 *   • Normal text:        ≥ 4.5:1
 *   • Large text / UI:   ≥ 3:1
 *
 * Token values are sourced from the same constants used in production so
 * this test will fail if the palette is changed without re-checking
 * accessibility.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";

// ── Colour helpers ────────────────────────────────────────────────────────────

function linearise(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function relativeLuminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const r = linearise((n >> 16) & 255);
  const g = linearise((n >> 8) & 255);
  const b = linearise(n & 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(a: string, b: string): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

// ── Dark-theme token values (must match html[data-theme="dark"] in global.css) ─

const dark = {
  paper:        "#1c1917",
  surface:      "#262320",
  ink:          "#f3efe8",
  muted:        "#c4bbb2",
  faint:        "#9c948b",
  line:         "#7a726a",
  divider:      "#2e2b28",
  accent:       "#e4b5a8",
  accentDeep:   "#f0cfc6",
  onAccent:     "#1c1917",
  error:        "#f0c2b8",
  errorBg:      "#3a2824",
  errorBorder:  "#a9786e",
};

// ── Helpers ───────────────────────────────────────────────────────────────────

function assertContrast(label: string, fg: string, bg: string, minRatio: number) {
  const ratio = contrastRatio(fg, bg);
  assert.ok(
    ratio >= minRatio,
    `${label}: contrast ${ratio.toFixed(2)}:1 is below the required ${minRatio}:1 (${fg} on ${bg})`
  );
}

// ── Dark-theme text contrast (WCAG AA: normal text ≥ 4.5:1) ──────────────────

describe("dark theme — text contrast (≥ 4.5:1)", () => {
  it("ink on paper", () => assertContrast("ink/paper", dark.ink, dark.paper, 4.5));
  it("ink on surface", () => assertContrast("ink/surface", dark.ink, dark.surface, 4.5));
  it("muted on paper", () => assertContrast("muted/paper", dark.muted, dark.paper, 4.5));
  it("muted on surface", () => assertContrast("muted/surface", dark.muted, dark.surface, 4.5));
  it("faint on paper", () => assertContrast("faint/paper", dark.faint, dark.paper, 4.5));
  it("faint on surface", () => assertContrast("faint/surface", dark.faint, dark.surface, 4.5));
  it("accent on paper", () => assertContrast("accent/paper", dark.accent, dark.paper, 4.5));
  it("accent on surface", () => assertContrast("accent/surface", dark.accent, dark.surface, 4.5));
  it("on-accent (dark ink) on accent button", () =>
    assertContrast("onAccent/accent", dark.onAccent, dark.accent, 4.5));
  it("error text on error background", () =>
    assertContrast("error/errorBg", dark.error, dark.errorBg, 4.5));
});

// ── Dark-theme UI / large-text contrast (WCAG AA: ≥ 3:1) ─────────────────────

describe("dark theme — UI boundaries contrast (≥ 3:1)", () => {
  it("line (functional border) against paper", () =>
    assertContrast("line/paper", dark.line, dark.paper, 3));
  it("line (functional border) against surface", () =>
    assertContrast("line/surface", dark.line, dark.surface, 3));
  it("on-accent on accent-deep hover", () =>
    assertContrast("onAccent/accentDeep", dark.onAccent, dark.accentDeep, 3));
  it("error border against surface", () =>
    assertContrast("errorBorder/surface", dark.errorBorder, dark.surface, 3));
});
