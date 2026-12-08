import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";

async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  await new Promise((resolve) => server.close(resolve));
  return port;
}
async function waitForHealth(url, child, getOutput) {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (child.exitCode !== null) throw new Error("API process exited early: " + getOutput());
    try {
      const response = await fetch(url + "/api/health");
      if (response.ok) return;
    } catch { /* service is still starting */ }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("API did not become healthy: " + getOutput());
}
async function request(url, method, body, cookie) {
  return fetch(url, {
    method,
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(cookie ? { Cookie: cookie } : {})
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}

const temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "zephyr-feedback-test-"));
const port = await freePort();
const baseUrl = "http://127.0.0.1:" + port;
let output = "";
const child = spawn(process.execPath, ["server/index.js"], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    NODE_ENV: "test",
    PORT: String(port),
    DB_PATH: path.join(temporaryDirectory, "feedback.sqlite"),
    ADMIN_PASSWORD: "test-only-strong-password",
    ADMIN_SESSION_SECRET: "test-only-session-secret-with-enough-entropy",
    ALLOWED_ORIGINS: "http://localhost:5173"
  },
  stdio: ["ignore", "pipe", "pipe"]
});
child.stdout.on("data", (chunk) => { output += chunk.toString(); });
child.stderr.on("data", (chunk) => { output += chunk.toString(); });

try {
  await waitForHealth(baseUrl, child, () => output);
  const ratings = {
    overallExperience: 10,
    quality: 8,
    creativity: 8,
    engagement: 10,
    organisation: 6
  };

  const first = await request(baseUrl + "/api/feedback", "POST", {
    department: "artwork",
    firstName: "Aarav",
    lastName: "Shah",
    email: "Aarav.Shah@example.com",
    ratings,
    comments: "Beautiful artwork."
  });
  assert.equal(first.status, 201, "first feedback should be saved");
  const saved = await first.json();
  assert.ok(saved.submissionId, "saved feedback should have a unique ID");
  assert.ok(saved.submittedAt, "saved feedback should have a timestamp");

  const duplicateEmail = await request(baseUrl + "/api/feedback", "POST", {
    department: "artwork",
    firstName: "Different",
    lastName: "Visitor",
    email: "aarav.shah@EXAMPLE.com",
    ratings
  });
  assert.equal(duplicateEmail.status, 409, "the same email must be blocked in the same department");

  const duplicateName = await request(baseUrl + "/api/feedback", "POST", {
    department: "artwork",
    firstName: "  AARAV ",
    lastName: " shah ",
    email: "another.address@example.com",
    ratings
  });
  assert.equal(duplicateName.status, 409, "the same normalised full name must be blocked with another email");

  const otherDepartment = await request(baseUrl + "/api/feedback", "POST", {
    department: "thrift",
    firstName: "Aarav",
    lastName: "Shah",
    email: "aarav.shah@example.com",
    ratings
  });
  assert.equal(otherDepartment.status, 201, "the same person may submit to a different department");

  const concurrentPayload = {
    department: "live-music",
    firstName: "Mira",
    lastName: "Kapoor",
    email: "mira.kapoor@example.com",
    ratings
  };
  const concurrentResults = await Promise.all([
    request(baseUrl + "/api/feedback", "POST", concurrentPayload),
    request(baseUrl + "/api/feedback", "POST", concurrentPayload)
  ]);
  const concurrentStatuses = concurrentResults.map((result) => result.status).sort();
  assert.deepEqual(concurrentStatuses, [201, 409], "only one concurrent duplicate submission may be accepted");

  const incomplete = await request(baseUrl + "/api/feedback", "POST", {
    department: "stage-show",
    firstName: "Test",
    lastName: "Visitor",
    email: "test@example.com",
    ratings: { overallExperience: 10, quality: 8 }
  });
  assert.equal(incomplete.status, 400, "all five rating keys must be present");

  const anonymousRead = await request(baseUrl + "/api/admin/responses", "GET");
  assert.equal(anonymousRead.status, 401, "admin responses must be private");

  const wrongLogin = await request(baseUrl + "/api/admin/login", "POST", { password: "incorrect" });
  assert.equal(wrongLogin.status, 401, "incorrect admin password must be rejected");

  const goodLogin = await request(baseUrl + "/api/admin/login", "POST", { password: "test-only-strong-password" });
  assert.equal(goodLogin.status, 200, "valid admin password should sign in");
  const setCookie = goodLogin.headers.get("set-cookie");
  assert.ok(setCookie, "successful login should set an admin session cookie");
  const cookie = setCookie.split(";")[0];

  const statsResponse = await request(baseUrl + "/api/admin/stats", "GET", undefined, cookie);
  assert.equal(statsResponse.status, 200, "signed-in admin should read dashboard statistics");
  const stats = await statsResponse.json();
  assert.equal(stats.total, 3, "statistics should count all three accepted submissions");
  assert.equal(stats.departments.length, 7, "dashboard should list all seven departments");

  const responsesResponse = await request(baseUrl + "/api/admin/responses?department=all", "GET", undefined, cookie);
  assert.equal(responsesResponse.status, 200, "signed-in admin should read feedback records");
  const rows = await responsesResponse.json();
  assert.equal(rows.responses.length, 3, "response list should include all accepted submissions");
  assert.equal(rows.total, 3, "response endpoint should report the complete matching total");

  const firstPageResponse = await request(baseUrl + "/api/admin/responses?department=all&limit=1&offset=0", "GET", undefined, cookie);
  const firstPage = await firstPageResponse.json();
  assert.equal(firstPage.responses.length, 1, "the response endpoint should support page-sized results");
  assert.equal(firstPage.offset, 0, "the first page should report its offset");
  assert.equal(firstPage.hasMore, true, "the first page should report that more records exist");

  const secondPageResponse = await request(baseUrl + "/api/admin/responses?department=all&limit=1&offset=1", "GET", undefined, cookie);
  const secondPage = await secondPageResponse.json();
  assert.equal(secondPage.responses.length, 1, "the next page should return the next record");
  assert.notEqual(secondPage.responses[0].id, firstPage.responses[0].id, "pages should not repeat the same record");

  const filteredResponse = await request(baseUrl + "/api/admin/responses?department=thrift&q=aarav", "GET", undefined, cookie);
  const filtered = await filteredResponse.json();
  assert.equal(filtered.total, 1, "department tabs should filter the complete dataset");
  assert.equal(filtered.responses[0].department, "thrift", "filtered results should belong to the selected department");

  const csvResponse = await request(baseUrl + "/api/admin/export", "GET", undefined, cookie);
  assert.equal(csvResponse.status, 200, "signed-in admin should export CSV");
  const csv = await csvResponse.text();
  assert.ok(csv.includes("Submission ID"), "CSV should include the submission ID column");
  assert.ok(csv.includes("aarav.shah@example.com"), "CSV should include the normalised saved attendee email");

  const thriftCsvResponse = await request(baseUrl + "/api/admin/export?department=thrift", "GET", undefined, cookie);
  assert.equal(thriftCsvResponse.status, 200, "the selected department should be exportable on its own");
  const thriftCsv = await thriftCsvResponse.text();
  assert.ok(thriftCsv.includes("aarav.shah@example.com"), "department CSV should include its own records");
  assert.ok(!thriftCsv.includes("Beautiful artwork."), "department CSV should exclude other departments");

  const logout = await request(baseUrl + "/api/admin/logout", "POST", {}, cookie);
  assert.equal(logout.status, 200, "logout should succeed");
  const afterLogout = await request(baseUrl + "/api/admin/responses", "GET", undefined, cookie);
  assert.equal(afterLogout.status, 401, "logout should invalidate the admin session");

  console.log("PASS: health endpoint");
  console.log("PASS: accepted submission includes ID and timestamp");
  console.log("PASS: duplicate email blocked within a department");
  console.log("PASS: duplicate normalised first/last name blocked within a department");
  console.log("PASS: same person can submit once to another department");
  console.log("PASS: concurrent duplicate submissions allow exactly one winner");
  console.log("PASS: incomplete rating set rejected");
  console.log("PASS: admin routes require authentication");
  console.log("PASS: admin login, statistics, and department summaries");
  console.log("PASS: server-side response paging, stable order, and totals");
  console.log("PASS: department tab filtering and search");
  console.log("PASS: all-department and department-specific CSV exports");
  console.log("PASS: logout revokes administrator sessions");
} finally {
  child.kill("SIGTERM");
  await new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    child.once("exit", resolve);
    setTimeout(resolve, 3000);
  });
  await fs.rm(temporaryDirectory, { recursive: true, force: true });
}