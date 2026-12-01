/**
 * Theme preference resolver — shared logic used by:
 *   1. The pre-paint inline script in BaseLayout.astro (inlined, not imported,
 *      because ES modules are deferred and would cause a flash).
 *   2. The ThemeToggle component script (imported normally via <script>).
 *   3. Unit tests in tests/theme/preference.test.ts.
 *
 * Keep this module free of browser APIs so it can run in Node test environments.
 *
 * IMPORTANT: If you change the core logic here, mirror the same change in the
 * inline IIFE inside BaseLayout.astro. Both are marked with "// SYNC" comments.
 */

/** The three preferences a visitor can choose. */
export type ThemePreference = "light" | "dark" | "system";

/** The two resolved visual states applied to <html data-theme="...">. */
export type ResolvedTheme = "light" | "dark";

/** localStorage key used to persist a manual choice. */
export const THEME_STORAGE_KEY = "theme";

/** Theme colours used by the browser chrome (theme-color meta). */
export const THEME_COLOR: Record<ResolvedTheme, string> = {
  light: "#f7f4ef",
  dark: "#1c1917",
};

/**
 * Parse a raw string into a ThemePreference, returning "system" for any
 * value that is not one of the three valid options. Never throws.
 *
 * // SYNC — mirrored in the inline IIFE in BaseLayout.astro
 */
export function parsePreference(raw: unknown): ThemePreference {
  if (raw === "light" || raw === "dark" || raw === "system") return raw;
  return "system";
}

/**
 * Resolve a preference to a concrete "light" or "dark" appearance.
 *
 * // SYNC — mirrored in the inline IIFE in BaseLayout.astro
 */
export function resolveTheme(
  preference: ThemePreference,
  systemPrefersDark: boolean
): ResolvedTheme {
  if (preference === "light") return "light";
  if (preference === "dark") return "dark";
  return systemPrefersDark ? "dark" : "light";
}
