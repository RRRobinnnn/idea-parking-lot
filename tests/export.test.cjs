const test = require("node:test");
const assert = require("node:assert/strict");
const {readFile} = require("node:fs/promises");
const {execFileSync} = require("node:child_process");
const {startWorkspace} = require("./browser-fixture.cjs");

test("exporting from the idea editor", async t => {
  const {browser, base} = await startWorkspace(t);
  const page = await browser.newPage({serviceWorkers:"block"});
  const registered = await page.request.post(base + "/api/register", {headers:{Origin:base},
    data:{email:"export@example.test", password:"Synthetic-only-2026"}});
  assert.equal(registered.status(), 201);
  const {user} = await registered.json();
  const saved = "最初保存的正文", changed = "刚刚修正的正文", original = "最早的口述原文";
  const record = await page.request.post(base + "/api/ideas", {
    headers:{Origin:base, "X-Parking-User":String(user.id), "X-Parking-Account":user.accountKey},
    data:{idea:saved, original}
  });
  assert.equal(record.status(), 201);
  await page.goto(base);
  await page.getByRole("button", {name:saved, exact:true}).click();
  await page.locator("#edit-idea").fill(changed);
  await page.locator("#edit-more").click();
  await page.locator("#open-edit-tools").click();

  for (const format of ["md","txt","docx"]) await t.test(format + " includes the visible draft", async () => {
    await page.locator("#export-one").click();
    await page.locator("#export-format").selectOption(format);
    assert.equal(await page.locator("#with-original").isChecked(), false);
    await page.locator("#with-original").setChecked(format === "md");
    const downloading = page.waitForEvent("download");
    await page.locator("#download-export").click();
    const download = await downloading;
    const file = await download.path();
    const content = format === "docx"
      ? execFileSync(process.env.PYTHON || (process.platform === "win32" ? "python" : "python3"),
          ["-c", 'import sys,zipfile;sys.stdout.buffer.write(zipfile.ZipFile(sys.argv[1]).read("word/document.xml"))', file], {encoding:"utf8"})
      : await readFile(file, "utf8");
    assert.ok(content.includes(changed), "export must include the draft visible in the editor");
    assert.equal(content.includes(original), format === "md");
    assert.equal((await (await page.request.get(base + "/api/ideas")).json()).ideas[0].idea, saved);
  });

  await t.test("cancelled Mac save keeps the export options open", async () => {
    // NSSavePanel replies false on cancellation, true after a successful write.
    await page.evaluate(() => {window.webkit = {messageHandlers:{parking:{postMessage:async () => false}}};});
    await page.locator("#export-one").click();
    await page.locator("#export-format").selectOption("txt");
    await page.locator("#download-export").click();
    await page.waitForFunction(() => !document.querySelector("#download-export").disabled);
    assert.equal(await page.locator("#export-dialog").isVisible(), true);
    await page.evaluate(() => {window.webkit.messageHandlers.parking.postMessage = async () => true;});
    await page.locator("#download-export").click();
    await page.locator("#export-dialog").waitFor({state:"hidden"});
  });
});
