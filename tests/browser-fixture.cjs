const assert = require("node:assert/strict");
const {spawn} = require("node:child_process");
const {once} = require("node:events");
const {mkdtemp, rm} = require("node:fs/promises");
const {tmpdir} = require("node:os");
const path = require("node:path");
const {createInterface} = require("node:readline");
const {chromium} = require("playwright-core");

async function startWorkspace(t, {mockProviders = false} = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "parking-browser-"));
  const python = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
  const args = mockProviders ? [path.resolve(__dirname, "provider-fixture.py"), dir]
    : [path.resolve(__dirname, "../server.py"), "--host", "127.0.0.1", "--port", "0", "--data-dir", dir];
  const server = spawn(python, ["-B", ...args],
    {stdio:["ignore","pipe","inherit"], env:{...process.env, PARKING_PUBLIC_ORIGIN:""}});
  const stopped = once(server, "close");
  const lines = createInterface({input:server.stdout});
  let browser;
  t.after(async () => {
    try { await browser?.close(); } finally {
      lines.close(); server.kill();
      try { await stopped; } finally { await rm(dir, {recursive:true, force:true}); }
    }
  });
  const [line] = await Promise.race([once(lines, "line"), stopped.then(() => {throw Error("Test server did not start");})]);
  const match = /^Idea Parking Lot: (http:\/\/127\.0\.0\.1:\d+)\/$/.exec(line);
  assert.ok(match, "Expected the fresh loopback server");
  const base = match[1];
  browser = await chromium.launch({channel:process.env.PLAYWRIGHT_CHANNEL});
  return {browser, base, dir};
}

module.exports = {startWorkspace};
