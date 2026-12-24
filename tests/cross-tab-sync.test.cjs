const test = require("node:test");
const assert = require("node:assert/strict");
const {startWorkspace} = require("./browser-fixture.cjs");

test("a second tab keeps an offline idea and unlocks its editor when another tab syncs it", async t => {
  const {browser, base} = await startWorkspace(t);
  const ctx = await browser.newContext({serviceWorkers:"block"});
  const response = await ctx.request.post(base + "/api/register", {
    headers:{Origin:base}, data:{email:"twotabs@example.test",password:"Temporary-test-12"}
  });
  assert.equal(response.status(), 201);
  const writer = await ctx.newPage(), reader = await ctx.newPage();
  for (const page of [writer, reader]) {
    await page.goto(base);
    await page.getByText("已同步", {exact:true}).waitFor();
    await page.route("**/api/**", route => route.abort());
  }
  const idea = "两个窗口的离线笔记";
  await writer.locator("#new-idea").fill(idea);
  await writer.locator("#capture-submit").click();
  await reader.locator("#manage-toggle").click();
  await reader.getByRole("checkbox", {name:"选择灵感：" + idea}).check();
  await reader.getByRole("button", {name:idea, exact:true}).click();
  assert.equal(await reader.locator("#edit-submit").isDisabled(), true);

  await writer.unroute("**/api/**");
  await writer.evaluate(() => window.dispatchEvent(new Event("online")));
  await writer.getByText("已同步", {exact:true}).waitFor();
  const first = (await (await ctx.request.get(base + "/api/ideas")).json()).ideas;
  assert.equal(first.length, 1);
  await reader.waitForFunction(() => document.querySelectorAll("#results .idea-open").length === 1 &&
    !document.querySelector("#edit-submit").disabled, undefined, {timeout:3000});
  assert.equal(await reader.locator("#edit-idea").inputValue(), idea);
  assert.equal(await reader.locator("#results input[data-select]").isChecked(), true);
  const remote = "第一张页面的新改稿", mine = "第二张页面的未提交草稿";
  await reader.locator("#edit-idea").fill(mine);
  await writer.getByRole("button", {name:idea, exact:true}).click();
  await writer.locator("#edit-idea").fill(remote);
  await writer.locator("#edit-submit").click();
  await reader.locator("#results .idea-open", {hasText:remote}).waitFor({state:"attached"});

  // An earlier server response arriving in a third tab may write this older snapshot.
  await reader.evaluate(() => window.addEventListener("storage", e => {
    if (e.key?.startsWith("parking.v3.cards.") && JSON.parse(e.newValue)?.[0].version === 1) window.sawOldSnapshot = true;
  }));
  await writer.evaluate(records => {
    const key = Object.keys(localStorage).find(k => k.startsWith("parking.v3.cards."));
    localStorage.setItem(key, JSON.stringify(records));
  }, first);
  await reader.waitForFunction(() => window.sawOldSnapshot);
  assert.equal(await reader.locator("#results .idea-open").textContent(), remote);
  assert.equal(await reader.locator("#edit-idea").inputValue(), mine);
  const offline = await ctx.newPage();
  await offline.route("**/api/**", route => route.abort());
  await offline.goto(base);
  assert.equal(await offline.locator("#results .idea-open").textContent(), remote);
  await reader.unroute("**/api/**");
  await reader.locator("#edit-submit").click();
  await reader.locator("#edit-error", {hasText:"另一端"}).waitFor();
  assert.equal(await reader.locator("#edit-idea").inputValue(), mine);
  assert.equal((await (await ctx.request.get(base + "/api/ideas")).json()).ideas[0].idea, remote);
});
