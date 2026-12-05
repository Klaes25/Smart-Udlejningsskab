// Run inside the disposable network namespace created by security-check.sh.
import assert from "node:assert/strict";
import { networkInterfaces } from "node:os";
const origin = "http://127.0.0.1:3000";
assert.ok(Object.values(networkInterfaces()).flat().every(address => address.internal));
const request = (path, options) => fetch(origin + path, { redirect: "manual", ...options });
for (let i = 0; ; i++) {
  try { await request("/login"); break; } catch (error) {
    if (i === 45) throw error;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
}
async function expectRedirect(response, destination) {
  if (response.status === 307) {
    assert.equal(new URL(response.headers.get("location"), origin).pathname, destination);
    return;
  }
  // After a loading boundary has streamed, Next sends a browser meta redirect.
  assert.equal(response.status, 200);
  const html = await response.text();
  const tags = html.match(/<meta\b[^>]+>/gi) ?? [];
  const refresh = tags.find(tag => /http-equiv="refresh"/i.test(tag));
  assert.ok(refresh?.includes(`url=${destination}"`), "expected a browser redirect to the authorized destination");
  assert.ok(!html.includes("legacy@example.test") && !html.includes("reader@example.test"));
}
for (const path of ["/admin", "/admin/brugere"]) {
  await expectRedirect(await request(path), "/login");
}
const page = await request("/login");
const policy = page.headers.get("content-security-policy") ?? "";
const nonce = policy.match(/script-src 'nonce-([^']+)'/)?.[1];
assert.ok(nonce && !policy.includes("'unsafe-inline'") && !policy.includes("'unsafe-eval'"));
const html = await page.text();
const scripts = [...html.matchAll(/<script\b([^>]*)>/g)];
assert.ok(scripts.length && scripts.every(([, attrs]) => attrs.includes(`nonce="${nonce}"`)));
assert.ok((await request("/login")).headers.get("content-security-policy") !== policy);
assert.equal(page.headers.get("x-frame-options"), "DENY");
assert.equal(page.headers.get("x-content-type-options"), "nosniff");
assert.ok(page.headers.get("permissions-policy")?.includes("camera=()"));
assert.equal(page.headers.get("access-control-allow-origin"), null);
assert.equal((await request("/api/auth/sign-in/email")).status, 405);
const login = async (email, password) => request("/api/auth/sign-in/email", {
  method: "POST", headers: { origin, "Content-Type": "application/json" },
  body: JSON.stringify({ email, password }),
});
const admin = await login("legacy@example.test", process.env.TEST_ADMIN_PASSWORD);
assert.equal(admin.status, 204);
assert.equal(await admin.text(), "");
const cookies = admin.headers.getSetCookie();
const tokenCookie = cookies.find(c => c.includes("session_token="));
assert.ok(tokenCookie && /HttpOnly/i.test(tokenCookie) && /SameSite=Lax/i.test(tokenCookie));
const headers = { cookie: tokenCookie.split(";")[0] };
const users = await request("/admin/brugere", { headers });
assert.equal(users.status, 200);
assert.match(users.headers.get("cache-control") ?? "", /no-store/);
const table = await users.text();
assert.ok(table.includes("&lt;audit-text&gt;") && !table.includes("<audit-text>"));
const logout = await request("/api/auth/sign-out", { method: "POST", headers: { ...headers, origin } });
assert.equal(logout.status, 204);
await expectRedirect(await request("/admin", { headers }), "/login");
const reader = await login("reader@example.test", process.env.TEST_BORROWER_PASSWORD);
assert.equal(reader.status, 204);
const readerCookie = reader.headers.getSetCookie().find(c => c.includes("session_token="));
assert.ok(readerCookie);
const restricted = await request("/admin/brugere", { headers: { cookie: readerCookie.split(";")[0] } });
await expectRedirect(restricted, "/bruger");
const unknown = await login("absent@example.test", process.env.TEST_BORROWER_PASSWORD);
const incorrect = await login("legacy@example.test", process.env.TEST_BORROWER_PASSWORD);
assert.equal(incorrect.status, 401);
assert.equal(unknown.status, incorrect.status);
assert.ok(await incorrect.text() === "" && await unknown.text() === "");
console.log("HTTP OK: admin redirects, nonce, private responses, escaped profile, login, logout and session revocation");

const rfidPage = "/admin/brugere/00000000-0000-4000-8000-000000000002/brik";
await expectRedirect(await request(rfidPage), "/login");
await expectRedirect(await request(rfidPage, { headers: { cookie: readerCookie.split(";")[0] } }), "/bruger");

const station = "enroller-01";
const sessionId = process.env.TEST_RFID_SESSION;
const stationHeaders = { Authorization: `Bearer ${process.env.TEST_RFID_TOKEN}` };
const pendingPath = `/api/rfid/stations/${station}/pending`;
assert.equal((await request(pendingPath)).status, 401);
assert.equal((await request(pendingPath, { headers: { Authorization: `Bearer ${"0".repeat(43)}` } })).status, 401);
assert.equal((await request("/api/rfid/stations/enroller-02/pending", { headers: stationHeaders })).status, 403);
const pending = await request(pendingPath, { headers: stationHeaders });
assert.equal(pending.status, 200);
assert.match(pending.headers.get("cache-control") ?? "", /private, no-store/);
const job = await pending.json();
const now = Math.floor(Date.now() / 1000);
assert.ok(Number.isInteger(job.expires_at) && job.expires_at > now && job.expires_at <= now + 60);
assert.deepEqual(job, {
  status: "pending", station_id: station, session_id: sessionId,
  user_label: "Valgt bruger", expires_at: job.expires_at,
});

const scan = { station_id: station, session_id: sessionId, scan_id: "a".repeat(32), uid: "04:00:AB:CD" };
const submit = (body, idempotencyKey = body.scan_id) =>
  request(`/api/rfid/enrollment-sessions/${body.session_id}/scan`, {
    method: "POST",
    headers: { ...stationHeaders, "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
    body: JSON.stringify(body),
  });
assert.equal((await submit(scan, "wrong")).status, 400);
const linked = await submit(scan);
assert.equal(linked.status, 200);
assert.match(linked.headers.get("cache-control") ?? "", /private, no-store/);
assert.deepEqual(await linked.json(), { ...scan, status: "linked" });
assert.deepEqual(await (await submit(scan)).json(), { ...scan, status: "linked" });
const conflict = await submit({ ...scan, uid: "10:20:30:40" });
assert.equal(conflict.status, 409);
assert.equal(await conflict.text(), "");
const finished = { ...scan, scan_id: "b".repeat(32) };
const completed = await submit(finished);
assert.equal(completed.status, 409);
assert.deepEqual(await completed.json(), { ...finished, status: "rejected", final: true, reason: "session_completed" });
const expiredScan = { ...scan, session_id: process.env.TEST_RFID_EXPIRED, scan_id: "c".repeat(32) };
const expired = await submit(expiredScan);
assert.equal(expired.status, 410);
assert.deepEqual(await expired.json(), { ...expiredScan, status: "rejected", final: true, reason: "session_expired" });
const idle = await request(pendingPath, { headers: stationHeaders });
assert.equal(idle.status, 204);
assert.equal(await idle.text(), "");
console.log("RFID HTTP OK: administrator page, station isolation, job, linked replay and final rejections");
