const fields = "id,requestId,idea,original,source,nextStep,notes,tags,status,archived,deleted,reviewedAt,version,createdAt,updatedAt";
const textFields = ["idea", "source", "nextStep", "notes"];
const cookieName = "__Host-parking_session";
const lifetime = 30 * 86400;
const passwordRounds = 100000; // Workers Web Crypto limits PBKDF2 to 100,000 iterations per derivation.
const encoder = new TextEncoder();

class Problem extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.body = { error: message, ...extra };
  }
}

function json(body, status = 200, token) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY", "Cross-Origin-Resource-Policy": "same-origin",
  };
  if (token !== undefined) {
    headers["Set-Cookie"] = cookieName + "=" + token + "; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=" + (token ? lifetime : 0);
  }
  return new Response(JSON.stringify(body), { status, headers });
}

const session = user => ({ authorized: !!user, user: user ? { id: user.id, email: user.email, accountKey: user.accountKey } : null });
const record = row => ({ ...row, archived: !!row.archived, deleted: !!row.deleted, tags: JSON.parse(row.tags) });
const hex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
const digest = async value => hex(await crypto.subtle.digest("SHA-256", encoder.encode(value)));

function randomHex(length) {
  return hex(crypto.getRandomValues(new Uint8Array(length)));
}

async function derive(password, salt, rounds) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bytes = Uint8Array.from(salt.match(/../g), x => Number.parseInt(x, 16));
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", iterations: rounds, salt: bytes }, key, 256));
}

function equalHash(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function readBody(request) {
  if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json")
    throw new Problem(415, "请求必须使用 JSON。");
  if (Number(request.headers.get("Content-Length")) > 1000000) throw new Problem(413, "请求大小超出范围。");
  if (!request.body) throw new Problem(400, "请求格式有误。");
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 1000000) {
        await reader.cancel();
        throw new Problem(413, "请求大小超出范围。");
      }
      text += decoder.decode(value, { stream: true });
    }
    const data = JSON.parse(text + decoder.decode());
    if (!data || Array.isArray(data) || typeof data !== "object") throw Error();
    return data;
  } catch (error) {
    if (error instanceof Problem) throw error;
    throw new Problem(400, "请求格式有误。");
  } finally {
    reader.releaseLock();
  }
}

function isText(value, limit) {
  return typeof value === "string" && !/[\uD800-\uDFFF]/u.test(value) && [...value].length <= limit;
}

async function checkRate(db, email, ip, action, now) {
  const limits = [
    [action + "-peer-" + await digest(ip), 120, 900],
    [action + "-email-" + await digest(email), 12, 600],
  ];
  const statements = [db.prepare("DELETE FROM auth_limits WHERE untilAt<=?").bind(now)];
  for (const [key, , duration] of limits) {
    statements.push(db.prepare("INSERT INTO auth_limits(key,untilAt,attempts) VALUES(?,?,1) ON CONFLICT(key) DO UPDATE SET attempts=attempts+1 RETURNING attempts").bind(key, now + duration));
  }
  const result = await db.batch(statements);
  if (limits.some(([, limit], i) => result[i + 1].results[0].attempts > limit))
    throw new Problem(429, "尝试过于频繁，请稍后再试。");
}

async function authenticate(db, data, action, oldHash, ip) {
  const { email: address, password } = data;
  if (Object.keys(data).length !== 2 || !isText(address, 254) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address.trim()))
    throw new Problem(400, "请输入有效的邮箱。");
  if (!isText(password, 128) || [...password].length < 10) throw new Problem(400, "密码长度需为 10 至 128 个字符。");
  const email = address.trim().toLowerCase();
  const now = Math.floor(Date.now() / 1000);
  await checkRate(db, email, ip, action, now);
  const token = randomHex(32);
  const hash = await digest(token);
  const cleanup = db.prepare("DELETE FROM sessions WHERE expires<=?").bind(now);
  let user;
  if (action === "register") {
    const salt = randomHex(16);
    const verifier = await derive(password, salt, passwordRounds);
    const statements = [
      cleanup,
      db.prepare("INSERT INTO users(email,salt,verifier,rounds,accountKey) VALUES(?,?,?,?,?) ON CONFLICT(email) DO NOTHING RETURNING id,email,accountKey")
        .bind(email, salt, verifier, passwordRounds, randomHex(16)),
      db.prepare("INSERT INTO sessions(tokenHash,userId,expires) SELECT ?,id,? FROM users WHERE email=? AND salt=?")
        .bind(hash, now + lifetime, email, salt),
    ];
    if (oldHash) statements.push(db.prepare("DELETE FROM sessions WHERE tokenHash=? AND EXISTS(SELECT 1 FROM sessions WHERE tokenHash=?)").bind(oldHash, hash));
    const result = await db.batch(statements);
    user = result[1].results[0];
    if (!user) throw new Problem(409, "此邮箱已注册，请登录。");
  } else {
    user = await db.prepare("SELECT * FROM users WHERE email=?").bind(email).first();
    const candidate = await derive(password, user?.salt ?? "00".repeat(16), user?.rounds ?? passwordRounds);
    if (!user || !equalHash(candidate, user.verifier)) throw new Problem(401, "邮箱或密码有误。");
    const statements = [cleanup, db.prepare("INSERT INTO sessions VALUES(?,?,?)").bind(hash, user.id, now + lifetime)];
    if (oldHash) statements.push(db.prepare("DELETE FROM sessions WHERE tokenHash=?").bind(oldHash));
    await db.batch(statements);
  }
  return json(session(user), action === "register" ? 201 : 200, token);
}

function validateIdea(data, creating, now) {
  const allowed = [...textFields, "tags", "status", "archived", "reviewedAt", ...(creating ? ["original", "requestId"] : ["version", "deleted"])];
  if (Object.keys(data).some(key => !allowed.includes(key))) throw new Problem(400, "请求包含未知字段，原文只可在创建时写入。");
  if (creating && !Object.hasOwn(data, "original")) data.original = data.idea;
  for (const field of [...textFields, "original"]) {
    if (Object.hasOwn(data, field) && !isText(data[field], 20000)) throw new Problem(400, "每个文本字段最多可写 20000 个字符。");
  }
  if ("idea" in data) data.idea = data.idea.trim();
  if ((creating || "idea" in data) && !data.idea) throw new Problem(400, "请写下一句话再保存。");
  if ("archived" in data) {
    if (typeof data.archived !== "boolean") throw new Problem(400, "归档状态有误。");
    data.archived = Number(data.archived);
  }
  if ("deleted" in data) {
    if (typeof data.deleted !== "boolean") throw new Problem(400, "回收站状态有误。");
    data.deleted = Number(data.deleted);
  }
  if ("status" in data && !["parked", "active", "done"].includes(data.status)) throw new Problem(400, "进度状态有误。");
  if ("tags" in data) {
    if (!Array.isArray(data.tags) || data.tags.length > 16 || data.tags.some(t => typeof t !== "string" || !t.trim() || !isText(t.trim(), 40)))
      throw new Problem(400, "最多可添加 16 个标签，每个标签限 1 至 40 个字符。");
    data.tags = JSON.stringify([...new Set(data.tags.map(t => t.trim()))]);
  }
  if ("reviewedAt" in data) {
    if (data.reviewedAt === true) data.reviewedAt = now;
    else if (data.reviewedAt !== null) {
      const stamp = data.reviewedAt;
      if (!isText(stamp, 40) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:\d{2})$/.test(stamp) || !Number.isFinite(Date.parse(stamp)))
        throw new Problem(400, "回顾时间需要包含时区。");
      data.reviewedAt = new Date(stamp).toISOString();
    }
  }
  if ("requestId" in data && (typeof data.requestId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(data.requestId)))
    throw new Problem(400, "请求标识无效。");
}

async function saveIdea(db, owner, id, data) {
  const now = new Date().toISOString();
  validateIdea(data, id === null, now);
  if (id === null) {
    Object.assign(data, { ownerId: owner, createdAt: now, updatedAt: now });
    const columns = Object.keys(data);
    const sql = "INSERT INTO ideas (" + columns.join(",") + ") VALUES (" + columns.map(() => "?").join(",")
      + ") ON CONFLICT(ownerId,requestId) DO NOTHING RETURNING " + fields;
    const saved = await db.prepare(sql).bind(...Object.values(data)).first();
    if (saved) return json(record(saved), 201);
    const previous = await db.prepare("SELECT " + fields + " FROM ideas WHERE ownerId=? AND requestId=?").bind(owner, data.requestId).first();
    return json(record(previous));
  }
  const version = data.version;
  delete data.version;
  if (!Number.isSafeInteger(version) || version < 1 || Object.keys(data).length === 0) throw new Problem(400, "请提供修改内容及有效版本。");
  const assignments = Object.keys(data).map(key => key + "=?").join(",");
  const sql = "UPDATE ideas SET " + assignments + ",updatedAt=?,version=version+1 WHERE id=? AND ownerId=? AND version=? RETURNING " + fields;
  const saved = await db.prepare(sql).bind(...Object.values(data), now, id, owner, version).first();
  if (saved) return json(record(saved));
  const current = await db.prepare("SELECT " + fields + " FROM ideas WHERE id=? AND ownerId=?").bind(id, owner).first();
  if (!current) throw new Problem(404, "找不到这条灵感。");
  throw new Problem(409, "另一端已修改这条灵感。", { current: record(current) });
}

async function api(request, env, url) {
  const origin = env.PARKING_PUBLIC_ORIGIN || url.origin;
  if (url.protocol !== "https:" || url.origin !== origin || request.headers.get("Sec-Fetch-Site") === "cross-site" ||
      (request.headers.has("Origin") && request.headers.get("Origin") !== origin))
    throw new Problem(403, "请从本站操作。");
  const db = env.DB.withSession ? env.DB.withSession("first-primary") : env.DB;
  const token = request.headers.get("Cookie")?.match(/(?:^|;\s*)__Host-parking_session=([a-f0-9]{64})(?:;|$)/)?.[1];
  const tokenHash = token ? await digest(token) : null;
  const user = tokenHash ? await db.prepare("SELECT users.id,email,accountKey FROM sessions JOIN users ON users.id=userId WHERE tokenHash=? AND expires>?")
    .bind(tokenHash, Math.floor(Date.now() / 1000)).first() : null;
  const path = url.pathname;
  if (path.startsWith("/api/local-ai/")) throw new Problem(404, "找不到此操作。");
  const expected = request.headers.get("X-Parking-User");
  const expectedKey = request.headers.get("X-Parking-Account");
  if ((expected !== null && (!user || String(user.id) !== expected)) ||
      (expectedKey !== null && (!user || user.accountKey !== expectedKey)))
    throw new Problem(403, "当前登录账号已切换，请刷新。");
  if (request.method === "GET" && path === "/api/session") return json(session(user));
  const write = ["POST", "PATCH"].includes(request.method);
  const data = write ? await readBody(request) : {};
  if (request.method === "POST" && ["/api/register", "/api/login"].includes(path))
    return authenticate(db, data, path.slice(5), tokenHash, request.headers.get("CF-Connecting-IP") || "edge");
  if (request.method === "POST" && path === "/api/logout") {
    if (tokenHash) await db.prepare("DELETE FROM sessions WHERE tokenHash=?").bind(tokenHash).run();
    return json(session(null), 200, "");
  }
  if (!user) throw new Problem(401, "请先登录。");
  if (path === "/api/ideas" && request.method === "GET") {
    const rows = await db.prepare("SELECT " + fields + " FROM ideas WHERE ownerId=? ORDER BY id DESC").bind(user.id).all();
    return json({ ideas: rows.results.map(record) });
  }
  const match = request.method === "PATCH" && path.match(/^\/api\/ideas\/([1-9][0-9]{0,15})$/);
  if (match || (path === "/api/ideas" && request.method === "POST")) return saveIdea(db, user.id, match ? Number(match[1]) : null, data);
  throw new Problem(404, "找不到此操作。");
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    try {
      return await api(request, env, url);
    } catch (error) {
      if (error instanceof Problem) return json(error.body, error.status);
      return json({ error: "存储暂时不可用，请稍后重试。" }, 503);
    }
  },
};
