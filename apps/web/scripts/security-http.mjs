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
