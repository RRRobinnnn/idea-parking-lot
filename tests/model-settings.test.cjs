const test = require("node:test");
const assert = require("node:assert/strict");
const {startWorkspace} = require("./browser-fixture.cjs");

test("model settings keep an unavailable preference and can select the installed offline model", async t => {
  const {browser, base} = await startWorkspace(t);
  const context = await browser.newContext({serviceWorkers:"block"});
  t.after(() => context.close());
  const account = await context.request.post(base + "/api/register", {headers:{Origin:base},
    data:{email:"model-choice@example.test", password:"Temporary-test-12"}});
  assert.equal(account.status(), 201);
  const page = await context.newPage();
  let ollama = ["small","preferred"], installed = false, downloads = 0;
  await page.route("**/api/local-ai/models", route => route.fulfill({json:{models:{
    ollama, lmstudio:[], builtin:installed ? ["offline"] : []
  }[route.request().postDataJSON().provider]}}));
  await page.route("**/api/local-ai/managed-*", route => {
    if (route.request().url().endsWith("/managed-install")) { downloads++; installed = true; }
    return route.fulfill({json:{supported:true, name:"offline", state:installed ? "ready" : "missing", total:100, bytes:installed ? 100 : 0}});
  });
  await page.route("**/api/local-ai/run", route => route.fulfill({json:{ideas:["整理好了。"]}}));
  const openSettings = async () => {
    await page.locator("#workspace-menu summary").click();
    await page.locator("#model-settings").click();
  };
  const closeSettings = () => page.locator("#model-dialog").getByRole("button", {name:"完成"}).click();
  const organize = async () => {
    const request = page.waitForRequest(r => r.url().endsWith("/api/local-ai/run"));
    await page.locator("#organize-new").click();
    return (await request).postDataJSON();
  };
  const choice = page.locator("#settings-model");
  await page.goto(base);
  await openSettings();
  await choice.selectOption("preferred");
  ollama = ["small"];
  const refreshed = page.waitForResponse(r => r.url().endsWith("/api/local-ai/models"));
  await page.locator("#settings-refresh").click();
  await refreshed;
  await page.locator("#settings-message").filter({hasText:"默认模型暂不可用"}).waitFor();
  assert.match(await page.locator("#settings-message").textContent(), /small/);
  assert.equal(await choice.inputValue(), "preferred");
  await closeSettings();
  ollama.push("preferred");
  await page.locator("#new-idea").fill("调试模型选择");
  assert.equal((await organize()).model, "preferred");

  await openSettings();
  await page.locator("#settings-provider").selectOption("builtin");
  await page.locator("#settings-install").click();
  await page.getByRole("button", {name:"下载到这台电脑"}).waitFor();
  assert.equal(downloads, 0);
  await page.locator("#download-model-start").click();
  await page.getByText("offline 已就绪。", {exact:false}).waitFor();
  await page.locator("#download-model-dialog .dialog-actions [data-close-dialog]").click();
  await choice.selectOption("offline");
  await closeSettings();
  await page.reload();
  await page.locator("#new-idea").fill("刷新后应使用已下载模型");
  const used = await organize();
  assert.equal(used.provider, "builtin");
  assert.equal(used.model, "offline");
  assert.equal(downloads, 1);
});
