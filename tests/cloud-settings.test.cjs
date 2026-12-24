const test = require("node:test");
const assert = require("node:assert/strict");
const {readFile, readdir} = require("node:fs/promises");
const path = require("node:path");
const {startWorkspace} = require("./browser-fixture.cjs");

async function setup(t) {
  const {browser, base, dir} = await startWorkspace(t, {mockProviders:true});
  const context = await browser.newContext({serviceWorkers:"block", reducedMotion:"reduce"});
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors = [], actions = [], remote = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => {
    if (request.url().startsWith(base + "/api/local-ai/")) {
      actions.push({name:request.url().split("/").pop(), data:request.postDataJSON()});
    }
  });
  await page.route(/^https:\/\//, route => { remote.push(route.request().url()); return route.abort(); });
  const login = {email:"test-api@example.test", password:"Testing-temporary-123"};
  const registered = await page.request.post(base + "/api/register", {headers:{Origin:base}, data:login});
  assert.equal(registered.status(), 201);
  const {user} = await registered.json();
  const headers = {Origin:base, "X-Parking-User":String(user.id), "X-Parking-Account":user.accountKey};
  const loc = selector => page.locator(selector);
  const click = selector => loc(selector).click();
  const open = () => click("#quick-provider");
  const finish = () => loc("#model-dialog").getByRole("button", {name:"完成"}).click();
  const status = text => loc("#settings-message").filter({hasText:text}).waitFor();
  const connect = async provider => {
    if (await loc("#settings-provider").inputValue() !== provider) await loc("#settings-provider").selectOption(provider);
    await loc("#api-key").fill("test-connection-" + provider);
    await click("#api-connect");
    await status("已连接");
    assert.equal(await loc("#api-key").inputValue(), "");
  };
  const runs = () => actions.filter(a => a.name === "run").map(a => a.data);
  t.after(() => { assert.deepEqual(errors, []); assert.deepEqual(remote, []); });
  return {base,dir,page,login,headers,actions,runs,loc,click,open,finish,status,connect};
}

test("API verification, replacement, disclosure, cancellation, provider change and disconnect", async t => {
  const {base,dir,page,actions,runs,loc,click,open,finish,status,connect} = await setup(t);
  await page.goto(base);
  const idea = "水声 <em>不应执行</em> 与船笛", source = "傍晚轮渡";
  await loc("#new-idea").fill(idea);
  await click("#capture-details summary"); await click("#add-new-source");
  await loc("#new-source").fill(source);
  await open();
  assert.equal(await loc("#settings-provider").inputValue(), "deepseek");
  await connect("deepseek");
  assert.deepEqual(await loc("#settings-model option").allTextContents(), ["deepseek-v4-pro", "deepseek-v4-flash"]);
  await loc("#settings-model").selectOption("deepseek-v4-flash");
  await loc("#api-key").fill("invalid-replacement"); await loc("#api-key").press("Enter");
  await status("无效");
  assert.equal(await loc("#api-key").inputValue(), "");
  await click("#settings-refresh"); await status("已连接");
  assert.equal(await loc("#settings-model").inputValue(), "deepseek-v4-flash");
  await finish();
  assert.ok(actions.every(a => !a.data.card && !JSON.stringify(a).includes(idea)));
  await click("#organize-new"); await loc("#cloud-confirm").waitFor();
  assert.equal(await loc("#cloud-text em").count(), 0);
  assert.ok((await loc("#cloud-text").textContent()).includes(idea));
  assert.ok((await loc("#cloud-text").textContent()).includes(source));
  assert.match(await loc("#cloud-title").textContent(), /DeepSeek/);
  assert.match(await loc("#cloud-model").textContent(), /deepseek-v4-flash/);
  await page.keyboard.press("Escape");
  await loc("#quick-ai-message").filter({hasText:"取消"}).waitFor();
  assert.equal(runs().length, 0);
  assert.equal(await loc("#new-idea").inputValue(), idea);
  await click("#organize-new"); await click("#cloud-send");
  await loc("#quick-ai-apply").waitFor();
  assert.match(runs()[0].connectionId, /^[a-f0-9]{32}$/);
  assert.deepEqual(runs(), [{provider:"deepseek", model:"deepseek-v4-flash", mode:"split", card:{idea,source,nextStep:""},connectionId:runs()[0].connectionId}]);
  await click("#quick-ai-apply");
  assert.equal(await loc("#new-idea").inputValue(), "deepseek 整理的草稿");
  await click("#quick-ai-undo");
  assert.equal(await loc("#new-idea").inputValue(), idea);

  await open(); await connect("openai");
  await loc("#settings-model").selectOption("gpt-4.1");
  await finish(); await page.reload();
  await loc("#new-idea").fill("改用另一个服务");
  await click("#organize-new"); await loc("#cloud-confirm").waitFor();
  assert.match(await loc("#cloud-title").textContent(), /OpenAI/);
  assert.match(await loc("#cloud-model").textContent(), /gpt-4\.1/);
  await click("#cloud-send"); await loc("#quick-ai-apply").waitFor();
  assert.equal(runs().length, 2); assert.equal(runs()[1].provider, "openai");
  assert.equal(await loc("#cloud-text").textContent(), "");
  const browserData = await page.evaluate(() => JSON.stringify([localStorage,sessionStorage,document.body.outerHTML]));
  assert.doesNotMatch(browserData, /test-connection-|invalid-replacement/);
  for (const file of await readdir(dir, {withFileTypes:true})) {
    if (file.isFile()) assert.doesNotMatch((await readFile(path.join(dir,file.name))).toString(), /test-connection-|invalid-replacement/);
  }
  assert.ok(actions.every(a => a.name === "cloud-connect" || !("apiKey" in a.data)));
  await open(); await click("#api-disconnect"); await status("已断开");
  assert.equal(await loc("#settings-model").isDisabled(), true);
  await loc("#settings-provider").selectOption("deepseek"); await status("已连接");
  await click("#api-disconnect"); await status("已断开");
  await finish();
  assert.equal(await loc("#quick-provider").textContent(), "接入 API");
});

test("editor and outline send only the confirmed material and a new login cannot reuse a key", async t => {
  const {base,page,login,headers,runs,loc,click,open,finish,connect} = await setup(t);
  for (const data of [
    {idea:"河岸的声音", original:"最早的声音", notes:"仅提纲包含的笔记", tags:["采访"]},
    {idea:"清晨的集市", nextStep:"录一段环境声"}]) {
    assert.equal((await page.request.post(base + "/api/ideas", {headers,data})).status(), 201);
  }
  await page.goto(base); await open(); await connect("openai"); await finish();
  await page.getByRole("button", {name:"河岸的声音", exact:true}).click();
  if (!await loc('[data-edit-panel="ai"]').isVisible()) {
    await click("#edit-more"); await click("#open-edit-tools");
  }
  await click('[data-edit-panel="ai"]'); await click("#ai-run");
  await loc("#cloud-confirm").waitFor();
  assert.match(await loc("#cloud-text").textContent(), /最早的声音/);
  assert.doesNotMatch(await loc("#cloud-text").textContent(), /采访|仅提纲|集市/);
  await click("#cloud-send"); await loc("#ai-apply").waitFor();
  assert.equal(runs()[0].card.idea, "最早的声音");
  assert.equal(await loc("#edit-idea").inputValue(), "河岸的声音");
  await page.keyboard.press("Escape");
  await click("#manage-toggle"); await loc("#select-all").check(); await click("#outline-selected");
  if (await loc("#outline-ai").count()) {
    assert.equal(runs().length, 1);
    await click("#outline-ai");
  }
  await loc("#cloud-confirm").waitFor();
  const disclosed = await loc("#cloud-text").textContent();
  for (const text of ["河岸的声音","清晨的集市","采访","录一段环境声","仅提纲包含的笔记"]) assert.ok(disclosed.includes(text));
  assert.doesNotMatch(disclosed, /最早的声音/);
  await click("#cloud-send"); await loc("#outline-text").waitFor();
  assert.equal(await loc("#outline-text").inputValue(), "# 两条灵感的提纲");
  assert.equal(runs().length, 2); assert.equal(runs()[1].mode, "outline");
  await page.keyboard.press("Escape");
  await click("#workspace-menu summary"); await click("#logout");
  await loc("#auth-email").fill(login.email); await loc("#auth-password").fill(login.password);
  await click("#auth-submit"); await loc("#new-idea").fill("继续写草稿");
  await click("#organize-new"); await loc("#quick-ai-message").filter({hasText:"重新连接"}).waitFor();
  assert.equal(runs().length, 2);
  assert.equal(await loc("#cloud-confirm").isVisible(), false);
  await open(); await loc("#api-key").fill("unsubmitted-test-input");
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.getElementById("api-key").value === "");
  await click("#capture-submit");
  await page.getByRole("button", {name:"继续写草稿", exact:true}).waitFor();
});

test("pending settings stay visible and the confirmation is bound to the connection in this tab", async t => {
  const {base, page, click, loc, open, finish, runs, status} = await setup(t);
  let resume;
  const ready = new Promise(resolve => {resume = resolve;});
  await page.route("**/api/local-ai/cloud-connect", async route => { await ready; await route.continue(); });
  await page.route("**/api/local-ai/models", route => route.fulfill({json:{models:["offline-test"]}}));
  await page.goto(base); await open();
  await loc("#api-key").fill("test-connection-deepseek");
  const connectRequest = page.waitForRequest(r => r.url().endsWith("/cloud-connect"));
  await click("#api-connect"); await connectRequest;
  await page.keyboard.press("Escape");
  assert.ok(await loc("#model-dialog").isVisible());
  assert.ok(await loc("#settings-finish").isDisabled());
  resume(); await status("已连接");
  await loc("#settings-provider").selectOption("ollama"); await finish();
  assert.equal(await loc("#quick-provider").textContent(), "接入 API");
  await open(); await status("已连接"); await finish();
  assert.equal(await loc("#quick-provider").textContent(), "DeepSeek");
  await loc("#new-idea").fill("等待核对的草稿");
  await click("#organize-new"); await loc("#cloud-confirm").waitFor();
  const other = await page.context().newPage();
  await other.goto(base); await other.locator("#quick-provider").click();
  await other.locator("#api-key").fill("test-alternate-deepseek");
  await other.locator("#api-connect").click();
  await other.locator("#settings-message").filter({hasText:"已连接"}).waitFor();
  await click("#cloud-send");
  await loc("#quick-ai-message").filter({hasText:"连接已更改"}).waitFor();
  assert.equal(await loc("#new-idea").inputValue(), "等待核对的草稿");
  assert.equal(await loc("#quick-ai-apply").isVisible(),false);
  await click("#organize-new"); await click("#cloud-send"); await loc("#quick-ai-apply").waitFor();
  assert.equal(runs().length, 2);
  assert.notEqual(runs()[0].connectionId,runs()[1].connectionId);
  await other.close();
});
