# TourStack Ops MCP

Lets Claude read and update TourStack Ops (tasks, clients, people, hours) directly.
It signs in to the same Supabase backend as the web app with a normal team login,
so it sees and changes exactly what that person could in the app, and every change
appears live for the team.

## Tools

| Tool | What it does |
|---|---|
| `whoami` | Which team member it's signed in as |
| `list_clients` | Clients, weekly hour budget vs hours logged this week, open/overdue tasks, share link |
| `list_people` | Staff and freelancers |
| `list_tasks` | Filter by client, assignee ("me" works), status, overdue, priority, due range, text |
| `get_task` | One task with notes, subtasks, links and its time entries |
| `create_task` | New task (assignee defaults to you) |
| `update_task` | Change any field; add/tick subtasks, add links, append notes |
| `log_time` | Log hours to a client or a task (defaults: you, today) |
| `list_time_entries` | Hours with totals by person and client (defaults to this week) |
| `update_time_entry` | Fix a logged entry |
| `add_client` | New client |
| `delete_task`, `delete_time_entry` | Permanent deletes, require `confirm: true` |

Client and people names can be partial ("bicycle" → Bicycle Roma) as long as they're unambiguous.
There's no tool to delete clients or people on purpose.

## Install (for everyone on the team)

1. Get `TourStack-Ops.mcpb` (shared in the team drive / Slack).
2. Double-click it. The Claude desktop app opens and shows an **Install** button.
3. Enter your TourStack Ops email and password. Claude keeps the password in your
   computer's secure storage, not in a text file.
4. Make sure the extension is switched on in Claude → Settings → Extensions, then try:
   "What's overdue in TourStack Ops?"

Each person uses their own login, so "me" means them and their edits are labelled with their name.
To change your password later: Settings → Extensions → TourStack Ops → Configure.

## Rebuilding the .mcpb (only when the code changes)

```bash
npm i -g @anthropic-ai/mcpb
cd mcp
npm ci --omit=dev
mcpb pack . TourStack-Ops.mcpb
```

Bump `version` in `manifest.json` first, then share the new file; teammates just double-click it again.

## Manual install (developers)

Run `npm install` here, then add to Claude's config under `mcpServers`:
`{"command":"node","args":["/path/to/mcp/server.js"],"env":{"TOURSTACK_EMAIL":"...","TOURSTACK_PASSWORD":"..."}}`

## Optional env vars

`TOURSTACK_SUPABASE_URL`, `TOURSTACK_SUPABASE_KEY` (default to the app's own values),
`TOURSTACK_APP_URL` (used to build client share links).
