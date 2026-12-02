# Autodesk Design Hubs — MCP connector

An MCP server that lets an AI assistant browse and preview the designs in your Autodesk hubs
(Fusion Team, ACC / BIM 360, Forma). It started as the [AU2026 advanced MCP workshop](https://autodesk-platform-services.github.io/au2026-mcp-workshop-advanced/#/)
project and now ships in two flavours:

| Entry point | Transport | Sign-in | Use it with |
| --- | --- | --- | --- |
| `stdio.js` | stdio (local process) | Browser sign-in once, refresh token cached on disk | **Claude Desktop**, Claude Code, any local MCP client |
| `index.js` | Streamable HTTP + OAuth proxy | Client-driven OAuth via `proxy.js` | VS Code Copilot, remote connectors (needs a public URL) |

## Tools

| Tool | What it does |
| --- | --- |
| `list-hubs-projects` | All hubs you can access, their kind (Fusion Team, ACC / BIM 360, …), region and projects |
| `list-designs` | Walks a project's folder tree and lists design files, optionally filtered by name |
| `list-folder-contents` | Browse one folder at a time |
| `preview-design` | Opens the model in an embedded Autodesk Viewer (MCP Apps UI) |
| `sign-in` / `sign-out` | Desktop connector only: switch accounts or clear the saved session |

## Setup (Claude Desktop)

1. **APS app.** In [aps.autodesk.com](https://aps.autodesk.com) → Applications, your app needs the
   *Data Management API* enabled and `http://localhost:3000/auth/callback` in its Callback URLs
   (the workshop default). A different callback can be used via `APS_CALLBACK_URL`.
2. **Credentials.** Create `.env` next to `stdio.js`:
   ```
   APS_CLIENT_ID=...
   APS_CLIENT_SECRET=...
   ```
3. **Install dependencies.**
   ```bash
   npm install
   ```
4. **Register the server.** Quit Claude Desktop completely (tray icon → Quit), then run:
   ```bash
   npm run install:desktop
   ```
   Claude Desktop rewrites its config from memory whenever a setting changes, so an entry added
   while the app is running can be lost on the next restart. The script backs up the file and adds
   this to `%APPDATA%\Claude\claude_desktop_config.json`:
   ```json
   {
     "mcpServers": {
       "autodesk-hubs": {
         "command": "node",
         "args": ["C:/path/to/au2026-mcp-workshop-advanced-electrify/stdio.js"]
       }
     }
   }
   ```
5. **Restart Claude Desktop** and ask something like *"Which Fusion Team hubs do I have?"*
   The first tool call opens your browser for Autodesk sign-in; after that the session is
   remembered in `%APPDATA%\aps-mcp-connector\tokens.json`.

Optional command-line helpers:

```bash
npm run login    # sign in ahead of time from a terminal
npm run logout   # forget the saved session
```

### Notes

- The sign-in listener binds port 3000 only while a login is in progress. Do not run `npm start`
  (the HTTP server) at the same moment, or set `APS_CALLBACK_URL` to another registered callback.
- Refresh tokens expire after about 15 days without use; the connector then asks you to sign in again.
- ACC / BIM 360 hubs additionally require your APS app to be provisioned in the account's
  Custom Integrations. Fusion Team hubs need no extra provisioning.

## HTTP server (workshop mode)

```bash
npm start
```

Serves `http://localhost:3000/mcp` with the demo OAuth proxy from the workshop; see `.vscode/mcp.json`
for the VS Code client configuration. `proxy.js` is demo-only (no PKCE, in-memory sessions).

## ACC Issues & RFIs (read-only)

| Tool | What it does |
| --- | --- |
| `list-issues` | Issues in an ACC project, filterable by status, assignee, type, due date (`2026-12-01..2026-12-31`), text, issue number |
| `get-issue` | One issue in full, with comments |
| `list-issue-types` | Issue types/subtypes (for filtering) |
| `list-rfis` | RFIs via the RFIs v3 `search:rfis` endpoint, with text search, status and pass-through filters |
| `get-rfi` | One RFI in full |

They reuse the existing `data:read` sign-in, so no new scopes or re-login are needed. Use the project ID and region from `list-hubs-projects`; the `b.` prefix is stripped automatically. ACC projects only (not BIM 360). The signed-in user must have access to the Issues / RFIs module in that project.
