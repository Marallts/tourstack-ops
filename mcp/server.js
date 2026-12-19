#!/usr/bin/env node
// TourStack Ops MCP server.
// Talks to the same Supabase backend as the TourStack Ops web app, signed in as a
// real team member, so Supabase row-level security applies exactly as in the app.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";

const SUPABASE_URL = process.env.TOURSTACK_SUPABASE_URL || "https://oorjrhiiejwcoinqireq.supabase.co";
const SUPABASE_KEY = process.env.TOURSTACK_SUPABASE_KEY || "sb_publishable_B0MtkyQ580H-mPcB5VaM3A_vNxSG6D2";
const EMAIL = process.env.TOURSTACK_EMAIL;
const PASSWORD = process.env.TOURSTACK_PASSWORD;
const APP_URL = process.env.TOURSTACK_APP_URL || "https://tourstack-ops-web-production.up.railway.app";

const sb = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: false, autoRefreshToken: true },
});

const STATUSES = ["not_started", "in_progress", "done"];
const today = () => new Date().toISOString().slice(0, 10);
const shortId = () => Math.random().toString(36).slice(2, 9);

/* ---------- auth ---------- */
let me = null; // this user's `people` row
async function ensureAuth() {
  const { data: { session } } = await sb.auth.getSession();
  if (session && me) return;
  if (!session) {
    if (!EMAIL || !PASSWORD) throw new Error("Set TOURSTACK_EMAIL and TOURSTACK_PASSWORD in the MCP server config (the same login you use for TourStack Ops).");
    const { error } = await sb.auth.signInWithPassword({ email: EMAIL, password: PASSWORD });
    if (error) throw new Error("TourStack Ops sign-in failed: " + error.message);
  }
  const { data: { user } } = await sb.auth.getUser();
  const { data } = await sb.from("people").select("*").eq("auth_user_id", user.id).maybeSingle();
  me = data || { name: null };
}

/* ---------- helpers ---------- */
function check({ data, error }) {
  if (error) throw new Error(error.message);
  return data;
}
async function getClients() {
  return check(await sb.from("clients").select("*").order("created_at"));
}
async function getPeople() {
  return check(await sb.from("people").select("id,name,kind,role,rate,contact,notes,auth_user_id").order("created_at"));
}
// Accept a client id or a (partial, case-insensitive) name.
async function resolveClient(ref) {
  const clients = await getClients();
  const byId = clients.find((c) => c.id === ref);
  if (byId) return byId;
  const q = String(ref).trim().toLowerCase();
  const exact = clients.filter((c) => c.name.toLowerCase() === q);
  if (exact.length === 1) return exact[0];
  const partial = clients.filter((c) => c.name.toLowerCase().includes(q));
  if (partial.length === 1) return partial[0];
  if (!partial.length) throw new Error(`No client matches "${ref}". Clients: ${clients.map((c) => c.name).join(", ")}`);
  throw new Error(`"${ref}" matches several clients: ${partial.map((c) => c.name).join(", ")}. Be more specific.`);
}
// Assignees and time-entry "who" are stored as people's names; match them to real names.
async function resolvePeople(names) {
  const people = await getPeople();
  return names.map((n) => {
    if (n.toLowerCase() === "me" && me?.name) return me.name;
    const q = n.trim().toLowerCase();
    const hit = people.find((p) => p.name.toLowerCase() === q) || people.filter((p) => p.name.toLowerCase().startsWith(q)).at(0);
    if (!hit) throw new Error(`No team member or freelancer named "${n}". People: ${people.map((p) => p.name).join(", ")}`);
    return hit.name;
  });
}
const clientName = (clients, id) => clients.find((c) => c.id === id)?.name || id;
function shapeTask(t, clients, entries = []) {
  const logged = entries.filter((e) => e.task_id === t.id).reduce((s, e) => s + Number(e.hours), 0);
  return {
    id: t.id,
    text: t.text,
    client: clientName(clients, t.client_id),
    client_id: t.client_id,
    status: t.status || "not_started",
    priority: !!t.pri,
    due: t.due || null,
    overdue: !!(t.due && !t.done && t.due < today()),
    assignees: t.assignees || [],
    estimate_hours: t.est ?? null,
    logged_hours: logged || 0,
    notes: t.notes || "",
    subtasks: Array.isArray(t.subtasks) ? t.subtasks : [],
    links: t.links || [],
  };
}
const ok = (obj) => ({ content: [{ type: "text", text: typeof obj === "string" ? obj : JSON.stringify(obj, null, 2) }] });
const fail = (e) => ({ isError: true, content: [{ type: "text", text: String(e?.message || e) }] });
const tool = (fn) => async (args) => {
  try { await ensureAuth(); return ok(await fn(args || {})); } catch (e) { return fail(e); }
};
// tasks.notes and tasks.subtasks are newer columns. If the database doesn't have them,
// say so clearly instead of silently dropping what the user asked to save.
const VERSION = "1.0.2";
const MISSING_EXTRAS = /'?(notes|subtasks)'? column|column .*(notes|subtasks)/i;
const SCHEMA_FIX_SQL = "alter table public.tasks add column if not exists notes text not null default '', add column if not exists subtasks jsonb not null default '[]'::jsonb;";
async function writeTask(payload, id) {
  const res = id
    ? await sb.from("tasks").update(payload).eq("id", id).select()
    : await sb.from("tasks").insert(payload).select();
  if (res.error && MISSING_EXTRAS.test(res.error.message || "")) {
    throw new Error("The TourStack Ops database is missing the tasks.notes and/or tasks.subtasks column, so notes and subtasks can't be saved (nothing was changed). " +
      "Fix: run this once in the Supabase SQL editor: " + SCHEMA_FIX_SQL);
  }
  const rows = check(res);
  if (!rows || !rows.length) throw new Error(id ? "No task was updated: it doesn't exist, or this login isn't allowed to edit it." : "The task wasn't created (no row came back).");
  return rows[0];
}
async function schemaCheck() {
  const { error } = await sb.from("tasks").select("id,notes,subtasks").limit(1);
  if (!error) return "ok: tasks.notes and tasks.subtasks exist";
  if (MISSING_EXTRAS.test(error.message || "")) return "MISSING COLUMNS (" + error.message + "). Run in Supabase SQL editor: " + SCHEMA_FIX_SQL;
  return "couldn't check: " + error.message;
}

/* ---------- server ---------- */
const server = new McpServer({ name: "tourstack-ops", version: VERSION });

server.registerTool("whoami", {
  title: "Who am I",
  description: "Shows which TourStack Ops team member this connection is signed in as, today's date, the extension version, and whether the database supports notes and subtasks.",
  inputSchema: {},
  annotations: { readOnlyHint: true },
}, tool(async () => ({ signed_in_as: me?.name || "(account not yet linked to a team member in the app)", email: EMAIL, today: today(), app: APP_URL, mcp_version: VERSION, database_check: await schemaCheck() })));

server.registerTool("list_clients", {
  title: "List clients",
  description: "Lists TourStack clients with their weekly hour budget, open task count, and hours logged this week (Mon–Sun).",
  inputSchema: {},
  annotations: { readOnlyHint: true },
}, tool(async () => {
  const clients = await getClients();
  const tasks = check(await sb.from("tasks").select("id,client_id,done,due"));
  const d = new Date(); const monday = new Date(d); monday.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  const weekStart = monday.toISOString().slice(0, 10);
  const entries = check(await sb.from("time_entries").select("client_id,hours").gte("date", weekStart));
  return clients.map((c) => ({
    id: c.id,
    name: c.name,
    weekly_hours_budget: Number(c.hrs || 0),
    hours_logged_this_week: entries.filter((e) => e.client_id === c.id).reduce((s, e) => s + Number(e.hours), 0),
    open_tasks: tasks.filter((t) => t.client_id === c.id && !t.done).length,
    overdue_tasks: tasks.filter((t) => t.client_id === c.id && !t.done && t.due && t.due < today()).length,
    contact: c.contact || "",
    staff: c.staff || "",
    notes: c.notes || "",
    share_page: `${APP_URL}/share/${c.id}`,
  }));
}));

server.registerTool("list_people", {
  title: "List people",
  description: "Lists TourStack staff and freelancers (names are what tasks and time entries use).",
  inputSchema: { kind: z.enum(["staff", "freelancer"]).optional().describe("Only staff or only freelancers") },
  annotations: { readOnlyHint: true },
}, tool(async ({ kind }) => {
  const people = await getPeople();
  return people.filter((p) => !kind || p.kind === kind).map(({ auth_user_id, ...p }) => ({ ...p, has_app_login: !!auth_user_id }));
}));

server.registerTool("list_tasks", {
  title: "List tasks",
  description: "Lists tasks with optional filters. By default returns open (not done) tasks across all clients, soonest due first.",
  inputSchema: {
    client: z.string().optional().describe("Client name (partial ok) or id"),
    assignee: z.string().optional().describe("Person's name, or 'me'"),
    status: z.enum(STATUSES).optional(),
    include_done: z.boolean().optional().describe("Include done tasks (default false)"),
    overdue_only: z.boolean().optional(),
    priority_only: z.boolean().optional(),
    due_from: z.string().optional().describe("YYYY-MM-DD, inclusive"),
    due_to: z.string().optional().describe("YYYY-MM-DD, inclusive"),
    search: z.string().optional().describe("Text to look for in the task title or notes"),
    limit: z.number().int().positive().max(500).optional(),
  },
  annotations: { readOnlyHint: true },
}, tool(async (a) => {
  const clients = await getClients();
  let q = sb.from("tasks").select("*");
  if (a.client) q = q.eq("client_id", (await resolveClient(a.client)).id);
  if (a.status) q = q.eq("status", a.status);
  else if (!a.include_done) q = q.eq("done", false);
  if (a.due_from) q = q.gte("due", a.due_from);
  if (a.due_to) q = q.lte("due", a.due_to);
  if (a.overdue_only) q = q.lt("due", today()).eq("done", false);
  if (a.priority_only) q = q.eq("pri", true);
  let tasks = check(await q);
  if (a.assignee) { const who = (await resolvePeople([a.assignee]))[0]; tasks = tasks.filter((t) => (t.assignees || []).includes(who)); }
  if (a.search) { const s = a.search.toLowerCase(); tasks = tasks.filter((t) => (t.text || "").toLowerCase().includes(s) || (t.notes || "").toLowerCase().includes(s)); }
  tasks.sort((x, y) => (y.pri ? 1 : 0) - (x.pri ? 1 : 0) || (x.due || "9999").localeCompare(y.due || "9999"));
  const ids = tasks.map((t) => t.id);
  const entries = ids.length ? check(await sb.from("time_entries").select("task_id,hours").in("task_id", ids)) : [];
  const out = tasks.slice(0, a.limit || 200).map((t) => shapeTask(t, clients, entries));
  return { count: tasks.length, tasks: out };
}));

server.registerTool("get_task", {
  title: "Get task",
  description: "Gets one task in full, including notes, subtasks, links and its time entries.",
  inputSchema: { id: z.string() },
  annotations: { readOnlyHint: true },
}, tool(async ({ id }) => {
  const clients = await getClients();
  const t = check(await sb.from("tasks").select("*").eq("id", id).single());
  const entries = check(await sb.from("time_entries").select("*").eq("task_id", id).order("date", { ascending: false }));
  return { ...shapeTask(t, clients, entries), time_entries: entries.map((e) => ({ id: e.id, date: e.date, who: e.who, hours: Number(e.hours), text: e.text })) };
}));

server.registerTool("create_task", {
  title: "Create task",
  description: "Creates a task for a client. Shows up live for the whole team in TourStack Ops.",
  inputSchema: {
    client: z.string().describe("Client name (partial ok) or id"),
    text: z.string().min(1).describe("Task title"),
    assignees: z.array(z.string()).optional().describe("People's names; defaults to the signed-in user"),
    due: z.string().optional().describe("YYYY-MM-DD"),
    estimate_hours: z.number().positive().optional(),
    priority: z.boolean().optional(),
    status: z.enum(STATUSES).optional(),
    notes: z.string().optional(),
    subtasks: z.array(z.string()).optional().describe("Subtask titles"),
    links: z.array(z.object({ label: z.string().optional(), url: z.string() })).optional(),
  },
}, tool(async (a) => {
  const c = await resolveClient(a.client);
  const assignees = a.assignees?.length ? await resolvePeople(a.assignees) : (me?.name ? [me.name] : []);
  const status = a.status || "not_started";
  const row = await writeTask({
    text: a.text.trim(), client_id: c.id, assignees, due: a.due || null, est: a.estimate_hours ?? null,
    pri: !!a.priority, status, done: status === "done", notes: a.notes || "",
    subtasks: (a.subtasks || []).map((s) => ({ id: shortId(), text: s, done: false })),
    links: (a.links || []).map((l) => ({ label: l.label || "", url: l.url })),
  });
  return { created: shapeTask(row, await getClients()) };
}));

server.registerTool("update_task", {
  title: "Update task",
  description: "Changes a task. Only the fields you pass are changed. Use add_subtasks / complete_subtasks / add_links to edit those lists without replacing them.",
  inputSchema: {
    id: z.string(),
    text: z.string().optional(),
    client: z.string().optional().describe("Move to another client (name or id)"),
    status: z.enum(STATUSES).optional(),
    due: z.string().nullable().optional().describe("YYYY-MM-DD, or null to clear"),
    assignees: z.array(z.string()).optional().describe("Replaces the assignee list"),
    estimate_hours: z.number().nullable().optional(),
    priority: z.boolean().optional(),
    notes: z.string().optional().describe("Replaces the notes"),
    append_note: z.string().optional().describe("Appended to the existing notes on a new line"),
    add_subtasks: z.array(z.string()).optional(),
    complete_subtasks: z.array(z.string()).optional().describe("Subtask ids or exact titles to tick off"),
    add_links: z.array(z.object({ label: z.string().optional(), url: z.string() })).optional(),
  },
}, tool(async (a) => {
  const cur = check(await sb.from("tasks").select("*").eq("id", a.id).single());
  const p = {};
  if (a.text !== undefined) p.text = a.text.trim();
  if (a.client !== undefined) p.client_id = (await resolveClient(a.client)).id;
  if (a.status !== undefined) { p.status = a.status; p.done = a.status === "done"; }
  if (a.due !== undefined) p.due = a.due || null;
  if (a.assignees !== undefined) p.assignees = await resolvePeople(a.assignees);
  if (a.estimate_hours !== undefined) p.est = a.estimate_hours;
  if (a.priority !== undefined) p.pri = a.priority;
  if (a.notes !== undefined) p.notes = a.notes;
  if (a.append_note) p.notes = [(p.notes ?? cur.notes ?? "").trim(), a.append_note.trim()].filter(Boolean).join("\n");
  if (a.add_subtasks || a.complete_subtasks) {
    let subs = Array.isArray(cur.subtasks) ? cur.subtasks.map((s) => ({ ...s })) : [];
    for (const ref of a.complete_subtasks || []) {
      const s = subs.find((x) => x.id === ref || x.text.toLowerCase() === ref.toLowerCase());
      if (!s) throw new Error(`No subtask "${ref}" on this task`);
      s.done = true;
    }
    subs = subs.concat((a.add_subtasks || []).map((t) => ({ id: shortId(), text: t, done: false })));
    p.subtasks = subs;
  }
  if (a.add_links) p.links = (cur.links || []).concat(a.add_links.map((l) => ({ label: l.label || "", url: l.url })));
  if (!Object.keys(p).length) return "Nothing to change.";
  const row = await writeTask(p, a.id);
  return { updated: shapeTask(row, await getClients()) };
}));

server.registerTool("log_time", {
  title: "Log time",
  description: "Logs hours against a client, optionally against a specific task.",
  inputSchema: {
    hours: z.number().positive(),
    client: z.string().optional().describe("Client name or id; not needed if task_id is given"),
    task_id: z.string().optional(),
    who: z.string().optional().describe("Person's name; defaults to the signed-in user"),
    date: z.string().optional().describe("YYYY-MM-DD; defaults to today"),
    text: z.string().optional().describe("What was done (defaults to the task title when logging against a task)"),
  },
}, tool(async (a) => {
  let clientId, text = a.text || "";
  if (a.task_id) {
    const t = check(await sb.from("tasks").select("id,client_id,text").eq("id", a.task_id).single());
    clientId = t.client_id; if (!text) text = t.text;
  } else if (a.client) clientId = (await resolveClient(a.client)).id;
  else throw new Error("Pass a client or a task_id.");
  const who = a.who ? (await resolvePeople([a.who]))[0] : me?.name;
  if (!who) throw new Error("Couldn't tell who to log this for; pass `who`.");
  const row = check(await sb.from("time_entries").insert({ date: a.date || today(), client_id: clientId, who, task_id: a.task_id || null, text, hours: a.hours }).select().single());
  return { logged: { id: row.id, date: row.date, who: row.who, hours: Number(row.hours), client: clientName(await getClients(), row.client_id), task_id: row.task_id, text: row.text } };
}));

server.registerTool("list_time_entries", {
  title: "List time entries",
  description: "Lists logged hours with totals by person and by client. Defaults to the current week (Mon–today).",
  inputSchema: {
    from: z.string().optional().describe("YYYY-MM-DD inclusive; defaults to this Monday"),
    to: z.string().optional().describe("YYYY-MM-DD inclusive; defaults to today"),
    client: z.string().optional(),
    who: z.string().optional(),
  },
  annotations: { readOnlyHint: true },
}, tool(async (a) => {
  const d = new Date(); const monday = new Date(d); monday.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  const from = a.from || monday.toISOString().slice(0, 10), to = a.to || today();
  const clients = await getClients();
  let q = sb.from("time_entries").select("*").gte("date", from).lte("date", to).order("date", { ascending: false });
  if (a.client) q = q.eq("client_id", (await resolveClient(a.client)).id);
  if (a.who) q = q.eq("who", (await resolvePeople([a.who]))[0]);
  const rows = check(await q);
  const sum = (key) => rows.reduce((m, e) => { const k = key(e); m[k] = (m[k] || 0) + Number(e.hours); return m; }, {});
  return {
    from, to,
    total_hours: rows.reduce((s, e) => s + Number(e.hours), 0),
    by_person: sum((e) => e.who),
    by_client: sum((e) => clientName(clients, e.client_id)),
    entries: rows.map((e) => ({ id: e.id, date: e.date, who: e.who, client: clientName(clients, e.client_id), hours: Number(e.hours), task_id: e.task_id, text: e.text })),
  };
}));

server.registerTool("update_time_entry", {
  title: "Update time entry",
  description: "Corrects a logged time entry (hours, date, person, client or description).",
  inputSchema: {
    id: z.string(),
    hours: z.number().positive().optional(),
    date: z.string().optional(),
    who: z.string().optional(),
    client: z.string().optional(),
    text: z.string().optional(),
  },
}, tool(async (a) => {
  const p = {};
  if (a.hours !== undefined) p.hours = a.hours;
  if (a.date) p.date = a.date;
  if (a.who) p.who = (await resolvePeople([a.who]))[0];
  if (a.client) p.client_id = (await resolveClient(a.client)).id;
  if (a.text !== undefined) p.text = a.text;
  if (!Object.keys(p).length) return "Nothing to change.";
  const rows = check(await sb.from("time_entries").update(p).eq("id", a.id).select());
  if (!rows.length) throw new Error("No time entry was updated: it doesn't exist, or this login isn't allowed to edit it.");
  return { updated: rows[0] };
}));

server.registerTool("add_client", {
  title: "Add client",
  description: "Adds a new client to TourStack Ops.",
  inputSchema: {
    name: z.string().min(1),
    weekly_hours: z.number().min(0).optional(),
    contact: z.string().optional(),
    notes: z.string().optional(),
  },
}, tool(async (a) => {
  const palette = ["#3D5A80","#2F6B4F","#4D774C","#556F58","#966832","#8C6A5D","#2E6E6B","#6B4C7A","#9C4A5C","#8A6A1E","#4A5A72","#4E4A8C","#A24A34","#3A6B4A"];
  const n = (await getClients()).length;
  return { created: check(await sb.from("clients").insert({ name: a.name.trim(), hrs: a.weekly_hours || 0, color: palette[n % palette.length], staff: "", contact: a.contact || "", notes: a.notes || "" }).select().single()) };
}));

server.registerTool("delete_task", {
  title: "Delete task",
  description: "Permanently deletes a task. Only use when the user has explicitly asked to delete it; prefer setting status to done.",
  inputSchema: { id: z.string(), confirm: z.literal(true).describe("Must be true; confirms the user asked for deletion") },
  annotations: { destructiveHint: true },
}, tool(async ({ id }) => {
  const t = check(await sb.from("tasks").select("id,text").eq("id", id).single());
  check(await sb.from("tasks").delete().eq("id", id));
  return `Deleted task "${t.text}".`;
}));

server.registerTool("delete_time_entry", {
  title: "Delete time entry",
  description: "Permanently deletes a logged time entry. Only use when the user has explicitly asked.",
  inputSchema: { id: z.string(), confirm: z.literal(true) },
  annotations: { destructiveHint: true },
}, tool(async ({ id }) => {
  check(await sb.from("time_entries").delete().eq("id", id));
  return "Deleted time entry " + id;
}));

await server.connect(new StdioServerTransport());
