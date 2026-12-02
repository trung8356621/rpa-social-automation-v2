# Embedded Browser MCP Bridge POC

QA-only proof that an MCP agent can observe and drive an Electron **`WebContentsView`** (embedded browser), not the Electron shell.

- **Default OFF** (`RPA_EMBEDDED_BROWSER_MCP=1` required)
- Loopback Streamable HTTP only (`127.0.0.1`)
- Bearer auth + URL allowlist + audit log + session TTL
- No production wiring into Creator Test Lab or Client ORC
- No cookie/credential tools, no unrestricted CDP/JS tool, no public debug port

## Tools

`browser_list` · `browser_get_state` · `browser_screenshot` · `browser_click` · `browser_type` · `browser_scroll` · `browser_press_key` · `browser_wait`

## Run

```bash
cd poc/embedded-browser-mcp
npm install
set RPA_EMBEDDED_BROWSER_MCP=1
set RPA_EMBEDDED_BROWSER_MCP_TOKEN=<32+ char secret>
npm start
```

Verify:

```bash
set RPA_EMBEDDED_BROWSER_MCP=1
npm run verify
npm run verify:cli
```

## Local CLI (loopback)

Bridge must already be running (`npm start` with env flag). Token is read from `evidence/runtime.json` and never printed.

```bash
npm run cli -- health
npm run cli -- list
npm run cli -- get_state
npm run cli -- screenshot --out evidence/cli/shot.png
npm run cli -- click --x 240 --y 220 --image-width 1024 --image-height 560
npm run cli -- type --text "qa"
npm run cli -- scroll --delta-y -400
npm run cli -- press_key --key Tab
npm run cli -- wait --ms 300
```

## Product reuse (later, gated)

| App | Reuse target | Do not target |
|-----|--------------|---------------|
| Creator | `BrowserCore.capture/click/typeOnly/scroll` | `BrowserWindow.webContents` shell |
| Client | `OrcBrowserHost` on `EmbeddedBrowser.getWebContents()` | Interaction-lock overlay / shell |

Keep E20–E23 baseline untouched. Do not use this bridge as Campaign ORC replacement.
