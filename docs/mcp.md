# MCP adapter

`backend/src/mcp/server.ts` is a Model Context Protocol server over stdio. It lets an MCP client (Claude Desktop, an IDE agent) query MediCore **as a specific MediCore user**.

```jsonc
// Claude Desktop – claude_desktop_config.json
{ "mcpServers": { "medicore": {
    "command": "node", "args": ["<repo>/backend/dist/mcp/server.js"],
    "env": { "MEDICORE_API_URL": "https://medicore-backend-haih.onrender.com/api/v1", "MEDICORE_TOKEN": "<that user's access token>" } } } }
```

Development: `MEDICORE_TOKEN=… npm run mcp`.

## Tools

| Tool | Kind | Backed by | Notes |
|---|---|---|---|
| get_operational_stats, list_pending_appointments, get_lab_backlog, get_utilization, get_revenue_summary | read | `POST /ai/tools/:name/invoke` | Only the tools the user's role may call are listed (`GET /ai/tools`) |
| search_knowledge | read | `GET /knowledge/search` | Role-scoped RAG passages, for citing |
| propose_appointment | proposal | `POST /agent/appointment-workflows` | Returns proposed slots; **never books**. The confirm step is not exposed, so a person approves in the UI |

Input schemas are JSON Schema (draft-07) generated with `zod-to-json-schema` from the **same zod validators** that check the call on the server, so the two cannot drift apart. Before this change, `/ai/tools` declared every argument as `integer`.

## Security model

- **No extra authority.** The adapter holds a normal user token. RBAC, record scoping (a patient sees only their own data), rate limits and the audit log all apply. Calls are audited as `AI_TOOL_INVOKED` with `origin: "mcp"`.
- **Bounded actions.** It uses an allow-list of tools. Arguments are strict (unknown properties are rejected). Each call has a 15 s timeout and output is capped at 20 kB. API failures come back as `isError` tool results.
- **Human in the loop for writes.** Booking needs the approval step in the web UI.
- **Token handling.** Use a dedicated, least-privilege account. Logging that account out, or `POST /auth/users/:id/revoke-sessions` together with deactivation, cuts access immediately.

Tests: `backend/tests/mcp.test.ts` (in-memory MCP transport against the real API). It covers schema generation, role-filtered listing, a 403 surfaced as a tool error, argument validation, the "proposal books nothing" check, and API-outage handling.
