const test = require("node:test");
const assert = require("node:assert/strict");
const {startWorkspace} = require("./browser-fixture.cjs");

async function openSettings(t, options={}) {
  const {base,browser} = await startWorkspace(t,{mockProviders:true});
  const page = await browser.newPage({serviceWorkers:"block", locale:"zh-CN", colorScheme:"dark",
    viewport:{width:660,height:825}, reducedMotion:"reduce", ...options});
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  const response = await page.request.post(base+"/api/register",{headers:{Origin:base},
    data:{email:"menus@example.test",password:"Temporary-menu-1234"}});
  assert.equal(response.status(), 201);
  await page.goto(base);
  await page.locator("#quick-provider").click();
  await page.locator("#api-connect:enabled").waitFor();
  const box = name => page.getByRole("combobox",{name,exact:true});
  const option = name => page.getByRole("option",{name,exact:true});
  return {page,service:box("服务"), model:box("默认模型"),option,
    press:k=>page.keyboard.press(k),loc:s=>page.locator(s)};
}

test("service and model menus support cancellation, keyboard selection and asynchronous changes",async t=>{
  const {page,service,model,option,press,loc} = await openSettings(t);
  assert.equal(await loc("select").count(),await loc("button[role=combobox]").count());
  assert.equal(await service.textContent(),"DeepSeek");
  assert.equal(await model.isDisabled(),true);
  await service.click();
  assert.equal(await service.getAttribute("aria-expanded"),"true");
  assert.equal(await option("DeepSeek").getAttribute("aria-selected"),"true");
  await press("ArrowDown");
  assert.equal(await service.getAttribute("aria-activedescendant"), await option("OpenAI").getAttribute("id"));
  assert.equal(await loc("#settings-provider").inputValue(),"deepseek");
  await press("Escape");
  assert.equal(await loc("#model-dialog").isVisible(),true);
  assert.equal(await service.getAttribute("aria-expanded"),"false");
  assert.equal(await service.evaluate(b=>b===document.activeElement),true);
  await press("Space"); await press("ArrowDown"); await press("Enter");
  await loc("#api-connect:enabled").waitFor();
  assert.equal(await service.textContent(),"OpenAI");
  assert.equal(await loc("#api-key-label").textContent(),"OpenAI API Key");
  await loc("#api-key").fill("test-connection-openai");
  await loc("#api-connect").click();
  await loc("#settings-message").filter({hasText:"已连接"}).waitFor();
  assert.equal(await model.textContent(),"gpt-5-mini");
  await model.click(); await press("End"); await press("Enter");
  assert.equal(await model.textContent(),"gpt-4.1");
  await service.click(); await press("Tab");
  assert.equal(await loc(".pick-menu:visible").count(),0);
  assert.equal(await model.evaluate(b=>b===document.activeElement),true);
  await loc("#settings-finish").click();
  await loc("#quick-provider").click();
  await loc("#settings-model-trigger:enabled").waitFor();
  assert.equal(await service.textContent(),"OpenAI");
  assert.equal(await model.textContent(),"gpt-4.1");
  await service.click();
  await loc("#model-title").click();
  assert.equal(await service.getAttribute("aria-expanded"),"false");
  await service.click(); await option("DeepSeek").click();
  await loc("#api-connect:enabled").waitFor();
  assert.equal(await model.textContent(),"请先连接");
  assert.equal(await model.isDisabled(),true);
  await service.click(); await option("OpenAI").hover(); await press("Tab");
  assert.equal(await service.textContent(),"DeepSeek");
  await service.click(); await press("ArrowDown"); await press("Tab");
  await loc("#api-connect:enabled").waitFor();
  assert.equal(await service.textContent(),"OpenAI");
  assert.equal(await loc("#api-key-label").textContent(),"OpenAI API Key");
  assert.ok(await loc("#api-key").evaluate(input => input === document.activeElement));
  await press("Escape");
  assert.equal(await loc("dialog[open]").count(),0);
});

test("touch selection stays in bounds with long names, hidden services and a short screen", async t=>{
  const {page,service,option,loc,model,press} = await openSettings(t,{hasTouch:true,isMobile:true,
    colorScheme:"light",viewport:{width:320,height:610}});
  await loc("#settings-provider option[value=builtin]").evaluate(option=>option.hidden=true);
  await service.tap();
  assert.equal(await option("内置离线模型").count(),0);
  await option("OpenAI").tap();
  assert.equal(await loc("#settings-provider").inputValue(),"openai");
  await loc("#api-connect:enabled").waitFor();
  const last = "local-"+"very-long-name-".repeat(8);
  await loc("#settings-model").evaluate((select,last)=>{
    const unavailable = new Option("Unavailable");
    unavailable.disabled = true;
    select.replaceChildren(unavailable, ...Array.from({length:25},(_,i)=>new Option("local-"+i)), new Option(last));
    select.selectedIndex = 1;
    select.disabled = false;
  },last);
  await model.tap();
  assert.equal(await option("Unavailable").getAttribute("aria-disabled"),"true");
  await press("End");
  for (const [width,height] of [[320,610],[590,315],[390,851]]) {
    await page.setViewportSize({width,height});
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    const panel = await page.getByRole("listbox").boundingBox();
    assert.ok(panel && panel.x>=0 && panel.y>=0 && panel.x+panel.width<=width+1 && panel.y+panel.height<=height+1,JSON.stringify(panel));
    assert.ok(await page.getByRole("listbox").evaluate(e=>e.scrollWidth<=e.clientWidth+1));
  }
  await option(last).tap();
  assert.equal(await model.textContent(),last);
  assert.ok(await loc("#model-dialog").evaluate(d=>d.scrollWidth<=d.clientWidth));
  await model.tap();
  await loc("#settings-model").evaluate(select=>select.replaceChildren(new Option("单一模型")));
  assert.equal(await model.getAttribute("aria-expanded"),"false");
  assert.equal(await model.textContent(),"单一模型");
});
