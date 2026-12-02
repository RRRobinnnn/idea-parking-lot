// Requires Python 3, playwright-core and Chromium. Run: node --test tests/capture-retry.test.cjs
// Set PLAYWRIGHT_CHANNEL=chrome to use an installed Chrome, or PYTHON to select Python 3.
const test = require("node:test");
const assert = require("node:assert/strict");
const {spawn} = require("node:child_process");
const {once} = require("node:events");
const {mkdtemp, rm} = require("node:fs/promises");
const {tmpdir} = require("node:os");
const path = require("node:path");
const {createInterface} = require("node:readline");
const {chromium} = require("playwright-core");

test("a lost create response can be retried without losing edits", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "parking-retry-"));
  const python = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
  const server = spawn(python, ["-B", path.resolve(__dirname, "../server.py"), "--host", "127.0.0.1", "--port", "0", "--data-dir", dir],
    {stdio:["ignore","pipe","inherit"], env:{...process.env, PARKING_PUBLIC_ORIGIN:""}});
  const stopped = once(server, "close");
  const lines = createInterface({input:server.stdout});
  let browser;
  try {
    const [line] = await Promise.race([once(lines, "line"), stopped.then(() => {throw Error("Test server did not start");})]);
    const match = /^Idea Parking Lot: (http:\/\/127\.0\.0\.1:\d+)\/$/.exec(line);
    assert.ok(match, "Expected the fresh loopback server");
    const base = match[1];
    browser = await chromium.launch({channel:process.env.PLAYWRIGHT_CHANNEL});
    for (const conflict of [false, true]) await t.test(conflict ? "keeps the conflicting draft" : "applies the edited draft once", async () => {
      const ctx = await browser.newContext({serviceWorkers:"block"});
      try {
        const reg = await ctx.request.post(base + "/api/register", {headers:{Origin:base},
          data:{email:(conflict ? "conflict" : "retry") + "@example.test", password:"Temporary-test-12"}});
        assert.equal(reg.status(), 201);
        const {user} = await reg.json();
        await ctx.addInitScript(() => {
          const write = Storage.prototype.setItem;
          Storage.prototype.setItem = function(key, value) {
            if (key.startsWith("parking.v3.queue.")) throw new DOMException("Full", "QuotaExceededError");
            write.call(this, key, value);
          };
        });
        const page = await ctx.newPage();
        const posts = [];
        await page.route("**/api/ideas", async route => {
          if (route.request().method() !== "POST") return route.continue();
          posts.push(route.request().postDataJSON());
          if (posts.length > 1) return route.continue();
          const committed = await route.fetch();
          assert.equal(committed.status(), 201);
          await route.fulfill({status:503, json:{error:"模拟创建响应丢失"}});
        });
        const records = async () => (await (await ctx.request.get(base + "/api/ideas")).json()).ideas;
        const original = "记录睡眠日志", mine = "连续记录两周的睡眠日志", theirs = "另一台设备的版本";
        const input = page.locator("#new-idea"), save = page.locator("#capture-submit");
        await page.goto(base); await input.fill(original); await save.click();
        await page.waitForFunction(() => document.querySelector("#status").textContent.includes("模拟创建响应丢失"));
        if (conflict) {
          const [created] = await records();
          const result = await ctx.request.patch(base + "/api/ideas/" + created.id, {data:{idea:theirs,version:created.version},
            headers:{Origin:base,"X-Parking-User":String(user.id),"X-Parking-Account":user.accountKey}});
          assert.equal(result.status(), 200);
        }
        await input.fill(mine); await save.click();
        if (conflict) {
          await page.waitForFunction(() => document.querySelector("#status").textContent.includes("另一端"));
          assert.equal(await input.inputValue(), mine);
        } else await page.waitForFunction(() => document.querySelector("#new-idea").value === "");
        const saved = await records();
        assert.equal(saved.length, 1); assert.equal(saved[0].original, original);
        assert.equal(saved[0].idea, conflict ? theirs : mine);
        assert.equal(posts.length, 2); assert.deepEqual(posts[0], posts[1]);
      } finally { await ctx.close(); }
    });
  } finally {
    try { await browser?.close(); } finally {
      lines.close(); server.kill();
      try { await stopped; } finally { await rm(dir, {recursive:true, force:true}); }
    }
  }
});
