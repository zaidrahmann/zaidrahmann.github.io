# Mobile chat layout

How the portfolio assistant is laid out on a phone, and how it stays above the on-screen keyboard. This page describes the code in the repository. It was checked in a desktop browser with device emulation. It has not been verified on a physical Android phone.

The widget is [`src/components/chatbot/ChatWidget.astro`](../src/components/chatbot/ChatWidget.astro). The pin decision and the phone media query live in [`src/components/chatbot/render.ts`](../src/components/chatbot/render.ts). Tests are [`tests/rag/chat-panel.test.ts`](../tests/rag/chat-panel.test.ts).

Answers, prompts, and `/api/chat` are unchanged. See [`docs/ai-assistant/`](ai-assistant/00-overview.md) for the request path.

## What was wrong

On a narrow screen the open panel was still a desktop popup. Its height was `min(34rem, 100dvh - 5.4rem)`, and `bottom` reserved another gap for the round launcher. The message list already scrolled (`minmax(0, 1fr)`, `min-height: 0`, `overflow-y: auto`). It just had too little height, so the conversation looked squeezed under the header, composer, and disclaimer.

Two further bugs showed up once the keyboard opened:

- `placePanel()` only ran at `max-width: 640px`. A phone in landscape is often wider than that, so it kept the desktop popup and never followed `visualViewport`.
- `shouldPinChatPanel()` pinned as soon as the composer was focused, and `chatPanelBox()` forced a height of at least 220px. An explicit height written before the keyboard had resized the viewport, or a 220px floor on a short landscape keyboard, pushed the composer off the visible screen.

## When the phone layout applies

CSS and script share one query. The script imports `PHONE_CHAT_QUERY`. The stylesheet repeats the same text. They must stay identical.

```text
(max-width: 640px), (max-height: 520px) and (pointer: coarse)
```

| Screen | Matches | Result |
|---|---|---|
| Portrait phone, about 320–430px wide | width clause | full-screen chat |
| Landscape phone, about 520px tall or shorter, touch | height and `pointer: coarse` | full-screen chat |
| Desktop, including a short window with a mouse | neither | existing popup |

`pointer: coarse` is what keeps a resized desktop window on the popup. A phone browser reports a coarse pointer. DevTools device mode does not, unless touch emulation is also on. A landscape check in a desktop browser therefore looks like the desktop popup until touch is enabled. That is an emulation limit, not the layout on a real phone.

The script keeps one `matchMedia(PHONE_CHAT_QUERY)`. Opening the panel, restoring focus after an answer, and the external `portfolio-assistant:open` event focus the composer only when that query does not match. A landscape phone does not take the desktop focus path, so opening the chat does not raise the keyboard.

## Open panel

On the phone query, `.chat-panel[aria-hidden="false"]` is:

- `inset: 0`, `width: auto`, `height: auto`, `max-height: none`
- `border-radius: 0`, `transform: none`
- padding from `env(safe-area-inset-top/right/bottom/left)` only

`position: fixed` with `inset: 0` follows the layout viewport. The viewport meta in [`src/layouts/BaseLayout.astro`](../src/layouts/BaseLayout.astro) already includes `interactive-widget=resizes-content` and `viewport-fit=cover`. Where Chrome honours `resizes-content`, the layout viewport shrinks with the keyboard and the panel shrinks with it. The resting layout does not use `100vh`.

The round launcher is `visibility: hidden` while `aria-expanded="true"` on the phone query. The header close button is the dismiss control. Colours, type, the subtitle, suggestion chips, and the disclaimer are unchanged.

Safe-area padding is only on the open panel. Header, log, form, and disclaimer keep their own padding. That is the notch and gesture bar, not a second copy of the same inset. When the keyboard pin is active, that safe-area padding is set to `0`, because the JavaScript box is already the visual viewport. Adding `env(safe-area-inset-*)` on top of it would inset the composer twice.

The closed panel is not full screen. The full-bleed rules apply only while `aria-hidden="false"`. The closed launcher keeps its phone offset: `0.85rem` from the right and bottom, or the safe-area inset when that is larger.

## Internal column

The panel is a grid:

```css
grid-template-rows: auto minmax(0, 1fr) auto auto auto;
```

Those tracks are the header, the message log, the allowance notice, the composer, and the disclaimer. The allowance element is `display: none` until a rate-limit hold, so it does not take a track while hidden.

`.chat-log` is the only scroller: `min-height: 0`, `min-width: 0`, `overflow-y: auto`, `overflow-x: hidden`, `overscroll-behavior: contain`. The panel itself uses `overflow: clip` (with `overflow: hidden` first, for older browsers) so the panel is not a scroll container the browser can slide to reveal the textarea.

On the phone query the log gap and padding are slightly smaller than on desktop. Under `max-height: 500px`, still inside the phone query, header, log, form, and disclaimer padding shrink further. Fonts do not. The composer stays `font-size: 1rem` so focusing it does not zoom the page.

Long URLs in `.chat-prose` use `overflow-wrap: anywhere`. Code blocks (`.chat-pre`) have `max-width: 100%` and scroll horizontally inside the block.

## Keyboard

`placePanel()` runs while the phone panel is open. It reads `visualViewport` height and `offsetTop`. It does not read `window.innerHeight` as a keyboard signal.

Phone Chrome with `interactive-widget=resizes-content` keeps `window.innerHeight` in step with the visual viewport, so `innerHeight - visualViewport.height` stays near zero and never reports the keyboard. Do not switch the check back to an `innerHeight` delta.

`shouldPinChatPanel()` returns true only when the phone panel is open and one of these holds:

- `offsetTop` is at least `KEYBOARD_COVER_THRESHOLD` (72), or
- `baseline - viewportHeight - offsetTop` is at least 72.

72px is the cutoff because browser chrome, such as the address bar, usually moves the visual viewport by less than that, and a phone keyboard covers more, including in landscape. The same number separates a few pixels of scroll jitter from a real WebKit pan (`offsetTop`).

`focused` may be passed by callers. It does not pin. Writing an explicit height at the moment of focus, before the keyboard has resized the viewport, leaves the composer underneath the keyboard. Focus and blur only retry `placePanel()`: at 0, 50, 150, 300, and 600ms after focus, and at 150 and 450ms after blur. The retries do not pin by themselves.

While pinned, the script adds `is-keyboard` and sets two custom properties, `--chat-vv-top` and `--chat-vv-height`. It writes them only when the box changed. CSS then sets `top`, `height`, and `bottom: auto`, so `inset: 0` does not stretch against the explicit height. When coverage ends, the class and both properties are removed and `inset: 0` is in control again. Desktop never receives `is-keyboard`.

`chatPanelBox(offsetTop, viewportHeight, margin = 0)` returns a top of `offsetTop` plus the margin, and a height of the visual viewport minus the margin on both sides. The margin is clamped so the height is at least 0 and never greater than `viewportHeight`. There is no 220px floor. The default margin is 0. Safe-area insets stay in CSS and are not subtracted again here.

### Closed height

`visibleBaseline` is the visible span (`visualViewport.height + offsetTop`, or `innerHeight` when there is no visual viewport) from before the keyboard opened.

- Updates are skipped while the composer is pointer-armed or focused, so the keyboard cannot shrink the stored height.
- A drop of 72px or more while the composer is inactive is also ignored. That is a keyboard still up after blur. Pinning still needs the closed height.
- Otherwise the stored height is replaced, including when the viewport grows back.

On `orientationchange`, and when `PHONE_CHAT_QUERY` starts or stops matching, the stored height is set to 0 and sampled again after the viewport settles (350ms after rotation). A portrait height must not survive as the landscape baseline, or the shorter screen would be treated as a keyboard. If the composer is still active after rotation, the baseline stays 0 and `inset: 0` covers Android until a closed sample exists. An `offsetTop` of at least 72px can still pin.

## Background scroll

`chat-page-lock` is applied for the whole time the phone panel is open, not only while the field is focused. It is the existing lock: `html` and `body` get `overflow: hidden`, and `body` is `position: fixed` with `top` set to the negated scroll offset.

The lock is added in `openPanel()` when the phone query matches, and when a `change` on the media query enters the phone layout while the panel is open. It is removed when the panel closes or the viewport leaves the phone query. Restore uses `window.scrollTo({ top, behavior: "instant" })` so `scroll-behavior: smooth` on `html` does not animate the jump.

The message list remains the scroller. The page behind the panel does not.

## Desktop

Above the phone query, the panel is unchanged:

- width `min(30rem, 100vw - 2rem)`
- height `min(36rem, 100dvh - 6.6rem)`
- anchored above the launcher, with the launcher still visible
- the composer is focused when the panel opens

## Files

| File | Role |
|---|---|
| `src/components/chatbot/ChatWidget.astro` | Panel markup, phone CSS, `placePanel()`, scroll lock |
| `src/components/chatbot/render.ts` | `PHONE_CHAT_QUERY`, `KEYBOARD_COVER_THRESHOLD`, `shouldPinChatPanel()`, `chatPanelBox()` |
| `src/layouts/BaseLayout.astro` | Viewport meta. Not modified by this layout. |
| `tests/rag/chat-panel.test.ts` | Pin decision, box math, and the query string |

## Do not regress

- Do not detect the keyboard with `window.innerHeight`.
- Do not pin because the textarea received focus.
- Do not give `chatPanelBox()` a minimum height larger than the visual viewport.
- Do not put a transform on the open phone panel. A transform, including `translateY(0)`, makes a fixed element stick to the transformed box instead of the visible area.
- Do not reserve a launcher gap under the open phone panel. The launcher is hidden while the phone chat is open.
- Do not put the textarea in an ancestor whose overflow makes that ancestor the scroll container. The conversation scrolls in `.chat-log`.
- Do not add safe-area padding on `.is-keyboard`. The visual-viewport box already matches the visible screen.
- Keep the CSS `@media` text identical to `PHONE_CHAT_QUERY`.

## Tests

```bash
npm test
```

`tests/rag/chat-panel.test.ts` covers:

- focus with an unchanged viewport does not pin
- 72px of coverage pins; 71px does not
- a pan of 72px pins; a smaller pan does not
- a wide screen does not pin
- a landscape closed height that matches the viewport does not pin; a keyboard that covers that height does
- `PHONE_CHAT_QUERY` contains `640px`, `520px`, and `coarse`
- `chatPanelBox()` stays inside the visual viewport, including a viewport under 220px, and a large margin cannot make the height negative

Browser emulation at 320, 360, 375, 390, 412, and 430px, and at a desktop width, can confirm the open panel fills the phone viewport and that the desktop popup is unchanged. Emulation does not reproduce Android's on-screen keyboard. `pointer: coarse` in particular needs real touch or explicit touch emulation.

## Manual check on Android Chrome

On a physical phone:

1. Chat closed. The launcher is visible and the page scrolls.
2. Chat opened. The panel fills the screen. The launcher is hidden. The header close button is visible. The page behind does not scroll.
3. Long conversation. Older messages scroll inside the log and are not hidden behind the header or the composer.
4. Input focused, keyboard visible. The composer stays above the keyboard. The log still scrolls in the space that remains.
5. Message sent while the keyboard is open. The latest turn stays in view.
6. Long response. Links and code blocks stay inside the panel.
7. Keyboard dismissed. The panel returns to the full screen and does not keep a stale height.
8. Rotate between portrait and landscape, with the keyboard closed and with it open. The panel fills the new viewport. Closing the chat restores the page scroll position.
