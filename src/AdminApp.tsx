import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";

type Department = { id: string; name: string; count: number; averages: Record<string, number | null> };
type Stats = { total: number; departments: Department[] };
type FeedbackRow = {
  id: string;
  department: string;
  firstName: string;
  lastName: string;
  email: string;
  ratings: Record<string, number>;
  comments: string;
  submittedAt: string;
};
type ResponsePage = { responses: FeedbackRow[]; total: number; offset: number; limit: number; hasMore: boolean };

const PAGE_SIZE = 50;
const DEPARTMENT_TABS = [
  { id: "all", label: "All Departments", short: "All" },
  { id: "artwork", label: "Artwork / Art Walk", short: "Artwork" },
  { id: "thrift", label: "Thrift", short: "Thrift" },
  { id: "live-music", label: "Live Music", short: "Live Music" },
  { id: "simulation", label: "Simulation & VR", short: "Simulation" },
  { id: "food-court", label: "Food Court / Food Stalls", short: "Food Stalls" },
  { id: "mime-puppet-show", label: "Mime & Puppet Show", short: "Mime & Puppet" },
  { id: "stage-show", label: "Stage Show", short: "Stage Show" }
] as const;

const QUESTIONS = [
  { id: "overallExperience", label: "Overall Experience", full: "Overall experience" },
  { id: "quality", label: "Quality", full: "Quality of the experience" },
  { id: "creativity", label: "Creativity", full: "Creativity and presentation" },
  { id: "engagement", label: "Engagement", full: "Engagement and enjoyment" },
  { id: "organisation", label: "Organisation", full: "Organisation and visitor experience" }
] as const;
const EMOJIS: Record<number, string> = { 2: "😞", 4: "😐", 6: "🙂", 8: "😄", 10: "🤩" };

async function api<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...options,
    cache: "no-store",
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
  return value ? (EMOJIS[value] || "•") + " " + value + "/10" : "—";
}
function averageFor(departments: Department[], key: string): number | null {
  const matching = departments.filter((item) => item.count > 0 && typeof item.averages[key] === "number");
  const count = matching.reduce((sum, item) => sum + item.count, 0);
  if (!count) return null;
  const weighted = matching.reduce((sum, item) => sum + (item.averages[key] || 0) * item.count, 0);
  return weighted / count;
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
  const [page, setPage] = useState(0);
  const [filteredTotal, setFilteredTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loadingRows, setLoadingRows] = useState(false);
  const [loadError, setLoadError] = useState("");

  const load = useCallback(async (departmentFilter: string, pageIndex: number, searchTerm: string) => {
    setLoadingRows(true);
    setLoadError("");
    try {
      const [nextStats, nextPage] = await Promise.all([
        api<Stats>("/api/admin/stats"),
        api<ResponsePage>(
          "/api/admin/responses?department=" + encodeURIComponent(departmentFilter) +
          "&limit=" + PAGE_SIZE +
          "&offset=" + (pageIndex * PAGE_SIZE) +
          "&q=" + encodeURIComponent(searchTerm.trim())
        )
      ]);
      setStats(nextStats);
      setRows(nextPage.responses);
      setFilteredTotal(nextPage.total);
      setHasMore(nextPage.hasMore);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not load feedback.";
      setLoadError(message);
      if (message.toLowerCase().includes("sign in")) setAuthenticated(false);
    } finally {
      setLoadingRows(false);
    }
  }, []);

  useEffect(() => {
    api<{ authenticated: boolean }>("/api/admin/session")
      .then((result) => setAuthenticated(result.authenticated))
      .catch(() => setAuthenticated(false))
      .finally(() => setChecking(false));
  }, []);

  useEffect(() => {
    if (authenticated) void load(department, page, search);
  }, [authenticated, department, page, search, load]);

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
    setFilteredTotal(0);
  }

  function selectDepartment(nextDepartment: string) {
    setDepartment(nextDepartment);
    setPage(0);
    setSearch("");
  }

  const selectedDepartment = DEPARTMENT_TABS.find((item) => item.id === department);
  const activeDepartments = useMemo(
    () => department === "all" ? stats.departments : stats.departments.filter((item) => item.id === department),
    [department, stats.departments]
  );
  const activeCount = department === "all"
    ? stats.total
    : (stats.departments.find((item) => item.id === department)?.count || 0);
  const overallAverage = useMemo(() => {
    const averages = QUESTIONS.map((question) => averageFor(activeDepartments, question.id))
      .filter((value): value is number => value !== null);
    if (!averages.length) return null;
    return averages.reduce((sum, value) => sum + value, 0) / averages.length;
  }, [activeDepartments]);

  const pageCount = Math.max(1, Math.ceil(filteredTotal / PAGE_SIZE));
  const firstVisible = filteredTotal === 0 ? 0 : page * PAGE_SIZE + 1;
  const lastVisible = Math.min((page + 1) * PAGE_SIZE, filteredTotal);
  const exportUrl = "/api/admin/export?department=" + encodeURIComponent(department);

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

  return (
    <main className="dashboard-shell">
      <header className="dashboard-header">
        <a className="admin-brand" href="#"><span className="brand-mark">Z</span><span><strong>ZEPHYR</strong><small>FEEDBACK ADMIN</small></span></a>
        <div className="header-actions"><span className="secure-label"><i /> PRIVATE DASHBOARD</span><button className="logout-button" onClick={logout}>Sign out</button></div>
      </header>

      <section className="dashboard-hero">
        <div>
          <p className="eyebrow">ZEPHYR 2026–2027 · CENTRAL OVERVIEW</p>
          <h1>Every voice,<br /><span>in one place.</span></h1>
          <p>Every department. Every response. Every rating and comment.</p>
        </div>
        <div className="hero-total">
          <span>TOTAL SUBMISSIONS</span>
          <strong>{stats.total.toLocaleString("en-IN")}</strong>
          <small>Across all seven departments</small>
        </div>
      </section>

      {loadError && <div className="load-error" role="alert">{loadError}</div>}

      <section className="department-section">
        <div className="section-heading">
          <div><p className="eyebrow">DEPARTMENT NAVIGATION</p><h2>Choose a feedback tab</h2></div>
          <button className="refresh-button" onClick={() => void load(department, page, search)} disabled={loadingRows}>↻ Refresh</button>
        </div>
        <nav className="department-tabs" aria-label="Feedback department tabs">
          {DEPARTMENT_TABS.map((item) => {
            const count = item.id === "all"
              ? stats.total
              : (stats.departments.find((entry) => entry.id === item.id)?.count || 0);
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={department === item.id}
                className={"department-tab" + (department === item.id ? " active" : "")}
                onClick={() => selectDepartment(item.id)}
              >
                <span>{item.label}</span>
                <b>{count.toLocaleString("en-IN")}</b>
              </button>
            );
          })}
        </nav>
      </section>

      <section className="section-block response-section">
        <div className="section-heading response-heading">
          <div>
            <p className="eyebrow">COMPLETE RESPONSE REGISTER</p>
            <h2>{selectedDepartment?.label || "All Departments"}</h2>
            <p className="section-subtitle">
              {activeCount.toLocaleString("en-IN")} total submissions in this tab · all five ratings and every submitted detail are available below.
            </p>
          </div>
          <a className="export-button" href={exportUrl}>↓ Export {department === "all" ? "All" : "This Tab"} to CSV</a>
        </div>

        <div className="summary-grid">
          <article className="summary-card total-card">
            <span>SUBMISSIONS</span>
            <strong>{activeCount.toLocaleString("en-IN")}</strong>
            <small>{department === "all" ? "All departments combined" : selectedDepartment?.label}</small>
          </article>
          <article className="summary-card">
            <span>OVERALL AVERAGE</span>
            <strong>{overallAverage === null ? "—" : overallAverage.toFixed(1) + "/10"}</strong>
            <small>Across all five rating questions</small>
          </article>
          {QUESTIONS.map((question) => {
            const value = averageFor(activeDepartments, question.id);
            return (
              <article className="summary-card rating-summary" key={question.id} title={question.full}>
                <span>{question.label.toUpperCase()}</span>
                <strong>{value === null ? "—" : value.toFixed(1) + "/10"}</strong>
                <small>{question.full}</small>
              </article>
            );
          })}
        </div>

        <div className="toolbar">
          <label className="search-control">
            <span>Search this tab</span>
            <input
              value={search}
              onChange={(event) => { setSearch(event.target.value); setPage(0); }}
              placeholder="Search name, email, comments, ID…"
            />
          </label>
          <span className="result-count">
            {filteredTotal.toLocaleString("en-IN")} matching {filteredTotal === 1 ? "submission" : "submissions"}
          </span>
        </div>

        <div className="table-wrap" aria-busy={loadingRows}>
          <table>
            <thead>
              <tr>
                <th>Submitted (IST)</th>
                <th>First Name</th>
                <th>Last Name</th>
                <th>Email Address</th>
                {department === "all" && <th>Department</th>}
                {QUESTIONS.map((question) => <th key={question.id} title={question.full}>{question.label}</th>)}
                <th>Additional Comments</th>
                <th>Full Submission ID</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td className="date-cell">{submittedAt(row.submittedAt)}</td>
                  <td className="person-cell">{row.firstName}</td>
                  <td className="person-cell">{row.lastName}</td>
                  <td className="email-cell">{row.email}</td>
                  {department === "all" && (
                    <td><span className="department-pill">{stats.departments.find((item) => item.id === row.department)?.name || row.department}</span></td>
                  )}
                  {QUESTIONS.map((question) => (
                    <td className="score-cell" key={question.id} title={question.full}>{score(row.ratings[question.id])}</td>
                  ))}
                  <td className="comment-cell">{row.comments || "—"}</td>
                  <td className="id-cell"><code title={row.id}>{row.id}</code></td>
                </tr>
              ))}
              {!loadingRows && rows.length === 0 && (
                <tr><td colSpan={department === "all" ? 12 : 11} className="empty-cell">
                  {search.trim() ? "No submissions match this search in this tab." : "No feedback has been submitted for this department yet."}
                </td></tr>
              )}
              {loadingRows && (
                <tr><td colSpan={department === "all" ? 13 : 12} className="empty-cell">Loading complete response details…</td></tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="pagination-bar">
          <span className="page-description">
            {filteredTotal === 0 ? "No records to display" : "Showing " + firstVisible.toLocaleString("en-IN") + "–" + lastVisible.toLocaleString("en-IN") + " of " + filteredTotal.toLocaleString("en-IN")}
          </span>
          <div className="pagination-controls">
            <button type="button" className="page-button" onClick={() => setPage((value) => Math.max(0, value - 1))} disabled={page === 0 || loadingRows}>← Previous</button>
            <span className="page-number">Page {page + 1} of {pageCount.toLocaleString("en-IN")}</span>
            <button type="button" className="page-button" onClick={() => setPage((value) => value + 1)} disabled={!hasMore || loadingRows}>Next →</button>
          </div>
        </div>
        <p className="table-note">All submissions are retained in the central database. Use the tabs to isolate a department, search within it, move through every page, or export the full tab to CSV.</p>
      </section>

      <footer className="dashboard-footer">Sanskriti The Gurukul <span>✦</span> Zephyr 2026–2027 Feedback Administration</footer>
    </main>
  );
}