import "dotenv/config";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import cors from "cors";
import rateLimit from "express-rate-limit";
import Database from "better-sqlite3";
import { z } from "zod";

const departments = [
  { id: "artwork", name: "Art Walk" },
  { id: "thrift", name: "Thrift" },
  { id: "live-music", name: "Live Music" },
  { id: "simulation", name: "Simulation & VR" },
  { id: "food-court", name: "Food Court" },
  { id: "mime-puppet-show", name: "Mime & Puppet Show" },
  { id: "stage-show", name: "Stage Show" }
];
const departmentIds = new Set(departments.map((item) => item.id));
const questionKeys = ["overallExperience", "quality", "creativity", "engagement", "organisation"];
const allowedScores = new Set([2, 4, 6, 8, 10]);
const cookieName = "zephyr_feedback_admin";
const sessionDuration = 8 * 60 * 60 * 1000;

const databasePath = process.env.DB_PATH || path.join(process.cwd(), "data", "feedback.sqlite");
fs.mkdirSync(path.dirname(databasePath), { recursive: true });
const db = new Database(databasePath);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");
db.exec(`
  CREATE TABLE IF NOT EXISTS feedback_responses (
    id TEXT PRIMARY KEY,
    department TEXT NOT NULL,
    first_name TEXT NOT NULL,
    last_name TEXT NOT NULL,
    email TEXT NOT NULL,
    normalized_email TEXT NOT NULL,
    normalized_name TEXT NOT NULL,
    ratings_json TEXT NOT NULL,
    comments TEXT NOT NULL DEFAULT '',
    submitted_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS unique_feedback_email_per_department
    ON feedback_responses(department, normalized_email);
  CREATE UNIQUE INDEX IF NOT EXISTS unique_feedback_name_per_department
    ON feedback_responses(department, normalized_name);
  CREATE INDEX IF NOT EXISTS feedback_submitted_at_idx
    ON feedback_responses(submitted_at DESC);
  CREATE TABLE IF NOT EXISTS admin_sessions (
    id TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL,
    revoked_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS admin_sessions_expiry_idx
    ON admin_sessions(expires_at);
`);

const app = express();
app.set("trust proxy", 1);
const allowedOrigins = new Set(
  (process.env.ALLOWED_ORIGINS || "https://vedaanshberia-svg.github.io,http://localhost:5173")
    .split(",").map((value) => value.trim()).filter(Boolean)
);
app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.has(origin)) return callback(null, true);
    return callback(new Error("Origin is not allowed."));
  },
  credentials: true,
  methods: ["GET", "POST", "OPTIONS"],
  allowedHeaders: ["Content-Type"]
}));
app.use(express.json({ limit: "32kb" }));

const publicLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 30,
  standardHeaders: "draft-7", legacyHeaders: false,
  message: { error: "Too many attempts from this connection. Please try again later." }
});
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 8,
  standardHeaders: "draft-7", legacyHeaders: false,
  message: { error: "Too many sign-in attempts. Please try again later." }
});
const submissionSchema = z.object({
  department: z.string().min(1).max(60),
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  email: z.string().trim().email().max(254),
  ratings: z.record(z.number().int()),
  comments: z.string().max(2000).optional().default("")
});
const insertSubmission = db.prepare(
  "INSERT INTO feedback_responses (id, department, first_name, last_name, email, normalized_email, normalized_name, ratings_json, comments, submitted_at) " +
  "VALUES (@id, @department, @first_name, @last_name, @email, @normalized_email, @normalized_name, @ratings_json, @comments, @submitted_at)"
);

function cleanName(value) { return value.normalize("NFKC").trim().replace(/\s+/g, " "); }
function normalName(firstName, lastName) {
  return (cleanName(firstName) + " " + cleanName(lastName)).normalize("NFKC").toLocaleLowerCase("en");
}
function normalEmail(value) { return value.normalize("NFKC").trim().toLowerCase(); }
function constantTimeEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function createSessionToken() {
  const secret = process.env.ADMIN_SESSION_SECRET;
  if (!secret) throw new Error("Administrator session secret is not configured.");
  const expiresAt = Date.now() + sessionDuration;
  const sessionId = crypto.randomUUID();
  const payload = String(expiresAt) + "." + sessionId;
  const signature = crypto.createHmac("sha256", secret).update(payload).digest("hex");
  db.prepare("DELETE FROM admin_sessions WHERE expires_at <= ? OR revoked_at IS NOT NULL").run(Date.now());
  db.prepare("INSERT INTO admin_sessions (id, expires_at) VALUES (?, ?)").run(sessionId, expiresAt);
  return payload + "." + signature;
}
function readCookie(request, name) {
  for (const part of String(request.headers.cookie || "").split(";")) {
    const splitAt = part.indexOf("=");
    if (splitAt < 0 || part.slice(0, splitAt).trim() !== name) continue;
    try { return decodeURIComponent(part.slice(splitAt + 1).trim()); } catch { return ""; }
  }
  return "";
}
function isAuthenticated(request) {
  const secret = process.env.ADMIN_SESSION_SECRET;
  const token = readCookie(request, cookieName);
  if (!secret || !token) return false;
  const parts = token.split(".");
  if (parts.length !== 3 || !/^\d+$/.test(parts[0]) || Number(parts[0]) <= Date.now()) return false;
  const expected = crypto.createHmac("sha256", secret).update(parts[0] + "." + parts[1]).digest("hex");
  if (!constantTimeEqual(parts[2], expected)) return false;
  const session = db.prepare(
    "SELECT 1 FROM admin_sessions WHERE id = ? AND expires_at > ? AND revoked_at IS NULL"
  ).get(parts[1], Date.now());
  return Boolean(session);
}
function requireAdmin(request, response, next) {
  if (!isAuthenticated(request)) return response.status(401).json({ error: "Please sign in to view the administrator dashboard." });
  return next();
}
function toApiRow(row) {
  return {
    id: row.id, department: row.department, firstName: row.first_name,
    lastName: row.last_name, email: row.email, ratings: JSON.parse(row.ratings_json),
    comments: row.comments, submittedAt: row.submitted_at
  };
}
function csvCell(value) {
  let text = String(value ?? "");
  if (/^\s*[=+\-@]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

app.get("/api/health", (_request, response) => response.json({ ok: true, service: "zephyr-feedback-api" }));

app.post("/api/feedback", publicLimiter, (request, response) => {
  const parsed = submissionSchema.safeParse(request.body);
  if (!parsed.success) return response.status(400).json({ error: "Please complete the required fields and all five ratings." });
  const data = parsed.data;
  if (!departmentIds.has(data.department)) return response.status(400).json({ error: "Unknown feedback department." });
  const actualKeys = Object.keys(data.ratings).sort();
  const expectedKeys = [...questionKeys].sort();
  if (actualKeys.length !== expectedKeys.length || actualKeys.some((key, index) => key !== expectedKeys[index])) {
    return response.status(400).json({ error: "All five required rating questions must be answered." });
  }
  if (Object.values(data.ratings).some((value) => !allowedScores.has(value))) {
    return response.status(400).json({ error: "Please select a valid emoji rating for every question." });
  }

  const firstName = cleanName(data.firstName);
  const lastName = cleanName(data.lastName);
  const email = normalEmail(data.email);
  const normalizedName = normalName(firstName, lastName);
  const collision = db.prepare(
    "SELECT 1 FROM feedback_responses WHERE department = ? AND (normalized_email = ? OR normalized_name = ?) LIMIT 1"
  ).get(data.department, email, normalizedName);
  if (collision) return response.status(409).json({ error: "Feedback Already Submitted. Thank you for sharing your feedback!" });

  const submission = {
    id: crypto.randomUUID(), department: data.department, first_name: firstName,
    last_name: lastName, email, normalized_email: email, normalized_name: normalizedName,
    ratings_json: JSON.stringify(data.ratings), comments: data.comments.trim(),
    submitted_at: new Date().toISOString()
  };
  try {
    insertSubmission.run(submission);
    return response.status(201).json({ ok: true, submissionId: submission.id, submittedAt: submission.submitted_at });
  } catch (error) {
    if (error && error.code === "SQLITE_CONSTRAINT_UNIQUE") {
      return response.status(409).json({ error: "Feedback Already Submitted. Thank you for sharing your feedback!" });
    }
    console.error("Feedback save failed:", error instanceof Error ? error.message : "Unknown database error");
    return response.status(500).json({ error: "We could not save your feedback. Please try again." });
  }
});

app.post("/api/admin/login", loginLimiter, (request, response) => {
  const expectedPassword = process.env.ADMIN_PASSWORD;
  if (!expectedPassword || !process.env.ADMIN_SESSION_SECRET) {
    return response.status(503).json({ error: "Administrator sign-in has not been configured by the deployment owner." });
  }
  const suppliedPassword = typeof request.body?.password === "string" ? request.body.password : "";
  if (!constantTimeEqual(suppliedPassword, expectedPassword)) return response.status(401).json({ error: "The password is incorrect." });
  response.cookie(cookieName, createSessionToken(), {
    httpOnly: true, secure: process.env.NODE_ENV === "production",
    sameSite: "strict", maxAge: sessionDuration, path: "/"
  });
  return response.json({ ok: true });
});
app.get("/api/admin/session", (request, response) => response.json({ authenticated: isAuthenticated(request) }));
app.post("/api/admin/logout", (request, response) => {
  if (isAuthenticated(request)) {
    const token = readCookie(request, cookieName);
    const parts = token.split(".");
    db.prepare("UPDATE admin_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
      .run(Date.now(), parts[1]);
  }
  response.clearCookie(cookieName, {
    httpOnly: true, secure: process.env.NODE_ENV === "production",
    sameSite: "strict", path: "/"
  });
  return response.json({ ok: true });
});

app.get("/api/admin/stats", requireAdmin, (_request, response) => {
  const data = db.prepare("SELECT department, ratings_json FROM feedback_responses").all();
  const summaries = departments.map((department) => {
    const rows = data.filter((row) => row.department === department.id);
    const sums = Object.fromEntries(questionKeys.map((key) => [key, 0]));
    const counts = Object.fromEntries(questionKeys.map((key) => [key, 0]));
    for (const row of rows) {
      let ratings = {};
      try { ratings = JSON.parse(row.ratings_json); } catch { ratings = {}; }
      for (const key of questionKeys) {
        if (typeof ratings[key] === "number") { sums[key] += ratings[key]; counts[key] += 1; }
      }
    }
    const averages = Object.fromEntries(questionKeys.map((key) => [
      key, counts[key] ? Math.round((sums[key] / counts[key]) * 10) / 10 : null
    ]));
    return { id: department.id, name: department.name, count: rows.length, averages };
  });
  return response.json({ total: data.length, departments: summaries });
});

app.get("/api/admin/responses", requireAdmin, (request, response) => {
  const department = typeof request.query.department === "string" ? request.query.department : "all";
  if (department !== "all" && !departmentIds.has(department)) {
    return response.status(400).json({ error: "Unknown department filter." });
  }

  const requestedLimit = Number(request.query.limit || 50);
  const limit = Number.isFinite(requestedLimit) ? Math.min(200, Math.max(1, Math.floor(requestedLimit))) : 50;
  const requestedOffset = Number(request.query.offset || 0);
  const offset = Number.isFinite(requestedOffset) ? Math.min(100000000, Math.max(0, Math.floor(requestedOffset))) : 0;
  const search = typeof request.query.q === "string" ? request.query.q.trim().slice(0, 160) : "";

  const clauses = [];
  const params = [];
  if (department !== "all") {
    clauses.push("department = ?");
    params.push(department);
  }
  if (search) {
    clauses.push("(instr(lower(first_name), lower(?)) > 0 OR instr(lower(last_name), lower(?)) > 0 OR instr(lower(email), lower(?)) > 0 OR instr(lower(comments), lower(?)) > 0 OR instr(lower(id), lower(?)) > 0)");
    params.push(search, search, search, search, search);
  }
  const whereSql = clauses.length ? " WHERE " + clauses.join(" AND ") : "";
  const totalRow = db.prepare("SELECT COUNT(*) AS total FROM feedback_responses" + whereSql).get(...params);
  const total = Number(totalRow?.total || 0);
  const results = db.prepare(
    "SELECT * FROM feedback_responses" + whereSql + " ORDER BY submitted_at DESC, id DESC LIMIT ? OFFSET ?"
  ).all(...params, limit, offset);

  return response.json({
    responses: results.map(toApiRow),
    total,
    offset,
    limit,
    hasMore: offset + results.length < total
  });
});

app.get("/api/admin/export", requireAdmin, (request, response) => {
  const department = typeof request.query.department === "string" ? request.query.department : "all";
  if (department !== "all" && !departmentIds.has(department)) {
    return response.status(400).json({ error: "Unknown department export." });
  }
  const data = department === "all"
    ? db.prepare("SELECT * FROM feedback_responses ORDER BY submitted_at DESC, id DESC").all()
    : db.prepare("SELECT * FROM feedback_responses WHERE department = ? ORDER BY submitted_at DESC, id DESC").all(department);
  const headers = ["Submission ID", "Department", "First Name", "Last Name", "Email", "Submitted At (UTC)", ...questionKeys, "Additional Comments"];
  const lines = [headers.map(csvCell).join(",")];
  for (const row of data) {
    const ratings = JSON.parse(row.ratings_json);
    lines.push([
      row.id, departments.find((item) => item.id === row.department)?.name || row.department,
      row.first_name, row.last_name, row.email, row.submitted_at,
      ...questionKeys.map((key) => ratings[key] ?? ""), row.comments
    ].map(csvCell).join(","));
  }
  response.setHeader("Content-Type", "text/csv; charset=utf-8");
  response.setHeader("Content-Disposition", "attachment; filename=zephyr-feedback-" + department + "-export.csv");
  return response.send("\uFEFF" + lines.join("\r\n"));
});

const clientDirectory = path.join(process.cwd(), "dist");
if (fs.existsSync(clientDirectory)) {
  app.use(express.static(clientDirectory, { index: false }));
  app.get("*", (request, response) => {
    if (request.path.startsWith("/api/")) return response.status(404).json({ error: "API endpoint not found." });
    return response.sendFile(path.join(clientDirectory, "index.html"));
  });
}
app.use((error, _request, response, _next) => {
  console.error("Request rejected:", error instanceof Error ? error.message : "Unknown error");
  if (response.headersSent) return;
  return response.status(400).json({ error: "This request could not be processed." });
});

const port = Number(process.env.PORT || 3000);
app.listen(port, "0.0.0.0", () => console.log("Zephyr Feedback API and Admin listening on port " + port));