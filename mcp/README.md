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

## Install (Claude desktop app)

1. Clone this repo (or download it) somewhere permanent, e.g. `~/mcp/tourstack-ops`; the MCP lives in its `mcp/` folder.
2. In Terminal: `cd ~/mcp/tourstack-ops/mcp && npm install` (needs Node 18+).
3. Claude desktop → Settings → Developer → Edit Config, and add:

```json
{
  "mcpServers": {
    "tourstack-ops": {
      "command": "node",
      "args": ["/Users/YOU/mcp/tourstack-ops/mcp/server.js"],
      "env": {
        "TOURSTACK_EMAIL": "you@tourstack.ai",
        "TOURSTACK_PASSWORD": "your TourStack Ops password"
      }
    }
  }
}
```

4. Restart Claude. Try: "What's overdue in TourStack Ops?" or "Log 2h on Bicycle Roma for the GYG listing work".

The password sits in plain text in that config file on your computer. If that bothers you,
create a separate login for Claude in the app (e.g. `claude@tourstack.ai`) and claim a
"Claude" person for it, so its edits are clearly labelled too.

Each teammate who wants it uses their own login, so "me" resolves to them.

## Optional env vars

`TOURSTACK_SUPABASE_URL`, `TOURSTACK_SUPABASE_KEY` (default to the app's own values),
`TOURSTACK_APP_URL` (used to build client share links).
