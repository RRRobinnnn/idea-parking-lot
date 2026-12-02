import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import worker from "../worker.js";

const origin = "https://parking.example";
const password = "此密码仅用于临时-test";
const schema = readFileSync(new URL("../schema.sql", import.meta.url), "utf8")
  + "\n" + readFileSync(new URL("../migrations/0001_trash.sql", import.meta.url), "utf8");

// D1's bind/first/all/run/batch surface backed by a real SQLite file.
function d1(sqlite) {
  function prepared(sql, parameters = []) {
    const query = sqlite.prepare(sql);
    return {
      bind: (...values) => prepared(sql, values),
      first: () => query.get(...parameters) || null,
      all: () => ({ results: query.all(...parameters) }),
      run: () => ({ meta: query.run(...parameters) }),
    };
  }
  return {
    prepare: prepared,
    batch(statements) {
      sqlite.exec("BEGIN");
      try {
        const result = statements.map(statement => statement.all());
        sqlite.exec("COMMIT");
        return result;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

test("D1 worker preserves privacy, retries, edits, review and login across independent clients", async t => {
  const temp = mkdtempSync(join(tmpdir(), "parking-cloud-test-"));
  t.after(() => rmSync(temp, { recursive: true }));
  const file = join(temp, "cloud.sqlite3");
  let sqlite = new DatabaseSync(file);
  t.after(() => sqlite.close());
  sqlite.exec(schema);
  const env = { DB: d1(sqlite), ASSETS: { fetch: () => new Response("asset") } };
  async function call(method, path, data, cookie = "", extra = {}) {
    const req = new Request(origin + path, {
      method, headers: { "Content-Type": "application/json", Cookie: cookie, ...extra },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    });
    const reply = await worker.fetch(req, env);
    return { status: reply.status, body: await reply.json(), header: reply.headers.get("Set-Cookie") || "" };
  }
  async function signup(email) {
    const result = await call("POST", "/api/register", { email, password });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    assert.match(result.header, /^__Host-parking_session=/);
    for (const flag of ["; Secure", "; HttpOnly", "; SameSite=Strict", "; Path=/"]) assert.ok(result.header.includes(flag));
    assert.match(result.body.user.accountKey, /^[0-9a-f]{32}$/);
    return { id: result.body.user.id, accountKey: result.body.user.accountKey, cookie: result.header.split(";")[0] };
  }
  assert.equal(await (await worker.fetch(new Request(origin), env)).text(), "asset");
  assert.deepEqual((await call("GET", "/api/session")).body, { authorized: false, user: null });
  assert.equal((await call("GET", "/api/ideas")).status, 401);
  assert.equal((await worker.fetch(new Request("http://parking.example/api/session"), env)).status, 403);
  assert.equal((await call("POST", "/api/register", { email: "a@example.test", password }, "", { Origin: "https://other.example" })).status, 403);
  const a = await signup("a@example.test");
  const b = await signup("b@example.test");
  assert.notEqual(a.accountKey, b.accountKey);
  assert.equal((await call("GET", "/api/session", undefined, a.cookie)).body.user.accountKey, a.accountKey);
  const otherDB = new DatabaseSync(":memory:");
  try {
    otherDB.exec(schema);
    env.DB = d1(otherDB);
    const another = await signup("a@example.test");
    assert.equal(another.id, a.id);
    assert.notEqual(another.accountKey, a.accountKey);
    const stale = { "X-Parking-User": String(a.id), "X-Parking-Account": a.accountKey };
    assert.equal((await call("POST", "/api/ideas", { idea:"private draft" }, another.cookie, stale)).status, 403);
    assert.deepEqual((await call("GET", "/api/ideas", undefined, another.cookie)).body.ideas, []);
  } finally {
    env.DB = d1(sqlite);
    otherDB.close();
  }
  for (const action of ["models", "run", "transcribe"]) {
    assert.equal((await call("POST", "/api/local-ai/"+action, {}, a.cookie)).status, 404);
  }
  assert.deepEqual((await call("GET", "/api/ideas", undefined, a.cookie)).body, { ideas: [] });
  assert.equal((await call("POST", "/api/register", { email: "a@example.test", password })).status, 409);
  assert.equal((await call("POST", "/api/login", { email: "a@example.test", password: "incorrect-long-password" })).status, 401);
  const draft = { idea: "  草稿  ", requestId: "same", tags: [" research ", "research"] };
  const [first, retry] = await Promise.all([call("POST", "/api/ideas", draft, a.cookie), call("POST", "/api/ideas", draft, a.cookie)]);
  assert.deepEqual([first.status, retry.status].sort(), [200, 201]);
  assert.equal(first.body.requestId, draft.requestId);
  assert.deepEqual(first.body, retry.body);
  const id = first.body.id;
  assert.deepEqual(first.body.tags, ["research"]);
  assert.equal(first.body.original, draft.idea);
  assert.equal(first.body.idea, "草稿");
  const other = await call("POST", "/api/ideas", { ...draft, idea: "其他账号" }, b.cookie);
  assert.equal(other.status, 201);
  assert.notEqual(other.body.id, id);
  const item = "/api/ideas/" + id;
  assert.equal((await call("PATCH", item, { version: 1, idea: "wrong" }, b.cookie)).status, 404);
  assert.equal((await call("PATCH", item, { version: 1, original: "rewrite" }, a.cookie)).status, 400);
  assert.equal((await call("PATCH", item, { version: 1, status: "active" }, a.cookie, { "X-Parking-User": String(b.id) })).status, 403);
  const patch = { version: 1, reviewedAt: true, notes: "延伸问题", status: "active", archived: true };
  const updated = await call("PATCH", item, patch, a.cookie, { "X-Parking-User": String(a.id) });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.version, 2);
  assert.equal(updated.body.archived, true);
  assert.equal(updated.body.original, draft.idea);
  assert.equal(updated.body.notes, patch.notes);
  assert.match(updated.body.reviewedAt, /Z$/);
  assert.deepEqual((await call("PATCH", item, patch, a.cookie)).body.current, updated.body);
  assert.equal((await call("POST", "/api/ideas", { idea: "x", tags: ["x".repeat(41)] }, a.cookie)).status, 400);
  sqlite.close();
  sqlite = new DatabaseSync(file);
  env.DB = d1(sqlite);
  assert.deepEqual((await call("GET", "/api/ideas", undefined, a.cookie)).body.ideas, [updated.body]);
  assert.deepEqual((await call("GET", "/api/ideas", undefined, b.cookie)).body.ideas, [other.body]);
  assert.equal(updated.body.deleted, false);
  const trash = {version: updated.body.version, deleted: true};
  assert.equal((await call("PATCH", item, trash, b.cookie)).status, 404);
  assert.equal((await call("PATCH", item, {...trash, deleted: 1}, a.cookie)).status, 400);
  const removed = await call("PATCH", item, trash, a.cookie);
  assert.equal(removed.status, 200);
  assert.equal(removed.body.deleted, true);
  assert.equal((await call("PATCH", item, trash, a.cookie)).status, 409);
  assert.deepEqual((await call("GET", "/api/ideas", undefined, a.cookie)).body.ideas, [removed.body]);
  assert.deepEqual((await call("POST", "/api/ideas", draft, a.cookie)).body, removed.body);
  const restored = await call("PATCH", item, {version: removed.body.version, deleted: false}, a.cookie);
  assert.equal(restored.status, 200);
  assert.deepEqual(restored.body, {...updated.body, version: updated.body.version + 2, updatedAt: restored.body.updatedAt});
  const login = await call("POST", "/api/login", { email: "A@example.test", password }, a.cookie);
  assert.equal(login.status, 200);
  assert.equal(login.body.user.accountKey, a.accountKey);
  assert.equal((await call("GET", "/api/ideas", undefined, a.cookie)).status, 401);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM sessions WHERE tokenHash=?").get(login.header.split(";")[0].split("=")[1]).n, 0);
  assert.equal((await call("POST", "/api/logout", {}, login.header.split(";")[0])).status, 200);
  assert.equal((await call("GET", "/api/ideas", undefined, login.header.split(";")[0])).status, 401);
  sqlite.exec("UPDATE sessions SET expires=0");
  assert.equal((await call("GET", "/api/ideas", undefined, b.cookie)).status, 401);
  sqlite.exec("UPDATE auth_limits SET attempts=12 WHERE key LIKE 'login-email-%'");
  assert.equal((await call("POST", "/api/login", { email: "a@example.test", password })).status, 429);
});
