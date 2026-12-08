import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";

type Department = { id: string; name: string; count: number; averages: Record<string, number | null> };
type Stats = { total: number; departments: Department[] };
type FeedbackRow = {
  id: string; department: string; firstName: string; lastName: string; email: string;
  ratings: Record<string, number>; comments: string; submittedAt: string;
};
const QUESTIONS = [
  ["overallExperience", "Overall"],
  ["quality", "Quality"],
  ["creativity", "Creativity"],
  ["engagement", "Engagement"],
  ["organisation", "Organisation"]
] as const;
const EMOJIS: Record<number, string> = { 2: "😞", 4: "😐", 6: "🙂", 8: "😄", 10: "🤩" };

async function api<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...options,
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...(options?.headers || {}) }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data as T;
}
function submittedAt(value: string) {
  return new Date(value).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short"
  });
}
function score(value: number | undefined) {
  return value ? EMOJIS[value] + " " + value + "/10" : "—";
}

export default function AdminApp() {
  const [authenticated, setAuthenticated] = useState(false);
  const [checking, setChecking] = useState(true);
  const [password, setPassword] = useState("");
  const [loginError, setLoginError] = useState("");
  const [busy, setBusy] = useState(false);
  const [stats, setStats] = useState<Stats>({ total: 0, departments: [] });
  const [rows, setRows] = useState<FeedbackRow[]>([]);
  const [department, setDepartment] = useState("all");
  const [search, setSearch] = useState("");
  const [loadError, setLoadError] = useState("");

  const load = useCallback(async (departmentFilter: string) => {
    setLoadError("");
    try {
      const [nextStats, nextRows] = await Promise.all([
        api<Stats>("/api/admin/stats"),
        api<{ responses: FeedbackRow[] }>("/api/admin/responses?department=" + encodeURIComponent(departmentFilter) + "&limit=2000")
      ]);
      setStats(nextStats);
      setRows(nextRows.responses);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not load feedback.";
      setLoadError(message);
      if (message.toLowerCase().includes("sign in")) setAuthenticated(false);
    }
  }, []);

  useEffect(() => {
    api<{ authenticated: boolean }>("/api/admin/session")
      .then((result) => setAuthenticated(result.authenticated))
      .catch(() => setAuthenticated(false))
      .finally(() => setChecking(false));
  }, []);

  useEffect(() => {
    if (authenticated) void load(department);
  }, [authenticated, department, load]);

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setLoginError("");
    try {
      await api("/api/admin/login", { method: "POST", body: JSON.stringify({ password }) });
      setPassword("");
      setAuthenticated(true);
    } catch (error) {
      setLoginError(error instanceof Error ? error.message : "Sign-in failed.");
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    await api("/api/admin/logout", { method: "POST", body: "{}" }).catch(() => undefined);
    setAuthenticated(false);
    setRows([]);
    setStats({ total: 0, departments: [] });
  }

  const visibleRows = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return rows;
    return rows.filter((row) =>
      [row.firstName, row.lastName, row.email, row.department, row.comments, row.id]
        .join(" ").toLowerCase().includes(term)
    );
  }, [rows, search]);

  if (checking) return <main className="loading-screen"><div className="loader" /><p>Opening the Zephyr control room…</p></main>;

  if (!authenticated) {
    return (
      <main className="login-shell">
        <div className="orb orb-a" /><div className="orb orb-b" />
        <section className="login-card">
          <div className="brand-mark">Z</div>
          <p className="eyebrow login-eyebrow">SANSKRITI THE GURUKUL · ZEPHYR 2026–2027</p>
          <h1>Feedback<br /><span>Control Room</span></h1>
          <p className="login-copy">A private view of feedback from all seven Zephyr departments.</p>
          <form onSubmit={login}>
            <label htmlFor="admin-password">Administrator password</label>
            <input id="admin-password" type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" required />
            {loginError && <p className="login-error" role="alert">{loginError}</p>}
            <button className="login-button" type="submit" disabled={busy}>{busy ? "Signing in…" : "Enter dashboard"} <span>→</span></button>
          </form>
          <p className="login-foot">Authorised organisers only</p>
        </section>
      </main>
    );
  }

  const maxCount = Math.max(1, ...stats.departments.map((item) => item.count));

  return (
    <main className="dashboard-shell">
      <header className="dashboard-header">
        <a className="admin-brand" href="#"><span className="brand-mark">Z</span><span><strong>ZEPHYR</strong><small>FEEDBACK ADMIN</small></span></a>
        <div className="header-actions"><span className="secure-label"><i /> PRIVATE DASHBOARD</span><button className="logout-button" onClick={logout}>Sign out</button></div>
      </header>
      <section className="dashboard-hero">
        <div><p className="eyebrow">ZEPHYR 2026–2027 · CENTRAL OVERVIEW</p><h1>Every voice,<br /><span>in one place.</span></h1><p>Review submissions and rating trends across all seven departments.</p></div>
        <div className="hero-total"><span>TOTAL SUBMISSIONS</span><strong>{stats.total.toLocaleString("en-IN")}</strong><small>Across all departments</small></div>
      </section>
      {loadError && <div className="load-error" role="alert">{loadError}</div>}
      <section className="section-block">
        <div className="section-heading"><div><p className="eyebrow">DEPARTMENT PULSE</p><h2>Feedback by department</h2></div><button className="refresh-button" onClick={() => void load(department)}>↻ Refresh</button></div>
        <div className="department-grid">
          {stats.departments.map((item) => (
            <button className={"department-card" + (department === item.id ? " active" : "")} key={item.id} onClick={() => setDepartment(department === item.id ? "all" : item.id)}>
              <span className="department-card-top"><strong>{item.name}</strong><small>{item.count} responses</small></span>
              <span className="bar-track"><span style={{ width: ((item.count / maxCount) * 100) + "%" }} /></span>
              <span className="department-average">{item.averages.overallExperience == null ? "No ratings yet" : "Overall average " + item.averages.overallExperience.toFixed(1) + "/10"}</span>
            </button>
          ))}
        </div>
      </section>
      <section className="section-block response-section">
        <div className="section-heading"><div><p className="eyebrow">RESPONSE REGISTER</p><h2>Submitted feedback</h2><p className="section-subtitle">Personal details and comments are visible only after administrator sign-in.</p></div><a className="export-button" href="/api/admin/export">↓ Export CSV</a></div>
        <div className="toolbar">
          <label className="filter-control"><span>Department</span><select value={department} onChange={(event) => setDepartment(event.target.value)}><option value="all">All departments</option>{stats.departments.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
          <label className="search-control"><span>Search records</span><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Name, email, comment, ID…" /></label>
          <span className="result-count">{visibleRows.length} shown</span>
        </div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Submitted (IST)</th><th>Name</th><th>Email</th><th>Department</th>{QUESTIONS.map((item) => <th key={item[0]}>{item[1]}</th>)}<th>Comments</th><th>Submission ID</th></tr></thead>
            <tbody>
              {visibleRows.map((row) => (
                <tr key={row.id}>
                  <td className="date-cell">{submittedAt(row.submittedAt)}</td>
                  <td><strong>{row.firstName} {row.lastName}</strong></td>
                  <td>{row.email}</td>
                  <td><span className="department-pill">{stats.departments.find((item) => item.id === row.department)?.name || row.department}</span></td>
                  {QUESTIONS.map((item) => <td className="score-cell" key={item[0]}>{score(row.ratings[item[0]])}</td>)}
                  <td className="comment-cell">{row.comments || "—"}</td>
                  <td className="id-cell" title={row.id}>{row.id.slice(0, 8)}</td>
                </tr>
              ))}
              {visibleRows.length === 0 && <tr><td colSpan={11} className="empty-cell">No feedback submissions match this view.</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="table-note">Showing up to 2,000 most recent submissions. All seven departments write to the same central database.</p>
      </section>
      <footer className="dashboard-footer">Sanskriti The Gurukul <span>✦</span> Zephyr 2026–2027 Feedback Administration</footer>
    </main>
  );
}