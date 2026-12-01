# Theme System

This document describes the dark-mode implementation for the academic portfolio.

---

## How theme selection works

Three preferences are available to visitors:

| Preference | Behaviour |
|------------|-----------|
| **Light**  | Always use the light theme, regardless of the OS setting. |
| **Dark**   | Always use the dark theme, regardless of the OS setting. |
| **System** | Follow the visitor's operating system preference (`prefers-color-scheme`). This is the default for first-time visitors. |

The resolved appearance — `light` or `dark` — is applied as `data-theme="light|dark"` on `<html>`.

---

## Where theme tokens are defined

All design tokens are CSS custom properties in [`src/styles/global.css`](../src/styles/global.css):

```
@theme { ... }                  — Tailwind v4 light-mode base values
html[data-theme="dark"] { ... } — dark-mode overrides
@media print { ... }            — always print in light colours
```

| Token | Purpose |
|-------|---------|
| `--color-paper` | Page background |
| `--color-surface` | Raised chrome (panels, cards, chat) |
| `--color-ink` | Primary text |
| `--color-muted` | Secondary text, nav links |
| `--color-faint` | Tertiary text, placeholders |
| `--color-line` | Functional borders: cards, inputs, chat panel, nav chrome |
| `--color-divider` | Decorative hairlines: section separators, entry rules, portrait frame |
| `--color-accent` | Links, icons, interactive highlights |
| `--color-accent-deep` | Hover state on accent elements |
| `--color-on-accent` | Text / icon on a filled accent background |
| `--color-selection` | `::selection` background |
| `--color-error` | Error message text |
| `--color-error-bg` | Error card background |
| `--color-error-border` | Error card border |
| `--shadow-launcher` | Chat launcher button shadow |
| `--shadow-panel` | Chat panel shadow |
| `--shadow-menu` | Theme-toggle dropdown shadow |

Tailwind utility classes (`bg-paper`, `text-ink`, `text-muted`, `border-line`, `text-accent`, …) reference these variables and automatically follow the active theme.

---

## How theme preference is persisted

- Storage key: `"theme"` in `localStorage`.
- Stored values: `"light"` or `"dark"`. **The `"system"` preference is never written** — removing the key means system.
- If `localStorage` is blocked, the preference lives in memory for that tab and still follows the OS on first load.
- Preference changes broadcast to other tabs via the `storage` event.

---

## How system preference is detected

```js
window.matchMedia("(prefers-color-scheme: dark)").matches
```

When "System" is active, a `change` listener on that `MediaQueryList` updates the applied theme in real time if the OS preference changes.

---

## Flash prevention

A synchronous inline `<script is:inline>` is the **first element in `<head>`** in [`src/layouts/BaseLayout.astro`](../src/layouts/BaseLayout.astro). It runs before the browser paints and:

1. Reads `localStorage.getItem("theme")`.
2. Falls back to the OS preference via `matchMedia` when no manual choice is stored.
3. Sets `data-theme` and `data-theme-preference` on `<html>`.
4. Updates the `<meta name="theme-color">` for the browser chrome.

Because it is classic (not `type="module"` or `defer`), it blocks rendering until it has set the theme attribute, eliminating any flash of the wrong theme on page load.

The shared logic lives in [`src/lib/theme.ts`](../src/lib/theme.ts) (`parsePreference` and `resolveTheme`). The inline script mirrors those two functions with a "// SYNC" comment — if you change the logic in `theme.ts`, update the inline script to match.

---

## How to add theme-compatible styles to new components

Always use the CSS custom properties above rather than hex values:

```css
/* ✓ correct — follows both themes */
.my-card {
  background: var(--color-surface);
  color: var(--color-ink);
  border: 1px solid var(--color-line);
}

/* ✗ wrong — will not change in dark mode */
.my-card {
  background: #ffffff;
  color: #1c1917;
}
```

If a component is created in JavaScript (as the chatbot does with `createElement`), add its class names to the existing `is:global` stylesheet in `ChatWidget.astro` and use the same tokens.

---

## How to test the two themes

### Browser (manual)

1. Start the dev server: `npm run dev` (port 8000).
2. Open `http://localhost:8000`.
3. Click the sun/moon icon in the top-right navigation to open the theme menu.
4. Select **Dark**, verify the page, then select **Light**, then **System**.
5. Use Chrome DevTools → Rendering → Emulate CSS media feature `prefers-color-scheme` to test System mode without changing the OS.
6. Open a second tab; change the theme there and confirm the first tab updates.
7. Reload the page; the selected theme should persist.

### Unit tests

```bash
npm test
```

`tests/theme/preference.test.ts` — `parsePreference` and `resolveTheme` logic.  
`tests/theme/contrast.test.ts` — WCAG contrast assertions for all token pairs.

---

## Dark palette design notes

The dark palette uses a warm charcoal derived from the same hue family as the existing ink (`#1c1917`) and the burgundy accent (`#7a3e36`), so the two themes feel related rather than alien to each other.

| Light | Dark | Token |
|-------|------|-------|
| `#f7f4ef` | `#1c1917` | `--color-paper` |
| `#ffffff` | `#262320` | `--color-surface` |
| `#1c1917` | `#f3efe8` | `--color-ink` |
| `#5e5952` | `#c4bbb2` | `--color-muted` |
| `#6f6a63` | `#9c948b` | `--color-faint` |
| `#e4ddd4` | `#7a726a` | `--color-line` |
| `#e4ddd4` | `#2e2b28` | `--color-divider` |
| `#7a3e36` | `#e4b5a8` | `--color-accent` |
| `#5c2e28` | `#f0cfc6` | `--color-accent-deep` |

Borders on interactive chrome (`--color-line`) are intentionally stronger in dark mode (3.3:1 versus surface) because they need to be legible on inputs, cards, and the chat panel. Decorative section rules and entry dividers use `--color-divider` (`#2e2b28`), which is a barely-perceptible hairline (~1.2:1) matching the near-invisible quality of the light-theme rules.
