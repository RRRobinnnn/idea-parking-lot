const test = require("node:test");
const assert = require("node:assert/strict");
const {readFile} = require("node:fs/promises");
const {startWorkspace} = require("./browser-fixture.cjs");

test("a hidden selection cannot be included in the generated outline or the export", async t => {
  const {browser,base} = await startWorkspace(t,{mockProviders:true});
  const page = await browser.newPage({serviceWorkers:"block",reducedMotion:"reduce"});
  page.setDefaultTimeout(7500);
  const registered = await page.request.post(base+"/api/register", {headers:{Origin:base},
    data:{email:"selection@example.test", password:"Testing-temporary-123"}});
  assert.equal(registered.status(),201);
  const {user} = await registered.json(), headers = {Origin:base, "X-Parking-User":String(user.id), "X-Parking-Account":user.accountKey};
  for (const [idea,group] of [["隐藏的私人记录","其他"],["海风","声音"],["雨声","声音"]]) {
    const response = await page.request.post(base+"/api/ideas",{headers,data:{idea,tags:[group]}});
    assert.equal(response.status(),201);
  }
  const loc = s=>page.locator(s), click = s=>loc(s).click();
  await page.goto(base);
  await click("#quick-provider"); await loc("#settings-provider").selectOption("openai");
  await loc("#api-key").fill("test-connection-openai");
  await click("#api-connect"); await loc("#settings-message").filter({hasText:"已连接"}).waitFor();
  await click("#settings-finish");
  await click("#manage-toggle"); await loc("#select-all").check();
  await loc("#tag-filter").selectOption("声音");
  assert.equal(await loc("#selection-count").textContent(), "已选 2 条");
  await click("#outline-selected");
  if (await loc("#outline-ai").count()) await click("#outline-ai");
  await loc("#cloud-confirm").waitFor();
  const text = await loc("#cloud-text").textContent();
  assert.ok(text.includes("海风") && text.includes("雨声"));
  assert.ok(!text.includes("私人记录"));
  await page.keyboard.press("Escape"); await page.keyboard.press("Escape");
  await click("#export-selected"); await loc("#export-format").selectOption("md");
  const downloading = page.waitForEvent("download");
  await click("#download-export");
  const md = await readFile(await (await downloading).path(),"utf8");
  assert.ok(md.includes("海风") && md.includes("雨声"));
  assert.ok(!md.includes("私人记录"));
});
