# Desktop design system

The [theme tokens](../packages/ui/src/theme.css), [brand icon and picker](../packages/ui/src/index.tsx), and [home layout](../apps/desktop/src/styles.css) exist today. Chat layouts and the theme startup correction below are proposed.

## First paint

**R3 is open.** The [home route](../apps/desktop/src/routes/index.tsx) mounts the picker inside `ClientOnly`. The picker applies `data-theme` in a React effect. A saved preference opposite to the OS can produce a flash before hydration.

The desktop shell should restore `kipivo.theme` before the first visible paint. Use a minimal local bootstrap in the [document head](../apps/desktop/src/routes/__root.tsx) that accepts only `light`, `dark` or `system`. Missing, invalid or inaccessible storage should follow the OS. The same resolver should initialize the interactive picker. Keep the server render independent of browser storage and verify hydration without warnings.

The desktop web app owns preference persistence in `localStorage` and updates the document. The reusable picker should receive a selected value and a change callback. Keep the current OS-following behavior for system mode.

**Native window background scope.** [main.go](../apps/desktop/main.go) currently sets `BackgroundColor: "light-dark(#faf9f7, #171615)"`, which always follows the OS appearance before the WebView paints the HTML document. **R3** eliminates the HTML/CSS first-paint flash via the head bootstrap and records the pre-document native window background separately as a known limitation when the saved preference opposes the OS theme. Eliminating that pre-document native window mismatch requires persisting the theme preference in Go for `mygo.NewWindow` and is deferred until Go-owned local settings land in Phase 1.

### First-paint acceptance

For [E04](e2e/foundation.md#e04-appearance), capture the first visible document frame with application hydration delayed, then the settled frame. Delay the application bundle while allowing the local theme bootstrap and CSS to load. Check the resolved canvas and the selected radio after hydration.

| Saved choice                            | OS at launch | First document frame and settled state                                     |
| --------------------------------------- | ------------ | -------------------------------------------------------------------------- |
| `dark`                                  | Light        | Dark canvas, dark selected, no intervening light frame                     |
| `light`                                 | Dark         | Light canvas, light selected, no intervening dark frame                    |
| `system`, absent, invalid or unreadable | Either       | System palette and system selected. A later OS change updates the palette. |

A failed preference write keeps the user's choice for the current window. Reopening uses the last readable preference. Record the native window background before the first document frame separately. Browser evidence cannot establish packaged WebView behavior.

## Visual language

| Purpose     | Existing token or component        | Usage                                                                                                          |
| ----------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Brand       | `KipivoIcon`                       | Use the bundled asset and preserve its aspect ratio. Provide nearby text when the icon has no accessible name. |
| Foundation  | `canvas`, `surface`, `line`        | Use the canvas for the main window. Reserve a separate surface for menus and controls.                         |
| Text        | `ink`, `secondary`, `font-sans`    | Keep answers and actions legible. Use secondary text for timings and source metadata.                          |
| Interaction | `hover`, `accent`, `shadow-picker` | Show hover, keyboard focus and selection. Pair warnings and status colors with labels or icons.                |

Keep shared components in `@kipivo/ui` and native actions in desktop features. Use semantic Tailwind tokens so both palettes stay consistent. Keep the home page's decorative layout scoped to that screen when additional routes arrive.

Use the [interaction catalog](interactions.md#proposed-chat-controls) for focus, input method, menu and cancellation behavior. Validate the results with the [E2E journeys](e2e.md#planned-journeys).

## Conversation layout

- Keep the composer and stop control reachable at 480 × 440. Show the model selector, attachment availability and current approval mode without hiding a pending decision.
- Put each tool entry in request order. Show concise status, destination and elapsed time. Expand details on demand. Keep stable positions when results finish out of order.
- Present one inline approval for a group only when the scope explicitly includes the displayed operations. Label one call, one turn and saved Bot grants distinctly. Preserve focus when the request resolves.
- Use one compact action row below the selected answer for copy, sources, local edit and model retry. Give icon buttons accessible names, keyboard operation and localized tooltips. Show version position and expose an accessible way to switch answers.
- Allow long URLs and code to wrap or scroll within their own region. Respect a reader who has scrolled away from the end. Keep errors visible with a recovery action from the [error contract](errors.md).

Test keyboard-only navigation, light and dark overrides, OS changes, reduced available width and delayed hydration. See [desktop verification](desktop.md#current-shell) and [R3](verification.md#phase-01--regression-checks).
