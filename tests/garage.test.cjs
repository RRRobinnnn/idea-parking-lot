const test = require("node:test");
const assert = require("node:assert/strict");
const {startWorkspace} = require("./browser-fixture.cjs");

async function openGarage(t, viewport={width:1440,height:910}) {
  const {browser, base} = await startWorkspace(t, {mockProviders:true});
  const page = await browser.newPage({viewport, locale:"zh-CN", colorScheme:"light"});
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  t.after(() => assert.deepEqual(errors,[]));
  page.setDefaultTimeout(6500);
  const register = await page.request.post(base+"/api/register",{headers:{Origin:base},
    data:{email:"garage@example.test",password:"Temporary-test-123"}});
  assert.equal(register.status(),201);
  const {user} = await register.json(), headers = {Origin:base, "X-Parking-User":String(user.id), "X-Parking-Account":user.accountKey};
  for (let i=0; i<12; i++) {
    const idea = i === 0 ? "带一支录音笔去海边，收集六种不同距离的海浪声。" : "摄影笔记第 " + i + " 条";
    const saved = await page.request.post(base+"/api/ideas",{headers,data:{idea, tags:[i?"影像":"声音"]}});
    assert.equal(saved.status(),201);
  }
  await page.goto(base);
  const loc = s => page.locator(s);
  const click = s => loc(s).click();
  await loc("#bays .slot:not(:disabled)").first().waitFor();
  await page.evaluate(() => navigator.serviceWorker.ready.then(()=>true));
  return {page,base,loc,click};
}

test("each bay opens the corresponding note across saves, sorting, archiving, deletion and undo", async t => {
  const {page,loc,click} = await openGarage(t);
  const first = await loc('[data-bay="0"] .idea-open').textContent();
  const type = await loc('[data-slot="0"] .car').getAttribute("data-vehicle");
  await loc('[data-slot="0"]').hover();
  await loc("#bay-hint").waitFor();
  assert.equal(await loc("#bay-hint").textContent(), first);
  await click('[data-slot="0"]');
  assert.equal(await loc("#edit-idea").inputValue(),first);
  assert.equal(await loc("#edit-vehicle").getAttribute("data-vehicle"),type);
  await page.keyboard.press("Escape"); await page.mouse.move(0,0);
  await click("#next-lot");
  await click('[data-slot="6"]');
  assert.equal(await loc("#edit-idea").inputValue(), await loc('[data-bay="6"] .idea-open').textContent());
  assert.equal(await loc("#edit-bay").textContent(),"B01");
  await page.keyboard.press("Escape"); await click("#previous-lot");
  const note = "刚好在路口遇见了送花的人。";
  await loc("#new-idea").fill(note);
  await loc("#new-idea").press("Control+Enter");
  await loc('[data-bay="0"] .idea-open').filter({hasText:note}).waitFor();
  await loc('[data-bay="0"] [data-archived]:not(:disabled)').waitFor();
  await click('[data-slot="0"]');
  assert.equal(await loc("#edit-idea").inputValue(),note);
  await page.keyboard.press("Escape");
  assert.equal(await loc('[data-slot="1"] .car').getAttribute("data-vehicle"),type);
  await click('[data-bay="0"] [data-archived]');
  await loc("#undo-action").waitFor();
  await click("#tab-archived"); await loc('[data-bay="0"] .idea-open').filter({hasText:note}).waitFor();
  await click('[data-bay="0"] [data-archived]');
  await loc("#results").getByText(note).waitFor({state:"detached"});
  await click("#tab-active"); await click('[data-bay="0"] [data-deleted]');
  await loc("#undo-message").filter({hasText:"回收站"}).waitFor();
  await click("#undo-action"); await loc('[data-bay="0"] .idea-open').filter({hasText:note}).waitFor();
  await page.reload(); await loc(".slot:not(:disabled)").first().waitFor();
  await click("#sort-trigger");
  await page.getByRole("option",{name:"最早记录"}).click();
  assert.equal(await loc("#sort").inputValue(),"old");
  await loc("#results .idea-open").filter({hasText:first.split("\n")[0]}).hover();
  const bay = await loc("#results .note.at-bay").first().waitFor().then(()=>loc("#results .note.at-bay").getAttribute("data-bay"));
  assert.equal(await loc('[data-slot="'+bay+'"] .car').getAttribute("data-vehicle"),type);
  await click('[data-slot="'+bay+'"]');
  assert.equal(await loc("#edit-idea").inputValue(),first);
  await page.keyboard.press("Escape");
  await click("#collapse-deck");
  await page.reload(); await loc("#new-idea").waitFor();
  assert.equal(await loc("#deck").isVisible(),false);
  await click("#collapse-deck"); await loc("#deck").waitFor();
});

test("local connections preserve drafts, cancel a cloud prompt, and export an edited outline", async t => {
  const {page,loc,click} = await openGarage(t,{width:390,height:844});
  let runs = 0;
  page.on("request", r=>{if (r.url().endsWith("/local-ai/run")) runs++;});
  await click("#quick-provider");
  await loc("#api-key").fill("test-connection-deepseek");
  await click("#api-connect"); await loc("#settings-message").filter({hasText:"已连接"}).waitFor();
  await click("#settings-finish");
  const draft = "想在海边录下几种不同的海浪声，寄给朋友。";
  await loc("#new-idea").fill(draft);
  await click("#draft-match");
  await click("#link-dialog .pair-actions button");
  assert.equal(runs,0);
  const source = await loc("#outline-text").inputValue();
  assert.ok(source.includes(draft));
  const edited = source + "\n\n## 我的结尾";
  await loc("#outline-text").fill(edited);
  await click("#outline-ai");
  await loc("#cloud-confirm").waitFor();
  assert.ok((await loc("#cloud-text").textContent()).includes(draft));
  assert.equal(runs,0);
  await page.keyboard.press("Escape");
  await loc("#outline-message").filter({hasText:"取消"}).waitFor();
  await click("#outline-sources");
  assert.equal(await loc("#outline-text").inputValue(),edited);
  const downloading = page.waitForEvent("download");
  await click("#outline-download");
  const download = await downloading;
  const content = await require("node:fs/promises").readFile(await download.path(),"utf8");
  assert.ok(content.includes("## 我的结尾"));
  assert.equal(runs,0);
  await page.keyboard.press("Escape");
  if (await loc("#link-dialog").isVisible()) await page.keyboard.press("Escape");
  assert.equal(await loc("#new-idea").inputValue(),draft);
});

test("every parking space remains within the screen and responds at narrow widths",async t=>{
  const {page,loc,click}=await openGarage(t);
  for (const [width,height] of [[320,690],[390,844],[540,790],[680,840],[820,950],[860,680],[1024,720],[1280,800],[1440,900],[1728,1117]]) {
    await page.setViewportSize({width,height});
    await page.mouse.move(2,1);
    const bounds=await page.evaluate(()=>{
      const rect=s=>document.querySelector(s).getBoundingClientRect();
      const width=innerWidth;
      return {
        width, page:document.documentElement.scrollWidth,
        controls:[...document.querySelectorAll(".capture-controls>*,.slot:not(:disabled)")].every(el=>{const box=el.getBoundingClientRect();return box.left>=-1&&box.right<=width+1}),
        saveInside:rect("#capture-submit").bottom<=innerHeight+2,
        dashboardUsable:rect("#new-idea").width>155 && rect(".idea-open").width>145,
        cars:[...document.querySelectorAll(".slot .car")].every(el=>{
          const box=el.getBoundingClientRect();
          return getComputedStyle(el,"::before").backgroundImage.includes("fleet.webp") &&
                   box.height>35 && box.width>35;
        })
      };
    });
    assert.deepEqual(bounds,{width,page:width,controls:true,saveInside:true,dashboardUsable:true,cars:true});
    await click('[data-slot="1"]');
    assert.equal(await loc("#edit-bay").textContent(),"A02");
    await page.keyboard.press("Escape");
  }
});

test("a new account starts empty, reopens its own first car offline and never shows preview data",async t=>{
  const {browser,base}=await startWorkspace(t,{mockProviders:true});
  const page=await browser.newPage({viewport:{width:1024,height:768},colorScheme:"light"});
  page.setDefaultTimeout(8000);
  const loc=s=>page.locator(s), click=s=>loc(s).click();
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.goto(base+"/?demo");
  assert.equal(await loc("#try-demo").count(),0);
  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await click("#auth-toggle");
  const email="empty-garage@example.test", password="Temporary-test-123";
  const signIn=async()=>{
    await loc("#auth-email").fill(email);
    await loc("#auth-password").fill(password);
    await click("#auth-submit");
    await loc("#app-screen").waitFor();
  };
  await signIn();
  await loc("#vacancy").waitFor();
  assert.equal(await loc(".note").count(),0);
  const idea="第一张停车票，只有正文。";
  await loc("#new-idea").fill(idea);
  await click("#capture-submit");
  await loc('[data-bay="0"] [data-archived]:enabled').waitFor();
  assert.equal(await loc(".slot:not(:disabled)").count(),1);
  await click("#switch-theme");
  await click("#workspace-menu summary");await click("#logout");
  await loc("#auth-form").waitFor();
  assert.equal(await loc(".slot .car").count(),0);
  await signIn();
  await loc(".slot .car").first().waitFor();
  await page.context().setOffline(true);
  await page.reload();
  await loc(".slot .car").first().waitFor();
  assert.equal(await loc("html").getAttribute("data-appearance"),"dark");
  assert.equal(await loc(".note").count(),1);
  await click('[data-slot="0"]');
  assert.equal(await loc("#edit-idea").inputValue(),idea);
  assert.equal(await loc("#edit-extras").isVisible(),false);
  await click("#export-one");
  await click("#export-format-trigger");
  await page.getByRole("option",{name:"Word (.docx)"}).click();
  assert.equal(await loc("#export-format").inputValue(),"docx");
  assert.deepEqual(errors,[]);
});
