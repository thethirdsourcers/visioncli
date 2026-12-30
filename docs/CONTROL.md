# Browser and screen control: what we use, what else exists, what to do next

Status 2026-12-30. **Measured** = on our own Mac (macOS 27.2, Chrome 159, while busy). Other figures come from the linked pages and weren't checked by us.

## What we have (0.13.0)

| | Before | Now |
|---|---|---|
| JavaScript in the page (read, click, type) | 205 ms, a new `osascript` per call | **17 ms** (measured), one helper stays open |
| List tabs | 227 ms | **50 ms** (measured) |
| Which browser gets the command | any with that name, headless ones included | the visible one, by process id: 0 of 220 calls went wrong with a headless one running (measured) |
| `ui_elements` | 7-58 ms (Finder, iTerm2, Chrome) | unchanged, already fast (measured) |

The cause of "the browser isn't visible": AppleScript finds an app by name. With a headless Chrome running, the same script reached the hidden one 3 of 3 times in one run and 0 of 2 in another.

## Where the time goes now

1. **The model's turn between two actions.** Seconds, against milliseconds for the action. `browser_task` avoids it by letting a small fast model take the steps (about 0.4 s each).
2. **Fixed waits in screen control:** 0.35 s after every action, plus 0.2 s when `look_after` is set (`Control.swift`, `tools/computer.ts`).
3. Waiting for the page to settle after a click: at least 0.3 s (`settle` in `browser.ts`).

## Tools we looked at

| Tool | Licence | Controls | For us |
|---|---|---|---|
| [agent-browser](https://github.com/vercel-labs/agent-browser) | Apache-2.0 | Chromium over DevTools (CLI) | Fastest mean task time in [one author's test](https://gist.github.com/bohe76/b18c98c0a6fdaf37e9ce159df75ddb3e) (33.1 s; Playwright MCP 35.4 s, which had the best overall score) |
| [Playwright MCP](https://github.com/microsoft/playwright-mcp) | Apache-2.0 | Chromium, Firefox, WebKit | Best for tests; usually its own browser, not the user's |
| [Chrome DevTools MCP](https://github.com/ChromeDevTools/chrome-devtools-mcp) | BSD-3-Clause* | Chrome over DevTools | Best for debugging; [can attach to the user's Chrome](https://developer.chrome.com/blog/chrome-devtools-mcp-debug-your-browser-session), which asks for permission each session |
| [browser-use](https://github.com/browser-use/browser-use) | MIT | Chromium, own agent loop | Brings its own model loop; we have `browser_task` |
| [agent-desktop](https://github.com/vercel-labs/agent-desktop) | Apache-2.0 | Mac apps through Accessibility, in the background | Has a `batch` command; closest to what we want for apps |
| [Cua driver](https://cua.ai/blog/inside-macos-window-internals) | MIT | Mac apps in the background, own cursor | Uses private macOS calls, which an update can break; canvas apps still need the front |
| [Peekaboo](https://github.com/openclaw/Peekaboo) | MIT | Mac screenshots and UI | Overlaps with `look` and `ui_elements` |

\* As GitHub detects it. All of these work with any MCP client or shell, so with Claude and others.

[WebMCP](https://developer.chrome.com/docs/ai/webmcp) lets a page offer its own tools to an assistant. It only helps on sites that add it, so it can come later.

## Recommendation

None of these would be a faster engine for the user's own browser: ours now answers in 17 ms, in the browser they're signed in to, without a permission prompt. In this order:

1. **Several actions in one call:** done for apps, as `do_steps` (0.14.0). It removes most model turns, the biggest gain. One card lists every step in full. Each step is still checked when it runs, and the list stops at the first problem: Esc, a password field, a sensitive app, or a control that's gone. For web pages, `browser_task` and `browser_fill` cover this.
2. **Wait for the change, not the clock:** replace the fixed 0.35 s and 0.2 s with a check that the window has stopped changing.
3. **Act in the background** through public Accessibility calls where the app supports it, so the pointer and the front window stay with the user. No private macOS calls.
