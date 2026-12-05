export interface DemoAppBundle {
  readonly id: string;
  readonly title: string;
  readonly introText: string;
  readonly summaryText: string;
  readonly files: Readonly<Record<string, string>>;
}

function buildPackageJson(slug: string): string {
  return JSON.stringify(
    {
      name: slug,
      private: true,
      version: "0.1.0",
      type: "module",
      scripts: {
        dev: "vite --host 0.0.0.0 --port 5173",
        build: "vite build",
        preview: "vite preview --host 0.0.0.0 --port 4173",
      },
      dependencies: {
        react: "^18.3.1",
        "react-dom": "^18.3.1",
      },
      devDependencies: {
        "@vitejs/plugin-react": "^4.3.4",
        vite: "^5.4.11",
      },
    },
    null,
    2,
  );
}

function buildViteConfig(): string {
  return [
    'import { defineConfig } from "vite";',
    'import react from "@vitejs/plugin-react";',
    "",
    "export default defineConfig({",
    "  plugins: [react()],",
    "});",
    "",
  ].join("\n");
}

function buildIndexHtml(title: string): string {
  const escaped = title.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return [
    "<!doctype html>",
    '<html lang="en">',
    "  <head>",
    '    <meta charset="UTF-8" />',
    '    <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    '    <meta name="color-scheme" content="light dark" />',
    `    <title>${escaped}</title>`,
    "  </head>",
    "  <body>",
    '    <div id="root"></div>',
    '    <script type="module" src="/src/main.tsx"></script>',
    "  </body>",
    "</html>",
    "",
  ].join("\n");
}

function buildMainTsx(): string {
  return [
    'import { StrictMode } from "react";',
    'import { createRoot } from "react-dom/client";',
    'import { App } from "./App";',
    'import "./styles.css";',
    "",
    'const root = document.getElementById("root");',
    "if (root) {",
    "  createRoot(root).render(",
    "    <StrictMode>",
    "      <App />",
    "    </StrictMode>,",
    "  );",
    "}",
    "",
  ].join("\n");
}

function buildSharedCss(accentHex: string): string {
  return [
    ":root {",
    "  color-scheme: light dark;",
    `  --accent: ${accentHex};`,
    "  --bg: light-dark(#f8fafc, #0b0f17);",
    "  --surface: light-dark(#ffffff, #131a26);",
    "  --surface-subtle: light-dark(#f1f5f9, #1b2434);",
    "  --border: light-dark(#e2e8f0, #253247);",
    "  --text: light-dark(#0f172a, #f8fafc);",
    "  --muted: light-dark(#475569, #94a3b8);",
    "}",
    "",
    "* { box-sizing: border-box; }",
    "body {",
    "  margin: 0;",
    '  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;',
    "  background: var(--bg);",
    "  color: var(--text);",
    "  line-height: 1.5;",
    "}",
    ".shell { max-width: 980px; margin: 0 auto; padding: 28px 20px 48px; }",
    ".header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-end; gap: 16px; margin-bottom: 24px; }",
    ".eyebrow { font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.08em; color: var(--accent); margin: 0 0 4px; }",
    "h1 { font-size: 26px; margin: 0; letter-spacing: -0.02em; }",
    ".subtitle { color: var(--muted); margin: 6px 0 0; font-size: 14px; }",
    ".kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; margin-bottom: 20px; }",
    ".card { background: var(--surface); border: 1px solid var(--border); border-radius: 14px; padding: 16px; }",
    ".kpi-label { font-size: 12px; color: var(--muted); }",
    ".kpi-value { font-size: 24px; font-weight: 700; margin-top: 4px; }",
    ".toolbar { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: space-between; margin-bottom: 16px; }",
    ".tabs { display: flex; flex-wrap: wrap; gap: 6px; }",
    ".tab { border: 1px solid var(--border); background: var(--surface); color: var(--text); border-radius: 999px; padding: 6px 12px; font-size: 13px; cursor: pointer; }",
    ".tab.active { background: var(--accent); color: #ffffff; border-color: var(--accent); }",
    ".form { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 16px; }",
    ".input { flex: 1; min-width: 180px; padding: 9px 12px; border-radius: 10px; border: 1px solid var(--border); background: var(--surface); color: var(--text); font-size: 14px; }",
    ".btn { padding: 9px 14px; border-radius: 10px; border: 1px solid var(--accent); background: var(--accent); color: #ffffff; font-weight: 600; font-size: 13px; cursor: pointer; }",
    ".btn-ghost { padding: 6px 10px; border-radius: 8px; border: 1px solid var(--border); background: var(--surface-subtle); color: var(--text); font-size: 12px; cursor: pointer; }",
    ".list { display: grid; gap: 10px; }",
    ".row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 16px; border-radius: 12px; border: 1px solid var(--border); background: var(--surface); }",
    ".row-title { font-weight: 600; font-size: 15px; }",
    ".row-meta { font-size: 13px; color: var(--muted); margin-top: 2px; }",
    ".pill { display: inline-flex; align-items: center; padding: 3px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; background: var(--surface-subtle); color: var(--text); }",
    ".pill-ok { background: #10b98122; color: #059669; }",
    ".pill-warn { background: #f59e0b22; color: #d97706; }",
    ".progress-track { width: 100%; height: 8px; border-radius: 999px; background: var(--surface-subtle); overflow: hidden; margin-top: 8px; }",
    ".progress-fill { height: 100%; background: var(--accent); transition: width 160ms ease; }",
    "",
  ].join("\n");
}

function buildInvoiceCockpitApp(): DemoAppBundle {
  const title = "Friday Retainer & Invoice Cockpit";
  const appTsx = [
    'import { useState, type FormEvent } from "react";',
    "",
    'type InvoiceStatus = "draft" | "ready" | "sent" | "paid";',
    "",
    "interface RetainerAccount {",
    "  id: string;",
    "  client: string;",
    "  monthlyRetainer: number;",
    "  hoursLogged: number;",
    "  hoursCap: number;",
    "  status: InvoiceStatus;",
    "}",
    "",
    "const INITIAL_ACCOUNTS: RetainerAccount[] = [",
    '  { id: "inv-1", client: "Northstar AI", monthlyRetainer: 12000, hoursLogged: 34, hoursCap: 40, status: "ready" },',
    '  { id: "inv-2", client: "Harbor Health", monthlyRetainer: 9500, hoursLogged: 28, hoursCap: 30, status: "draft" },',
    '  { id: "inv-3", client: "Looma Labs", monthlyRetainer: 8000, hoursLogged: 22, hoursCap: 25, status: "sent" },',
    '  { id: "inv-4", client: "Vela Robotics", monthlyRetainer: 6500, hoursLogged: 18, hoursCap: 20, status: "paid" },',
    "];",
    "",
    "const NEXT_STATUS: Record<InvoiceStatus, InvoiceStatus> = {",
    '  draft: "ready",',
    '  ready: "sent",',
    '  sent: "paid",',
    '  paid: "paid",',
    "};",
    "",
    "export function App() {",
    "  const [accounts, setAccounts] = useState<RetainerAccount[]>(INITIAL_ACCOUNTS);",
    '  const [filter, setFilter] = useState<"all" | InvoiceStatus>("all");',
    '  const [clientName, setClientName] = useState("");',
    '  const [retainerAmount, setRetainerAmount] = useState("7500");',
    "",
    "  const totalMrr = accounts.reduce((sum, item) => sum + item.monthlyRetainer, 0);",
    '  const pendingTotal = accounts.filter((item) => item.status !== "paid").reduce((sum, item) => sum + item.monthlyRetainer, 0);',
    '  const readyCount = accounts.filter((item) => item.status === "ready").length;',
    '  const visible = filter === "all" ? accounts : accounts.filter((item) => item.status === filter);',
    "",
    "  function handleAdd(event: FormEvent) {",
    "    event.preventDefault();",
    "    const trimmed = clientName.trim();",
    "    const parsed = Number(retainerAmount);",
    "    if (!trimmed || !Number.isFinite(parsed) || parsed <= 0) return;",
    "    setAccounts((prev) => [",
    '      { id: `inv-${Date.now()}`, client: trimmed, monthlyRetainer: Math.round(parsed), hoursLogged: 0, hoursCap: 30, status: "draft" },',
    "      ...prev,",
    "    ]);",
    '    setClientName("");',
    "  }",
    "",
    "  function advanceStatus(id: string) {",
    "    setAccounts((prev) => prev.map((item) => (item.id === id ? { ...item, status: NEXT_STATUS[item.status] } : item)));",
    "  }",
    "",
    "  function logHour(id: string) {",
    "    setAccounts((prev) => prev.map((item) => (item.id === id ? { ...item, hoursLogged: item.hoursLogged + 1 } : item)));",
    "  }",
    "",
    "  return (",
    '    <main className="shell">',
    '      <header className="header">',
    "        <div>",
    '          <p className="eyebrow">Kestrel Studio · Billing Ops</p>',
    "          <h1>Friday Retainer &amp; Invoice Cockpit</h1>",
    '          <p className="subtitle">Reconcile weekly client hours, advance Friday Stripe invoices, and monitor retainer burn.</p>',
    "        </div>",
    "      </header>",
    '      <section className="kpi-grid">',
    '        <div className="card"><div className="kpi-label">Active Monthly Retainers</div><div className="kpi-value">${totalMrr.toLocaleString()}</div></div>',
    '        <div className="card"><div className="kpi-label">Outstanding This Cycle</div><div className="kpi-value">${pendingTotal.toLocaleString()}</div></div>',
    '        <div className="card"><div className="kpi-label">Ready for Friday Send</div><div className="kpi-value">{readyCount}</div></div>',
    "      </section>",
    '      <form className="form" onSubmit={handleAdd}>',
    '        <input className="input" placeholder="Add retainer client..." value={clientName} onChange={(e) => setClientName(e.target.value)} />',
    '        <input className="input" type="number" min="500" step="500" value={retainerAmount} onChange={(e) => setRetainerAmount(e.target.value)} />',
    '        <button className="btn" type="submit">Add Retainer</button>',
    "      </form>",
    '      <div className="toolbar">',
    '        <div className="tabs">',
    '          {(["all", "draft", "ready", "sent", "paid"] as const).map((tab) => (',
    '            <button key={tab} type="button" className={`tab ${filter === tab ? "active" : ""}`} onClick={() => setFilter(tab)}>{tab.toUpperCase()}</button>',
    "          ))}",
    "        </div>",
    "      </div>",
    '      <section className="list">',
    "        {visible.map((item) => (",
    '          <article className="row" key={item.id}>',
    "            <div>",
    '              <div className="row-title">{item.client} · ${item.monthlyRetainer.toLocaleString()}/mo</div>',
    '              <div className="row-meta">{item.hoursLogged} / {item.hoursCap} retainer hours logged</div>',
    "            </div>",
    '            <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>',
    '              <span className={`pill ${item.status === "paid" ? "pill-ok" : "pill-warn"}`}>{item.status}</span>',
    '              <button className="btn-ghost" type="button" onClick={() => logHour(item.id)}>+1h</button>',
    '              {item.status !== "paid" && <button className="btn" type="button" onClick={() => advanceStatus(item.id)}>Advance</button>}',
    "            </div>",
    "          </article>",
    "        ))}",
    "      </section>",
    "    </main>",
    "  );",
    "}",
    "",
  ].join("\n");

  return {
    id: "invoice_cockpit",
    title,
    introText:
      "I am building the **Friday Retainer & Invoice Cockpit** tailored to Maya Lin's weekly Kestrel Studio billing workflow.",
    summaryText:
      "Your Friday Retainer & Invoice Cockpit is live with retainer burn tracking, hour logging, status filtering, and one-click invoice progression.",
    files: {
      "package.json": buildPackageJson("friday-retainer-invoice-cockpit"),
      "vite.config.ts": buildViteConfig(),
      "index.html": buildIndexHtml(title),
      "src/main.tsx": buildMainTsx(),
      "src/styles.css": buildSharedCss("#2563eb"),
      "src/App.tsx": appTsx,
    },
  };
}

function buildDesignReviewApp(): DemoAppBundle {
  const title = "Async Design Review & Sign-Off Portal";
  const appTsx = [
    'import { useState, type FormEvent } from "react";',
    "",
    'type ReviewStatus = "needs_review" | "changes_requested" | "approved";',
    "",
    "interface DesignDeliverable {",
    "  id: string;",
    "  client: string;",
    "  frameName: string;",
    "  status: ReviewStatus;",
    "  notes: string[];",
    "}",
    "",
    "const INITIAL_FRAMES: DesignDeliverable[] = [",
    '  { id: "dr-1", client: "Northstar AI", frameName: "Onboarding Flow v3", status: "needs_review", notes: ["Check mobile spacing on step 2"] },',
    '  { id: "dr-2", client: "Harbor Health", frameName: "Patient Intake Drawer", status: "changes_requested", notes: ["Increase badge contrast for WCAG AA"] },',
    '  { id: "dr-3", client: "Looma Labs", frameName: "Pricing Tier Matrix", status: "approved", notes: ["Signed off by VP Product"] },',
    "];",
    "",
    "export function App() {",
    "  const [items, setItems] = useState<DesignDeliverable[]>(INITIAL_FRAMES);",
    '  const [activeFilter, setActiveFilter] = useState<"all" | ReviewStatus>("all");',
    '  const [frameTitle, setFrameTitle] = useState("");',
    '  const [noteInput, setNoteInput] = useState("");',
    "",
    '  const approvedCount = items.filter((item) => item.status === "approved").length;',
    '  const visible = activeFilter === "all" ? items : items.filter((item) => item.status === activeFilter);',
    "",
    "  function addDeliverable(event: FormEvent) {",
    "    event.preventDefault();",
    "    const trimmed = frameTitle.trim();",
    "    if (!trimmed) return;",
    "    setItems((prev) => [",
    '      { id: `dr-${Date.now()}`, client: "Kestrel Client", frameName: trimmed, status: "needs_review", notes: noteInput.trim() ? [noteInput.trim()] : [] },',
    "      ...prev,",
    "    ]);",
    '    setFrameTitle("");',
    '    setNoteInput("");',
    "  }",
    "",
    "  function setStatus(id: string, status: ReviewStatus) {",
    "    setItems((prev) => prev.map((item) => (item.id === id ? { ...item, status } : item)));",
    "  }",
    "",
    "  return (",
    '    <main className="shell">',
    '      <header className="header">',
    "        <div>",
    '          <p className="eyebrow">Thursday Design Critique</p>',
    "          <h1>Async Design Review &amp; Sign-Off Portal</h1>",
    '          <p className="subtitle">Collect structured client approvals on Figma deliverables without scattered email threads.</p>',
    "        </div>",
    "      </header>",
    '      <section className="kpi-grid">',
    '        <div className="card"><div className="kpi-label">Deliverables</div><div className="kpi-value">{items.length}</div></div>',
    '        <div className="card"><div className="kpi-label">Approved</div><div className="kpi-value">{approvedCount}</div></div>',
    '        <div className="card"><div className="kpi-label">Awaiting Sign-Off</div><div className="kpi-value">{items.length - approvedCount}</div></div>',
    "      </section>",
    '      <form className="form" onSubmit={addDeliverable}>',
    '        <input className="input" placeholder="Deliverable or Figma frame name..." value={frameTitle} onChange={(e) => setFrameTitle(e.target.value)} />',
    '        <input className="input" placeholder="Initial critique note..." value={noteInput} onChange={(e) => setNoteInput(e.target.value)} />',
    '        <button className="btn" type="submit">Add Frame</button>',
    "      </form>",
    '      <div className="toolbar">',
    '        <div className="tabs">',
    '          {(["all", "needs_review", "changes_requested", "approved"] as const).map((tab) => (',
    '            <button key={tab} type="button" className={`tab ${activeFilter === tab ? "active" : ""}`} onClick={() => setActiveFilter(tab)}>{tab.replaceAll("_", " ")}</button>',
    "          ))}",
    "        </div>",
    "      </div>",
    '      <section className="list">',
    "        {visible.map((item) => (",
    '          <article className="row" key={item.id}>',
    "            <div>",
    '              <div className="row-title">{item.frameName} · {item.client}</div>',
    '              <div className="row-meta">{item.notes.join(" · ") || "No critique notes yet"}</div>',
    "            </div>",
    '            <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>',
    '              <span className={`pill ${item.status === "approved" ? "pill-ok" : "pill-warn"}`}>{item.status.replaceAll("_", " ")}</span>',
    '              <button className="btn-ghost" type="button" onClick={() => setStatus(item.id, "changes_requested")}>Request Changes</button>',
    '              <button className="btn" type="button" onClick={() => setStatus(item.id, "approved")}>Approve</button>',
    "            </div>",
    "          </article>",
    "        ))}",
    "      </section>",
    "    </main>",
    "  );",
    "}",
    "",
  ].join("\n");

  return {
    id: "design_review",
    title,
    introText:
      "I am creating the **Async Design Review & Sign-Off Portal** grounded in your Thursday Figma critique workflow.",
    summaryText:
      "Your Async Design Review & Sign-Off Portal is ready with status filters, critique notes, and one-click client approvals.",
    files: {
      "package.json": buildPackageJson("async-design-review-portal"),
      "vite.config.ts": buildViteConfig(),
      "index.html": buildIndexHtml(title),
      "src/main.tsx": buildMainTsx(),
      "src/styles.css": buildSharedCss("#7c3aed"),
      "src/App.tsx": appTsx,
    },
  };
}

function buildSprintPulseApp(): DemoAppBundle {
  const title = "Client Sprint Pulse & Standup Hub";
  const appTsx = [
    'import { useState, type FormEvent } from "react";',
    "",
    "interface StandupAction {",
    "  id: string;",
    "  account: string;",
    "  topic: string;",
    "  owner: string;",
    "  done: boolean;",
    "}",
    "",
    "const INITIAL_ACTIONS: StandupAction[] = [",
    '  { id: "sp-1", account: "Northstar AI", topic: "Finalize API usage dashboard prototype", owner: "Maya", done: false },',
    '  { id: "sp-2", account: "Harbor Health", topic: "Ship intake accessibility fixes to staging", owner: "Devon", done: true },',
    '  { id: "sp-3", account: "Looma Labs", topic: "Confirm Q2 billing tier copy before Friday", owner: "Priya", done: false },',
    "];",
    "",
    "export function App() {",
    "  const [actions, setActions] = useState<StandupAction[]>(INITIAL_ACTIONS);",
    '  const [account, setAccount] = useState("Northstar AI");',
    '  const [topic, setTopic] = useState("");',
    "",
    "  const completed = actions.filter((item) => item.done).length;",
    "",
    "  function handleAdd(event: FormEvent) {",
    "    event.preventDefault();",
    "    const trimmed = topic.trim();",
    "    if (!trimmed) return;",
    "    setActions((prev) => [",
    '      { id: `sp-${Date.now()}`, account, topic: trimmed, owner: "Maya", done: false },',
    "      ...prev,",
    "    ]);",
    '    setTopic("");',
    "  }",
    "",
    "  function toggleDone(id: string) {",
    "    setActions((prev) => prev.map((item) => (item.id === id ? { ...item, done: !item.done } : item)));",
    "  }",
    "",
    "  return (",
    '    <main className="shell">',
    '      <header className="header">',
    "        <div>",
    '          <p className="eyebrow">Monday Client Standups</p>',
    "          <h1>Client Sprint Pulse &amp; Standup Hub</h1>",
    '          <p className="subtitle">Keep all 3 active client accounts aligned on sprint goals, blockers, and follow-ups.</p>',
    "        </div>",
    "      </header>",
    '      <section className="kpi-grid">',
    '        <div className="card"><div className="kpi-label">Active Accounts</div><div className="kpi-value">3</div></div>',
    '        <div className="card"><div className="kpi-label">Open Standup Items</div><div className="kpi-value">{actions.length - completed}</div></div>',
    '        <div className="card"><div className="kpi-label">Completed This Sprint</div><div className="kpi-value">{completed}</div></div>',
    "      </section>",
    '      <form className="form" onSubmit={handleAdd}>',
    '        <input className="input" value={account} onChange={(e) => setAccount(e.target.value)} placeholder="Account name" />',
    '        <input className="input" value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="Add standup agenda item or blocker..." />',
    '        <button className="btn" type="submit">Add Agenda Item</button>',
    "      </form>",
    '      <section className="list">',
    "        {actions.map((item) => (",
    '          <article className="row" key={item.id}>',
    "            <div>",
    '              <div className="row-title" style={{ textDecoration: item.done ? "line-through" : "none" }}>{item.topic}</div>',
    '              <div className="row-meta">{item.account} · Owner: {item.owner}</div>',
    "            </div>",
    '            <button className={item.done ? "btn-ghost" : "btn"} type="button" onClick={() => toggleDone(item.id)}>',
    '              {item.done ? "Reopen" : "Mark Done"}',
    "            </button>",
    "          </article>",
    "        ))}",
    "      </section>",
    "    </main>",
    "  );",
    "}",
    "",
  ].join("\n");

  return {
    id: "sprint_pulse",
    title,
    introText:
      "I am building the **Client Sprint Pulse & Standup Hub** to streamline your recurring Monday client syncs.",
    summaryText:
      "Your Client Sprint Pulse & Standup Hub is live with multi-account agenda capture and instant sprint completion tracking.",
    files: {
      "package.json": buildPackageJson("client-sprint-pulse-hub"),
      "vite.config.ts": buildViteConfig(),
      "index.html": buildIndexHtml(title),
      "src/main.tsx": buildMainTsx(),
      "src/styles.css": buildSharedCss("#0d9488"),
      "src/App.tsx": appTsx,
    },
  };
}

function buildLaunchReadinessApp(): DemoAppBundle {
  const title = "Q2 Launch Readiness Checklist";
  const appTsx = [
    'import { useState, type FormEvent } from "react";',
    "",
    "interface LaunchCheck {",
    "  id: string;",
    "  category: string;",
    "  label: string;",
    "  ready: boolean;",
    "}",
    "",
    "const INITIAL_CHECKS: LaunchCheck[] = [",
    '  { id: "lc-1", category: "Database", label: "Apply Supabase RLS & schema migrations", ready: true },',
    '  { id: "lc-2", category: "QA", label: "Verify mobile responsive checkout & auth flow", ready: false },',
    '  { id: "lc-3", category: "Deploy", label: "Connect production domain & Vercel env vars", ready: false },',
    '  { id: "lc-4", category: "Comms", label: "Send launch notes to Northstar AI stakeholders", ready: true },',
    "];",
    "",
    "export function App() {",
    "  const [checks, setChecks] = useState<LaunchCheck[]>(INITIAL_CHECKS);",
    '  const [label, setLabel] = useState("");',
    '  const [category, setCategory] = useState("QA");',
    "",
    "  const readyCount = checks.filter((item) => item.ready).length;",
    "  const pct = checks.length === 0 ? 0 : Math.round((readyCount / checks.length) * 100);",
    "",
    "  function handleAdd(event: FormEvent) {",
    "    event.preventDefault();",
    "    const trimmed = label.trim();",
    "    if (!trimmed) return;",
    "    setChecks((prev) => [",
    "      { id: `lc-${Date.now()}`, category, label: trimmed, ready: false },",
    "      ...prev,",
    "    ]);",
    '    setLabel("");',
    "  }",
    "",
    "  function toggleCheck(id: string) {",
    "    setChecks((prev) => prev.map((item) => (item.id === id ? { ...item, ready: !item.ready } : item)));",
    "  }",
    "",
    "  return (",
    '    <main className="shell">',
    '      <header className="header">',
    "        <div>",
    '          <p className="eyebrow">Q2 Release Gate</p>',
    "          <h1>Q2 Launch Readiness Checklist</h1>",
    '          <p className="subtitle">Track engineering, QA, and client sign-off milestones before shipping to production.</p>',
    "        </div>",
    "      </header>",
    '      <section className="card" style={{ marginBottom: "18px" }}>',
    '        <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 600 }}>',
    "          <span>Release Readiness</span>",
    "          <span>{pct}% ({readyCount}/{checks.length})</span>",
    "        </div>",
    '        <div className="progress-track"><div className="progress-fill" style={{ width: `${pct}%` }} /></div>',
    "      </section>",
    '      <form className="form" onSubmit={handleAdd}>',
    '        <input className="input" value={category} onChange={(e) => setCategory(e.target.value)} placeholder="Track (QA, Deploy...)" />',
    '        <input className="input" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Add pre-launch check..." />',
    '        <button className="btn" type="submit">Add Gate</button>',
    "      </form>",
    '      <section className="list">',
    "        {checks.map((item) => (",
    '          <article className="row" key={item.id}>',
    "            <div>",
    '              <div className="row-title">{item.label}</div>',
    '              <div className="row-meta">{item.category}</div>',
    "            </div>",
    '            <button className={item.ready ? "btn-ghost" : "btn"} type="button" onClick={() => toggleCheck(item.id)}>',
    '              {item.ready ? "Signed Off" : "Sign Off"}',
    "            </button>",
    "          </article>",
    "        ))}",
    "      </section>",
    "    </main>",
    "  );",
    "}",
    "",
  ].join("\n");

  return {
    id: "launch_readiness",
    title,
    introText:
      "I am scaffolding the **Q2 Launch Readiness Checklist** aligned to your upcoming client release milestones.",
    summaryText:
      "Your Q2 Launch Readiness Checklist is live with live readiness percentage, custom release gates, and instant sign-off toggles.",
    files: {
      "package.json": buildPackageJson("q2-launch-readiness-checklist"),
      "vite.config.ts": buildViteConfig(),
      "index.html": buildIndexHtml(title),
      "src/main.tsx": buildMainTsx(),
      "src/styles.css": buildSharedCss("#059669"),
      "src/App.tsx": appTsx,
    },
  };
}

function deriveCustomTitle(prompt: string): string {
  const cleaned = prompt
    .replace(/^(please\s+)?(build|create|make|generate|scaffold|design)\s+(me\s+)?(a|an|the)?\s*/i, "")
    .replace(/[.?!]+$/, "")
    .trim();
  const clipped = cleaned.slice(0, 56).trim();
  if (clipped.length < 3) {
    return "Custom Interactive Workspace";
  }
  return clipped.charAt(0).toUpperCase() + clipped.slice(1);
}

function buildCustomPromptApp(prompt: string): DemoAppBundle {
  const title = deriveCustomTitle(prompt);
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40) || "custom-app";
  const safeTitleLiteral = JSON.stringify(title);
  const safePromptLiteral = JSON.stringify(prompt.slice(0, 140));

  const appTsx = [
    'import { useState, type FormEvent } from "react";',
    "",
    'type ItemPriority = "high" | "normal";',
    "",
    "interface WorkspaceItem {",
    "  id: string;",
    "  title: string;",
    "  priority: ItemPriority;",
    "  completed: boolean;",
    "}",
    "",
    `const APP_TITLE = ${safeTitleLiteral};`,
    `const PROMPT_SUMMARY = ${safePromptLiteral};`,
    "",
    "const SEED_ITEMS: WorkspaceItem[] = [",
    '  { id: "item-1", title: "Configure core workflow & primary views", priority: "high", completed: true },',
    '  { id: "item-2", title: "Capture live items and filter by status", priority: "high", completed: false },',
    '  { id: "item-3", title: "Connect Supabase database and deploy to Vercel", priority: "normal", completed: false },',
    "];",
    "",
    "export function App() {",
    "  const [items, setItems] = useState<WorkspaceItem[]>(SEED_ITEMS);",
    '  const [filter, setFilter] = useState<"all" | "open" | "done">("all");',
    '  const [draft, setDraft] = useState("");',
    '  const [priority, setPriority] = useState<ItemPriority>("high");',
    "",
    "  const completedCount = items.filter((item) => item.completed).length;",
    "  const visible = items.filter((item) => {",
    '    if (filter === "open") return !item.completed;',
    '    if (filter === "done") return item.completed;',
    "    return true;",
    "  });",
    "",
    "  function handleAdd(event: FormEvent) {",
    "    event.preventDefault();",
    "    const trimmed = draft.trim();",
    "    if (!trimmed) return;",
    "    setItems((prev) => [{ id: `item-${Date.now()}`, title: trimmed, priority, completed: false }, ...prev]);",
    '    setDraft("");',
    "  }",
    "",
    "  function toggleItem(id: string) {",
    "    setItems((prev) => prev.map((item) => (item.id === id ? { ...item, completed: !item.completed } : item)));",
    "  }",
    "",
    "  return (",
    '    <main className="shell">',
    '      <header className="header">',
    "        <div>",
    '          <p className="eyebrow">Bolt Vivari Cloud App</p>',
    "          <h1>{APP_TITLE}</h1>",
    '          <p className="subtitle">{PROMPT_SUMMARY}</p>',
    "        </div>",
    "      </header>",
    '      <section className="kpi-grid">',
    '        <div className="card"><div className="kpi-label">Total Items</div><div className="kpi-value">{items.length}</div></div>',
    '        <div className="card"><div className="kpi-label">Completed</div><div className="kpi-value">{completedCount}</div></div>',
    '        <div className="card"><div className="kpi-label">Open</div><div className="kpi-value">{items.length - completedCount}</div></div>',
    "      </section>",
    '      <form className="form" onSubmit={handleAdd}>',
    '        <input className="input" placeholder="Add a new item..." value={draft} onChange={(e) => setDraft(e.target.value)} />',
    '        <button className="btn-ghost" type="button" onClick={() => setPriority((p) => (p === "high" ? "normal" : "high"))}>Priority: {priority}</button>',
    '        <button className="btn" type="submit">Add Item</button>',
    "      </form>",
    '      <div className="toolbar">',
    '        <div className="tabs">',
    '          {(["all", "open", "done"] as const).map((tab) => (',
    '            <button key={tab} type="button" className={`tab ${filter === tab ? "active" : ""}`} onClick={() => setFilter(tab)}>{tab.toUpperCase()}</button>',
    "          ))}",
    "        </div>",
    "      </div>",
    '      <section className="list">',
    "        {visible.map((item) => (",
    '          <article className="row" key={item.id}>',
    "            <div>",
    '              <div className="row-title" style={{ textDecoration: item.completed ? "line-through" : "none" }}>{item.title}</div>',
    '              <div className="row-meta">Priority: {item.priority}</div>',
    "            </div>",
    '            <button className={item.completed ? "btn-ghost" : "btn"} type="button" onClick={() => toggleItem(item.id)}>',
    '              {item.completed ? "Undo" : "Complete"}',
    "            </button>",
    "          </article>",
    "        ))}",
    "      </section>",
    "    </main>",
    "  );",
    "}",
    "",
  ].join("\n");

  return {
    id: "custom_app",
    title,
    introText: `I am building **${title}** as a runnable React + Vite application inside your Vivari studio.`,
    summaryText: `**${title}** is ready in live preview. Ask for any design, data, or Supabase integration changes next.`,
    files: {
      "package.json": buildPackageJson(slug),
      "vite.config.ts": buildViteConfig(),
      "index.html": buildIndexHtml(title),
      "src/main.tsx": buildMainTsx(),
      "src/styles.css": buildSharedCss("#4f46e5"),
      "src/App.tsx": appTsx,
    },
  };
}

export function selectDemoAppBundle(prompt: string): DemoAppBundle {
  const lower = prompt.toLowerCase();
  if (/\b(invoice|retainer|billing|friday)\b/.test(lower)) {
    return buildInvoiceCockpitApp();
  }
  if (/\b(design review|figma|critique|feedback)\b/.test(lower)) {
    return buildDesignReviewApp();
  }
  if (/\b(standup|sprint|pulse|agenda|monday)\b/.test(lower)) {
    return buildSprintPulseApp();
  }
  if (/\b(launch|readiness|q2|release|checklist|qa)\b/.test(lower)) {
    return buildLaunchReadinessApp();
  }
  return buildCustomPromptApp(prompt);
}

export function buildDemoRepairPatch(input: {
  readonly errorTrace: string;
  readonly relevantFiles: Readonly<Record<string, string>>;
}): {
  readonly diagnosis: string;
  readonly patchedFiles: Readonly<Record<string, string>>;
  readonly shellCommand?: string;
} {
  const traceLower = input.errorTrace.toLowerCase();
  const patchedFiles: Record<string, string> = {};

  const pkgContent = input.relevantFiles["package.json"];
  if (pkgContent) {
    try {
      JSON.parse(pkgContent);
    } catch {
      patchedFiles["package.json"] = buildPackageJson("repaired-studio-app");
      return {
        diagnosis: "Repaired malformed JSON syntax in package.json.",
        patchedFiles,
        shellCommand: "npm install",
      };
    }
  }

  const missingImportMatch = /failed to resolve import\s+["']([^"']+)["']/i.exec(input.errorTrace);
  if (missingImportMatch && missingImportMatch[1]) {
    const missingSpec = missingImportMatch[1];
    for (const [filePath, content] of Object.entries(input.relevantFiles)) {
      if (content.includes(missingSpec)) {
        const cleaned = content
          .split("\n")
          .filter((line) => !line.includes(missingSpec))
          .join("\n");
        patchedFiles[filePath] = cleaned;
      }
    }
    if (Object.keys(patchedFiles).length > 0) {
      return {
        diagnosis: `Removed unresolved import "${missingSpec}" so Vite compiles cleanly.`,
        patchedFiles,
      };
    }
  }

  const appFileEntry = Object.entries(input.relevantFiles).find(
    ([filePath]) => filePath.endsWith("App.tsx") || filePath.endsWith("App.jsx"),
  );
  if (appFileEntry) {
    const [appPath, content] = appFileEntry;
    const withoutExplicitThrow = content.replace(
      /^\s*throw\s+new\s+Error\([^)]*\);\s*$/gm,
      "",
    );
    if (withoutExplicitThrow !== content) {
      patchedFiles[appPath] = withoutExplicitThrow;
      return {
        diagnosis: `Removed crashing top-level throw statement in ${appPath} so the app mounts cleanly.`,
        patchedFiles,
      };
    }
    if (
      traceLower.includes("syntaxerror") ||
      traceLower.includes("referenceerror") ||
      traceLower.includes("unexpected token") ||
      traceLower.includes("is not defined")
    ) {
      const safeBundle = buildCustomPromptApp("Recovered Studio Application");
      const safeApp = safeBundle.files["src/App.tsx"];
      if (safeApp) {
        patchedFiles[appPath] = safeApp;
        return {
          diagnosis: `Replaced broken runtime/syntax code in ${appPath} with a clean compiling React component.`,
          patchedFiles,
        };
      }
    }
  }

  const fallbackBundle = buildInvoiceCockpitApp();
  const fallbackApp = fallbackBundle.files["src/App.tsx"] ?? "";
  patchedFiles["src/App.tsx"] = fallbackApp;
  return {
    diagnosis: "Restored a clean compiling src/App.tsx to resolve the preview startup crash.",
    patchedFiles,
  };
}
