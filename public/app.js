"use strict";

const $ = (id) => document.getElementById(id);
const labels = {idea: "想法", source: "来源", nextStep: "下一步", tags: "标签", status: "状态", notes: "推进笔记"};
const stateText = {parked: "停放中", active: "开始做", done: "已完成"};
const feature = () => window.ParkingFeatures;
const bridge = () => window.webkit?.messageHandlers?.parking;
const canUseAI = () => !!feature()?.canUseAI?.() || !!feature()?.isNative();
const activeKey = "parking.v3.identity";
const lockKey = "parking.v3.signed-out";
const storageOwner = (account) => encodeURIComponent(JSON.stringify([account.accountKey, account.id, account.email]));
const snapshotKey = (account) => "parking.v3.cards." + storageOwner(account);
const queuePrefix = (account) => "parking.v3.queue." + storageOwner(account) + ".";
const pinPrefix = (account) => "parking.v3.pin." + storageOwner(account) + ".";
const pageNonce = newId();
const selected = new Set();
const moving = new Set();
const viewNames = {active:"我的灵感", archived:"已归档", trash:"回收站"};
const dateFormat = new Intl.DateTimeFormat("zh-CN", {year:"numeric", month:"short", day:"numeric"});
let user = null, cards = [], visible = [], view = "active", register = false;
let undo = null, undoTimer;
let online = false, reading = false, epoch = 0, revision = 0, rendered = "";
let editBase = null, exportItems = [], reviewCards = [], reviewIndex = 0, aiResult = null;
let aiTicket = 0, modelTicket = 0, toastTimer, authBusy = false, pairUrl = null, captureBusy = false;
let managing = false, quickTicket = 0, quickOriginal = null, quickSuggestion = null;
let downloadTicket = 0, downloadPoll;
let outlineTicket = 0, outlineInput = "";
let captureRetries = new WeakMap();
const modelKey = "parking.model-preference";

function readLocal(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function removeLocal(key) {
  try { localStorage.removeItem(key); } catch { /* Storage may be disabled in a private window. */ }
}
function writeLocal(key, value) { localStorage.setItem(key, JSON.stringify(value)); }
function sameUser(a, b) { return !!a?.accountKey && !!b?.accountKey && a.accountKey === b.accountKey && a.id === b.id && a.email === b.email; }
function owned(account, generation) { return sameUser(user, account) && epoch === generation; }
function outbox(account) {
  if (!account?.accountKey) return [];
  const prefix = queuePrefix(account), entries = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(prefix)) {
        const entry = readLocal(key, null);
        if (entry) entries.push(entry);
      }
    }
  } catch { /* Online editing remains available when browser storage is unavailable. */ }
  return entries.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
function newId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
function pendingCard(entry) { return {...entry.data, id: "pending-" + entry.data.requestId, createdAt: entry.createdAt, pending: true, archived: false, version: 0}; }
function allCards() { return [...outbox(user).map(pendingCard), ...cards]; }
function toast(message) {
  $("status").textContent = message;
  if ($("edit-dialog").open) $("edit-feedback").textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("status").textContent = ""; }, 4200);
}
function connection(text, state) {
  $("connection-label").textContent = text;
  $("connection-label").parentElement.dataset.state = state;
}
async function api(path, method = "GET", body, owner) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (owner) {
    headers["X-Parking-User"] = String(owner.id);
    headers["X-Parking-Account"] = owner.accountKey;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  let response;
  try {
    response = await fetch(path, {method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      credentials: "same-origin", cache: "no-store", signal: controller.signal});
  } catch {
    throw new Error("当前连不上服务。已登录的设备仍可离线记录。");
  } finally { clearTimeout(timer); }
  let data;
  try { data = await response.json(); } catch { throw new Error("服务暂时没有响应，请稍后重试。"); }
  if (!response.ok) {
    const error = new Error(data.error || "操作失败，请重试。");
    error.status = response.status;
    error.current = data.current;
    throw error;
  }
  return data;
}
function updateAuthMode() {
  $("auth-title").textContent = register ? "创建工作区账号" : "登录工作区";
  $("auth-submit").textContent = register ? "创建账号" : "登录";
  $("auth-toggle").textContent = register ? "已有账号，去登录" : "创建账号";
  $("auth-password").autocomplete = register ? "new-password" : "current-password";
  $("auth-password").minLength = register ? 10 : 1;
  $("auth-password").maxLength = 128;
  $("auth-password").placeholder = register ? "至少 10 个字符" : "";
  $("auth-error").textContent = "";
}
function clearPrivate() {
  aiTicket++; modelTicket++; revision++;
  clearOutline();
  captureBusy = false; $("capture-form").inert = false;
  for (const dialog of document.querySelectorAll("dialog[open]")) dialog.close();
  for (const form of [$("capture-form"), $("edit-form")]) form.reset();
  for (const id of ["account-email","edit-original","edit-feedback","ai-preview","ai-message","edit-error","export-error","export-count",
    "review-detail","review-idea","review-position","review-error","selection-count","view-count","status","connect-message","list-message"]) $(id).textContent = "";
  $("pair-url").value = $("search").value = $("manual-prompt").value = "";
  $("pair-qr").width = 1;
  $("pair-controls").hidden = true;
  $("results").replaceChildren();
  $("tag-filter").replaceChildren(new Option("全部标签", ""));
  delete $("tag-filter").dataset.tags;
  for (const name of Object.keys(viewNames)) $("count-" + name).textContent = "0";
  clearUndo(); moving.clear();
  $("selection-bar").hidden = true;
  resetCaptureTools();
  $("workspace-menu").open = false;
  $("list-message").hidden = true;
  $("select-all").checked = false;
  selected.clear();
  cards = []; visible = []; reviewCards = []; exportItems = []; editBase = aiResult = pairUrl = null;
  view = "active"; online = false; rendered = "";
}
function changeUser(next, remember = true) {
  if (next && !next.accountKey) throw new Error("服务需要更新账户数据，请重启最新版本后再登录。");
  if (sameUser(user, next)) return;
  const previous = user || readLocal(activeKey, null);
  if (previous && !sameUser(previous, next)) removeLocal(snapshotKey(previous));
  if (user) {
    voiceHeld = false;
    $("voice-toggle").setAttribute("aria-pressed","false");
    feature()?.cancelVoice?.();
    try { bridge()?.postMessage({action:"voiceCancel"})?.catch?.(() => {}); } catch {}
  }
  epoch++; clearPrivate();
  user = next;
  if (remember) {
    if (next) { try { writeLocal(activeKey, {id: next.id, email: next.email, accountKey:next.accountKey}); } catch {} }
    else removeLocal(activeKey);
  }
  $("app-screen").hidden = !next;
  $("auth-screen").hidden = !!next;
  $("auth-password").value = "";
  $("auth-hint").textContent = "登录后查看和保存你的灵感。";
  if (next) {
    cards = readLocal(snapshotKey(next), []);
    $("account-email").textContent = next.email;
    $("account-email").title = next.email;
    $("voice-toggle").hidden = !bridge() && !feature()?.canRecord?.();
    $("organize-new").hidden = !canUseAI();
    $("model-settings").hidden = !canUseAI();
    $("capture-submit").disabled = false;
    setView("active");
  } else {
    $("auth-email").value = ""; register = false; updateAuthMode();
  }
}
function cacheCards() {
  try { writeLocal(snapshotKey(user), cards); }
  catch { toast("已保存到账号，浏览器空间不足，暂时无法更新离线副本。"); }
}
function accept(item, previousId) {
  revision++;
  const i = cards.findIndex((card) => String(card.id) === String(item.id));
  if (i < 0) cards.unshift(item); else cards[i] = item;
  if (previousId) {
    if (selected.delete(previousId)) selected.add(String(item.id));
    if (String(editBase?.id) === previousId) {
      editBase = item;
      $("edit-submit").disabled = $("edit-archive").disabled = false;
      $("edit-error").textContent = "";
    }
  }
  cacheCards(); render();
}
async function uploadQueue(owner, generation) {
  for (const entry of outbox(owner).reverse()) {
    if (!owned(owner, generation)) return;
    const record = await api("/api/ideas", "POST", entry.data, owner);
    if (!owned(owner, generation)) return;
    removeLocal(queuePrefix(owner) + entry.data.requestId);
    accept(record, "pending-" + entry.data.requestId);
  }
}
async function refresh() {
  if (reading || authBusy) return;
  reading = true;
  let generation = epoch;
  try {
    const session = await api("/api/session");
    if (generation !== epoch || authBusy) return;
    const lock = readLocal(lockKey, false);
    if (lock) {
      if (session.authorized) {
        if (!sameUser(session.user, lock)) return;
        await api("/api/logout", "POST", {}, lock);
      }
      if (epoch !== generation) return;
      removeLocal(lockKey);
      if (user) changeUser(null);
      return;
    }
    if (!session.authorized || !session.user) {
      if (user || readLocal(activeKey, null)) changeUser(null);
      return;
    }
    if (!sameUser(user, session.user)) changeUser(session.user);
    pairUrl = session.pairUrl || null;
    generation = epoch;
    const owner = user;
    await uploadQueue(owner, generation);
    if (!owned(owner, generation)) return;
    const before = revision;
    const result = await api("/api/ideas", "GET", undefined, owner);
    if (!owned(owner, generation)) return;
    if (before === revision && JSON.stringify(result.ideas) !== JSON.stringify(cards)) {
      cards = result.ideas;
      cacheCards();
    }
    online = true;
    $("retry-button").hidden = true; render();
  } catch (error) {
    if (generation !== epoch || authBusy) return;
    if (error.status === 401 || error.status === 403) {
      changeUser(null); $("auth-error").textContent = "登录状态已改变，请重新登录。"; return;
    }
    if (!user && !readLocal(lockKey, false) && (!error.status || error.status >= 500)) {
      const last = readLocal(activeKey, null);
      if (last?.accountKey && last.id && last.email) changeUser(last, false);
    }
    online = false;
    if (user) {
      $("retry-button").hidden = false; render();
      if (error.status) toast(error.message);
    } else if (!error.status) $("auth-error").textContent = "首次登录或注册需要连接服务。";
  } finally { reading = false; }
}
async function signIn(event) {
  event.preventDefault();
  if (authBusy) return;
  authBusy = true; epoch++;
  $("auth-submit").disabled = $("auth-toggle").disabled = true;
  $("auth-error").textContent = "";
  try {
    const result = await api(register ? "/api/register" : "/api/login", "POST", {
      email: $("auth-email").value.trim(), password: $("auth-password").value
    });
    removeLocal(lockKey); changeUser(result.user);
    online = true; render();
  } catch (error) { $("auth-error").textContent = error.message; }
  finally {
    authBusy = false;
    $("auth-submit").disabled = $("auth-toggle").disabled = false;
    void refresh();
  }
}
async function signOut() {
  if (!user || authBusy) return;
  const owner = user;
  const pending = outbox(owner).length;
  authBusy = true;
  removeLocal(snapshotKey(owner));
  try { writeLocal(lockKey, owner); } catch {}
  changeUser(null);
  try { await api("/api/logout", "POST", {}, owner); removeLocal(lockKey); }
  catch { $("auth-error").textContent = "此设备已退出工作区，联网后将结束服务器会话。"; }
  finally {
    authBusy = false;
    if (pending) $("auth-hint").textContent = "重新登录原账号后，此设备上待同步的灵感会继续上传。";
  }
}

function cardView(item) { return item.deleted ? "trash" : item.archived ? "archived" : "active"; }
function pinKeys(item) {
  const prefix = pinPrefix(user), keys = [prefix + item.id];
  // An offline draft can acquire its star before the server assigns it an id.
  if (!item.pending && item.requestId) keys.push(prefix + "pending-" + item.requestId);
  return keys;
}
function togglePin(item) {
  const keys = pinKeys(item);
  try {
    if (item.pinned) {
      for (const key of keys) localStorage.removeItem(key);
    } else writeLocal(keys[0], true);
  } catch { toast("这台设备暂时无法保存置顶设置。"); }
  render();
}
function moveButton(item, field, label, icon) {
  const button = document.createElement("button");
  button.type = "button"; button.className = "row-action";
  if (field === "deleted" && !item.deleted) button.classList.add("is-delete");
  button.dataset[field] = String(item.id);
  button.disabled = !!item.pending || moving.has(item.id);
  if (item.pending) button.title = "同步完成后即可操作";
  button.innerHTML = '<svg aria-hidden="true"><use href="#i-' + icon + '"/></svg>';
  button.append(label);
  return button;
}
function makeRow(item) {
  const row = document.createElement("li"), id = String(item.id);
  if (managing) {
    const check = document.createElement("input"); check.type = "checkbox";
    check.dataset.select = id; check.checked = selected.has(id);
    check.setAttribute("aria-label","选择灵感：" + item.idea.slice(0,40)); row.append(check);
  }
  const body = document.createElement("div"); body.className = "idea-body";
  const created = new Date(item.createdAt);
  if (item.createdAt && Number.isFinite(created.getTime())) {
    const date = document.createElement("time"); date.className = "idea-date";
    date.dateTime = created.toISOString(); date.textContent = dateFormat.format(created); body.append(date);
  }
  const open = document.createElement("button"); open.type = "button"; open.dataset.id = id;
  open.className = "idea-open"; open.textContent = item.idea; body.append(open); row.append(body);
  if (item.pending || (item.status && item.status !== "parked")) {
    const badge = document.createElement("span"); badge.className = item.pending ? "pending-label" : "state-badge";
    badge.textContent = item.pending ? "待同步" : stateText[item.status]; body.append(badge);
  }
  const menu = document.createElement("details"); menu.className = "menu row-menu";
  menu.innerHTML = '<summary class="icon-btn" aria-label="灵感操作"><svg aria-hidden="true"><use href="#i-more"/></svg></summary><div class="menu-list"><button type="button">复制推进提示词</button><button type="button">导出这条</button></div>';
  menu.querySelector("summary").dataset.rowMore = id;
  const [copy, save] = menu.querySelectorAll("button"); copy.dataset.prompt = id; save.dataset.export = id;
  const actions = document.createElement("div"); actions.className = "row-actions";
  if (cardView(item) === "active") {
    const star = document.createElement("button"); star.type = "button"; star.className = "row-action row-pin";
    star.dataset.pin = id; star.title = item.pinned ? "取消置顶" : "置顶";
    star.setAttribute("aria-label", star.title); star.setAttribute("aria-pressed", String(item.pinned));
    star.innerHTML = '<svg aria-hidden="true"><use href="#i-star"/></svg>'; actions.append(star);
  }
  if (!item.deleted) actions.append(moveButton(item,"archived",item.archived ? "移回" : "归档",item.archived ? "restore" : "archive"));
  actions.append(moveButton(item,"deleted",item.deleted ? "恢复" : "删除",item.deleted ? "restore" : "trash"), menu);
  row.append(actions);
  return row;
}
function selectionInfo() {
  $("selection-bar").hidden = selected.size === 0;
  $("outline-selected").hidden = selected.size < 2 || view === "trash" || !canUseAI();
  $("selection-count").textContent = "已选 " + selected.size + " 条";
  const count = visible.filter((item) => selected.has(String(item.id))).length;
  $("select-all").checked = count > 0 && count === visible.length;
  $("select-all").indeterminate = count > 0 && count < visible.length;
}
function render() {
  if (!user) return;
  const all = allCards(), pending = all.filter((c) => c.pending).length;
  connection(pending ? pending + " 条待同步" : online ? "已同步" : "离线", online && !pending ? "online" : "offline");
  const list = all.filter((item) => cardView(item) === view);
  const ids = new Set(list.map((c) => String(c.id)));
  for (const id of selected) if (!ids.has(id)) selected.delete(id);
  const tags = [...new Set(list.flatMap((c) => c.tags || []))].sort((a, b) => a.localeCompare(b));
  const filter = $("tag-filter"), previous = filter.value;
  if (JSON.stringify(tags) !== filter.dataset.tags) {
    filter.replaceChildren(new Option("全部标签", ""), ...tags.map((tag) => new Option(tag, tag)));
    filter.dataset.tags = JSON.stringify(tags);
    filter.value = tags.includes(previous) ? previous : "";
  }
  const query = $("search").value.trim().toLowerCase();
  visible = list.filter((item) => (!filter.value || item.tags?.includes(filter.value)) &&
    [item.idea, item.source, item.nextStep, item.original, item.notes, ...(item.tags || [])].some((v) => v?.toLowerCase().includes(query)));
  if (view === "active") {
    visible = visible.map(item => ({...item, pinned: pinKeys(item).some(key => readLocal(key, false) === true)}));
    visible.sort((a, b) => Number(b.pinned) - Number(a.pinned));
  }
  for (const name of Object.keys(viewNames)) $("count-" + name).textContent = all.filter((item) => cardView(item) === name).length;
  $("view-count").textContent = visible.length + " 条";
  const signature = JSON.stringify([visible, [...selected], [...moving], managing]);
  if (signature !== rendered) {
    const focused = document.activeElement?.dataset || {};
    $("results").replaceChildren(...visible.map(makeRow)); rendered = signature;
    for (const name of ["id","prompt","select","pin","archived","deleted","export"]) {
      if (focused[name]) $("results").querySelector('[data-' + name + '="' + CSS.escape(focused[name]) + '"]')?.focus({preventScroll:true});
    }
  }
  selectionInfo();
  $("list-message").textContent = visible.length ? "" : query || filter.value ? "没有匹配的灵感。" :
    {active:"写下第一条灵感，它会出现在这里。", archived:"还没有归档的灵感。", trash:"回收站是空的。"}[view];
  $("list-message").hidden = !!visible.length;
  if ($("review-dialog").open) {
    const previous = reviewIndex;
    while (reviewCards[reviewIndex] && !cards.some((card) => card.id === reviewCards[reviewIndex].id && cardView(card) === "active")) reviewIndex++;
    if (previous !== reviewIndex) showReview();
  }
}
function setView(value) {
  view = value;
  for (const name of Object.keys(viewNames)) $("tab-" + name).setAttribute("aria-pressed", String(name === view));
  $("view-title").textContent = viewNames[view];
  $("capture-form").hidden = view !== "active";
  $("workspace-menu").open = false;
  setManaging(false);
}
function clearUndo() {
  clearTimeout(undoTimer); undo = null;
  $("undo-bar").hidden = true; $("undo-message").textContent = "";
}
function offerUndo(record, field) {
  clearUndo();
  undo = {record, field};
  $("status").textContent = "";
  $("undo-message").textContent = record.deleted ? "已移入回收站" : field === "deleted" ? "已恢复到" + viewNames[cardView(record)] :
    record.archived ? "已归档" : "已移回我的灵感";
  $("undo-bar").hidden = false;
  undoTimer = setTimeout(clearUndo, 9000);
}
async function moveCard(item, field, undoing = false) {
  if (!user || item.pending || moving.has(item.id)) return;
  const owner = user, generation = epoch, previous = undo;
  moving.add(item.id); render();
  try {
    const saved = await api("/api/ideas/" + item.id, "PATCH", {version:item.version, [field]:!item[field]}, owner);
    if (!owned(owner, generation)) return;
    accept(saved);
    if (!undoing) offerUndo(saved,field);
    else {
      if (undo === previous) clearUndo();
      toast("已撤销");
    }
  } catch (error) {
    if (!owned(owner, generation)) return;
    if (error.current) {
      accept(error.current);
      if (undoing && undo === previous) clearUndo();
      toast("这条灵感已更新，请核对后重新操作。");
    } else if (field === "deleted" && error.status === 400 && !Object.hasOwn(item,"deleted")) {
      toast("当前服务暂不支持回收站，请更新并重新启动服务。");
    } else toast(error.message);
  } finally {
    if (owned(owner,generation)) { moving.delete(item.id); render(); }
  }
}
function setManaging(value) {
  managing = value;
  $("manage-panel").hidden = !value;
  $("manage-toggle").setAttribute("aria-expanded", String(value));
  $("manage-toggle").textContent = value ? "完成" : "管理";
  if (!value) { $("tag-filter").value = $("search").value = ""; selected.clear(); }
  render();
}
function showField(id, visible, focus = false) {
  $(id + "-field").hidden = !visible;
  $("add-" + id).hidden = visible;
  if (focus && visible) $(id).focus();
}
function resetCaptureTools() {
  captureRetries = new WeakMap();
  quickOriginal = null; clearQuickPreview();
  $("capture-details").open = false;
  for (const field of ["new-source","new-next","new-tags"]) showField(field, false);
}
function fieldValues(prefix) {
  const tags = [...new Set($(prefix + "-tags").value.split(/[,，\n]/).map((x) => x.trim()).filter(Boolean))];
  if (tags.length > 16 || tags.some((t) => [...t].length > 40)) throw new Error("最多可设 16 个标签，每个标签最多 40 个字符。");
  const idea = $(prefix + "-idea").value.trim();
  if (!idea) throw new Error("先写下一句想法。");
  const card = {idea, source: $(prefix + "-source").value.trim(), nextStep: $(prefix + "-next").value.trim(), tags,
    status: prefix === "edit" ? $("edit-state").value : "parked", notes: prefix === "edit" ? $("edit-notes").value.trim() : ""};
  for (const key of ["idea","source","nextStep","notes"]) {
    if ([...card[key]].length > 20000) throw new Error(labels[key] + "最多可写 20000 个字符。");
  }
  return card;
}
async function saveCaptureEntry(key, data, createdAt, owner, generation) {
  let attempt = captureRetries.get(key);
  if (!attempt) {
    try {
      writeLocal(queuePrefix(owner) + data.requestId, {data, createdAt});
      return;
    } catch {
      // Replay this exact creation if a direct response is lost, even if storage becomes available again.
      attempt = {create:data, base:data};
      captureRetries.set(key, attempt);
    }
  }
  let record = await api("/api/ideas", "POST", attempt.create, owner);
  if (!owned(owner, generation)) return;
  if (record.archived || record.deleted) throw new Error("这条灵感已经归档或删除。请先在列表中核对。");
  const patch = {};
  const equal = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  for (const field of Object.keys(labels)) {
    const wasSent = attempt.sent && Object.hasOwn(attempt.sent, field);
    if (wasSent && equal(record[field], attempt.sent[field])) {
      attempt.base = {...attempt.base, [field]:record[field]};
    }
    if (equal(data[field], record[field]) || (!wasSent && equal(data[field], attempt.base[field]))) continue;
    if (!equal(record[field], attempt.base[field])) {
      throw new Error("另一端已修改" + labels[field] + "。请核对列表里的版本，再决定如何保留草稿。");
    }
    patch[field] = data[field];
  }
  if (Object.keys(patch).length) {
    attempt.sent = patch;
    record = await api("/api/ideas/" + record.id, "PATCH", {...patch, version:record.version}, owner);
    if (!owned(owner, generation)) return;
  }
  accept(record); captureRetries.delete(key);
}
async function saveNew(draft, original, rows = [], singleKey = $("capture-form")) {
  if (!user || captureBusy) return false;
  const owner = user, generation = epoch;
  const now = Date.now();
  const entries = rows.length ? rows.map((row, index) => {
    const idea = row.querySelector("textarea").value.trim();
    if (!idea || [...idea].length > 20000) throw new Error("每条选中的灵感需要有正文，最多 20000 字。");
    return {row, data:{...draft, idea, original, requestId:row.dataset.requestId}, createdAt:new Date(now - index).toISOString()};
  }).reverse() : [{data:{...draft, original, requestId:captureRetries.get(singleKey)?.create.requestId || newId()}, createdAt:new Date(now).toISOString()}];
  const form = $("capture-form");
  captureBusy = true; form.inert = true; $("capture-submit").disabled = true;
  try {
    for (const {row, data, createdAt} of entries) {
      if (!owned(owner, generation)) return false;
      await saveCaptureEntry(row || singleKey, data, createdAt, owner, generation);
      if (!owned(owner, generation)) return false;
      row?.remove();
    }
    if (!$("quick-split").childElementCount) {
      form.reset(); resetCaptureTools();
      setView("active");
      try { bridge()?.postMessage({action: "captureSaved"})?.catch?.(() => {}); } catch {}
    } else {
      $("quick-ai-message").textContent = "已保存所选灵感，还可以继续编辑其余草稿。";
    }
    toast((online ? "已保存" : "已离线保存") + (rows.length ? " " + rows.length + " 条灵感" : "灵感"));
    return true;
  } finally {
    if (owned(owner, generation)) {
      form.inert = false; captureBusy = false;
      updateQuickSave(); render(); void refresh();
    }
  }
}
async function createIdea(event) {
  event.preventDefault();
  const generation = epoch;
  try {
    const rows = [...$("quick-split").children].filter(row => row.querySelector("input").checked);
    if (!$("quick-split").hidden && !rows.length) return;
    await saveNew(fieldValues("new"), quickOriginal ?? $("new-idea").value, rows);
  } catch (error) {
    if (epoch === generation) toast(error.message + " 未保存的草稿仍可编辑。");
  }
}
function showEditor(item) {
  editBase = item; aiResult = null; aiTicket++; modelTicket++;
  $("edit-form").reset();
  for (const [field, id] of [["idea","edit-idea"],["source","edit-source"],["nextStep","edit-next"],["notes","edit-notes"]]) $(id).value = item[field] || "";
  $("edit-tags").value = (item.tags || []).join("，"); $("edit-state").value = item.status || "parked";
  $("edit-original").textContent = item.original ?? item.idea;
  $("edit-extras").hidden = $("edit-tools").hidden = true;
  $("edit-more").setAttribute("aria-expanded", "false"); $("edit-more").textContent = "更多";
  $("open-edit-tools").setAttribute("aria-expanded","false");
  document.querySelectorAll("#edit-extras .edit-section").forEach((el) => { el.hidden = true; });
  document.querySelector('[data-edit-panel="ai"]').hidden = !canUseAI();
  showField("edit-source", !!item.source); showField("edit-next", !!item.nextStep);
  $("ai-message").textContent = $("edit-feedback").textContent = ""; $("ai-preview").hidden = $("ai-apply").hidden = true;
  $("ai-run").disabled = false;
  $("edit-title").textContent = "编辑灵感";
  $("edit-archive").textContent = item.archived ? "移回停放中" : "归档";
  $("edit-archive").hidden = !!item.deleted;
  $("edit-submit").textContent = "保存";
  $("edit-submit").disabled = $("edit-archive").disabled = !!item.pending;
  $("edit-error").textContent = item.pending ? "已离线保存。完成同步后即可修改这条灵感。" : "";
  $("edit-dialog").showModal();
}
function editorCard() { return {...editBase, ...fieldValues("edit"), original: editBase.original ?? editBase.idea}; }
function showConflict(current, draft) {
  const other = [];
  const fields = {idea:"edit-idea",source:"edit-source",nextStep:"edit-next",tags:"edit-tags",notes:"edit-notes",status:"edit-state"};
  for (const [key, id] of Object.entries(fields)) {
    const original = JSON.stringify(editBase[key]), mine = JSON.stringify(draft[key]), theirs = JSON.stringify(current[key]);
    if (original === mine) $(id).value = key === "tags" ? (current.tags || []).join("，") : current[key] || "";
    else if (original !== theirs && mine !== theirs) other.push(labels[key] + "（另一端）：" + (current[key] || "空白"));
  }
  editBase = current; accept(current);
  $("edit-archive").textContent = current.archived ? "移回停放中" : "归档";
  $("edit-archive").hidden = !!current.deleted;
  $("edit-error").textContent = ["另一端刚修改了这条灵感。请核对草稿，再保存。", ...other].join("\n");
}
async function saveEdit(move = false) {
  if (!user || !editBase || $("edit-submit").disabled) return;
  const owner = user, generation = epoch, base = editBase, form = $("edit-form");
  let draft;
  try { draft = fieldValues("edit"); } catch (error) { $("edit-error").textContent = error.message; return; }
  const controls = [...form.elements].filter((el) => !el.disabled);
  controls.forEach((el) => { el.disabled = true; });
  const closer = $("edit-dialog").querySelector("[data-close-dialog]"); closer.disabled = true;
  try {
    if (base.unsaved) await saveNew(draft, base.original, [], base);
    else {
      const patch = Object.fromEntries(Object.entries(draft).filter(([key, val]) => JSON.stringify(val) !== JSON.stringify(base[key])));
      if (move) patch.archived = !base.archived;
      if (Object.keys(patch).length) {
        const rec = await api("/api/ideas/" + base.id, "PATCH", {...patch, version: base.version}, owner);
        if (!owned(owner, generation) || editBase !== base) return;
        accept(rec); if (move) offerUndo(rec,"archived"); else toast("修改已保存");
      }
    }
    if (owned(owner, generation)) $("edit-dialog").close();
  } catch (error) {
    if (!owned(owner, generation) || editBase !== base) return;
    if (error.status === 409 && error.current) showConflict(error.current, draft);
    else $("edit-error").textContent = error.message;
  } finally { controls.forEach((el) => { el.disabled = false; }); closer.disabled = false; }
}

function openReview() {
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  const eligible = cards.filter((item) => cardView(item) === "active" && (!item.status || item.status === "parked") &&
    (!item.reviewedAt || Date.parse(item.reviewedAt) < cutoff));
  const age = (item) => item.reviewedAt || item.createdAt || "";
  eligible.sort((a, b) => age(a).localeCompare(age(b)));
  const pool = eligible.slice(0, Math.max(3, Math.ceil(eligible.length / 2)));
  reviewCards = [];
  while (reviewCards.length < 3 && pool.length) reviewCards.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
  reviewIndex = 0; showReview(); $("review-dialog").showModal();
}
function showReview() {
  const card = reviewCards[reviewIndex];
  $("review-error").textContent = ""; $("review-detail").replaceChildren(); $("review-actions").hidden = !card;
  $("review-position").textContent = card ? "本轮 " + (reviewIndex + 1) + " / " + reviewCards.length : "";
  $("review-idea").textContent = card ? card.idea : reviewCards.length ? "这轮回顾已完成。" : "暂时没有待回顾的灵感。";
  if (!card) return;
  for (const key of ["source","nextStep"]) if (card[key]) {
    const dt = document.createElement("dt"), dd = document.createElement("dd");
    dt.textContent = labels[key]; dd.textContent = card[key]; $("review-detail").append(dt, dd);
  }
}
async function decideReview(action) {
  const item = reviewCards[reviewIndex];
  if (!item || !user) return;
  const owner = user, generation = epoch;
  const buttons = [...$("review-actions").querySelectorAll("button")];
  if (buttons.some((b) => b.disabled)) return;
  buttons.forEach((b) => { b.disabled = true; });
  try {
    const patch = {version:item.version, reviewedAt:true};
    if (action === "start") patch.status = "active";
    if (action === "archive") patch.archived = true;
    const rec = await api("/api/ideas/" + item.id, "PATCH", patch, owner);
    if (!owned(owner, generation)) return;
    accept(rec);
    if (reviewCards[reviewIndex] === item) { reviewIndex++; showReview(); }
  } catch (error) {
    if (!owned(owner, generation) || reviewCards[reviewIndex] !== item) return;
    if (error.current) {
      reviewCards[reviewIndex] = error.current; accept(error.current); showReview();
      $("review-error").textContent = cardView(error.current) === "active" ? "这条灵感已在另一端更新，请重新核对。" : "这条灵感已移出当前回顾。";
    } else $("review-error").textContent = error.message;
  } finally { buttons.forEach((b) => { b.disabled = false; }); }
}
function preferredModel() {
  const choice = readLocal(modelKey, {});
  return {provider: choice.provider === "lmstudio" ? "lmstudio" : "ollama", model: choice.model || ""};
}
async function resolveModel(owner, current) {
  const preferred = preferredModel();
  const providers = [preferred.provider, preferred.provider === "ollama" ? "lmstudio" : "ollama"];
  if (feature().canDownloadModel()) providers.push("builtin");
  for (const provider of providers) {
    if (!current()) return null;
    let models;
    try { models = await feature().models(provider, owner); } catch { continue; }
    if (!current()) return null;
    if (models.length) return {provider, model:provider === preferred.provider && models.includes(preferred.model) ? preferred.model : models[0]};
  }
  throw new Error(feature().canDownloadModel() ? "还没有可用模型。可下载离线模型，或复制提示词给常用的 AI。" : "暂未连接本地模型。可复制提示词，粘贴到你常用的 AI。");
}
function rememberModel() {
  if (!$("settings-model").value) return;
  try { writeLocal(modelKey, {provider:$("settings-provider").value, model:$("settings-model").value}); } catch {}
}
async function loadModels() {
  if (!user || !canUseAI() || !$("model-dialog").open) return;
  const ticket = ++modelTicket, provider = $("settings-provider").value, previous = preferredModel();
  $("settings-model").replaceChildren(); $("settings-message").textContent = "正在读取本机模型…";
  try {
    const models = await feature().models(provider, user);
    if (modelTicket !== ticket || !$("model-dialog").open) return;
    $("settings-model").replaceChildren(...models.map((name) => new Option(name, name)));
    if (previous.provider === provider && models.includes(previous.model)) $("settings-model").value = previous.model;
    $("settings-message").textContent = models.length ? "" : "请先启动服务并加载模型，然后刷新列表。";
    rememberModel();
  } catch (error) { if (modelTicket === ticket) $("settings-message").textContent = error.message + " 启动服务后刷新列表。"; }
}
function openModelSettings() {
  $("settings-install").hidden = !feature().canDownloadModel();
  $("workspace-menu").open = false; $("settings-provider").value = preferredModel().provider;
  $("model-dialog").showModal(); void loadModels();
}
function updateQuickSave() {
  const splitting = !$("quick-split").hidden;
  const count = $("quick-split").querySelectorAll("input:checked").length;
  $("capture-save-label").textContent = splitting ? "保存 " + count + " 条" : "保存";
  $("capture-submit").disabled = !user || captureBusy || (splitting && !count);
}
function showSplitIdeas(ideas) {
  const rows = ideas.map((idea, index) => {
    const row = document.createElement("div"), check = document.createElement("input"), input = document.createElement("textarea");
    row.className = "split-row"; row.dataset.requestId = newId();
    check.type = "checkbox"; check.checked = true; check.setAttribute("aria-label", "选择第 " + (index + 1) + " 条灵感");
    input.rows = 2; input.maxLength = 20000; input.value = idea;
    input.setAttribute("aria-label", "第 " + (index + 1) + " 条灵感正文");
    row.append(check, input);
    return row;
  });
  $("quick-split").replaceChildren(...rows); $("quick-split").hidden = false;
  $("new-idea").readOnly = true; $("voice-toggle").disabled = true;
  $("quick-ai-message").textContent = "拆成了 " + ideas.length + " 条灵感，可修改后勾选保存。";
  if (["new-source","new-next","new-tags"].some(id => $(id).value.trim())) $("quick-ai-message").textContent += " 补充信息会附在每条灵感上。";
  $("quick-ai-dismiss").textContent = "保留为一条"; updateQuickSave();
}
function clearQuickPreview() {
  quickTicket++; quickSuggestion = null;
  $("quick-ai").hidden = true; $("quick-ai-message").textContent = $("quick-ai-preview").textContent = "";
  $("quick-split").replaceChildren(); $("quick-split").hidden = true;
  $("new-idea").readOnly = false; $("voice-toggle").disabled = false;
  $("quick-ai-dismiss").textContent = "保留原稿"; updateQuickSave();
  for (const id of ["quick-ai-preview","quick-ai-apply","quick-ai-dismiss","quick-ai-undo","quick-ai-settings","quick-ai-copy","quick-ai-install"]) $(id).hidden = true;
  $("organize-new").disabled = false;
}
async function quickClean() {
  const input = $("new-idea"), raw = input.value, owner = user, generation = epoch;
  if (!raw.trim()) { input.focus(); input.reportValidity(); return; }
  clearQuickPreview();
  const ticket = quickTicket, current = () => owned(owner,generation) && ticket === quickTicket && raw === input.value;
  $("quick-ai").hidden = false; $("quick-ai-message").textContent = "正在整理…";
  $("quick-ai-dismiss").hidden = false; $("organize-new").disabled = true;
  try {
    const selectedModel = await resolveModel(owner,current);
    if (!selectedModel || !current()) return;
    const card = {idea:raw, source:$("new-source").value, nextStep:$("new-next").value};
    const answer = await feature().runAI(selectedModel.provider, selectedModel.model, "split", card, owner);
    if (!current()) return;
    const ideas = answer.ideas;
    if (!Array.isArray(ideas) || !ideas.length || ideas.length > 12 ||
        ideas.some(idea => typeof idea !== "string" || !idea.trim() || [...idea].length > 20000)) {
      throw new Error("模型未返回可保存的整理稿。你可以保留原稿或重试。");
    }
    if (ideas.length > 1) { showSplitIdeas(ideas); return; }
    const text = ideas[0].trim();
    if (text === raw.trim()) { clearQuickPreview(); toast("这句话可以直接保存。"); return; }
    quickSuggestion = {before:raw, text};
    $("quick-ai-message").textContent = "整理预览"; $("quick-ai-preview").textContent = text;
    $("quick-ai-preview").hidden = $("quick-ai-apply").hidden = false;
  } catch (error) {
    if (current()) {
      $("quick-ai-message").textContent = error.message;
      $("quick-ai-settings").hidden = $("quick-ai-copy").hidden = false;
      $("quick-ai-install").hidden = !feature().canDownloadModel();
      $("quick-ai-dismiss").hidden = true;
    }
  } finally { if (current()) $("organize-new").disabled = !$("quick-split").hidden; }
}
function acceptQuickPreview() {
  if (!quickSuggestion || $("new-idea").value !== quickSuggestion.before) return;
  quickOriginal ??= quickSuggestion.before;
  $("new-idea").value = quickSuggestion.text;
  $("quick-ai-preview").hidden = $("quick-ai-apply").hidden = $("quick-ai-dismiss").hidden = true;
  $("quick-ai-message").textContent = "已采用，原文会随灵感保存。"; $("quick-ai-undo").hidden = false;
}
function openModelDownload() {
  $("download-model-dialog").showModal();
  void updateModelDownload(false);
}
async function updateModelDownload(start) {
  clearTimeout(downloadPoll);
  const dialog = $("download-model-dialog"), text = $("download-model-status"), button = $("download-model-start"), bar = $("download-model-progress");
  const ticket = ++downloadTicket, owner = user, generation = epoch;
  const current = () => ticket === downloadTicket && dialog.open && owned(owner,generation);
  button.disabled = true;
  if (bar.hidden) text.textContent = start ? "正在开始下载…" : "正在检查模型…";
  try {
    const info = await (start ? feature().managedInstall(owner) : feature().managedStatus(owner));
    if (!current()) return;
    const size = (info.total / 1e9).toFixed(2) + " GB";
    bar.hidden = info.state !== "downloading";
    button.hidden = !info.supported || ["downloading","ready"].includes(info.state);
    button.textContent = info.state === "error" ? "重试下载" : "下载到这台电脑";
    if (!info.supported) text.textContent = "此系统暂不支持内置模型。可连接 Ollama 或 LM Studio，或复制提示词。";
    else if (info.state === "ready") text.textContent = info.name + " 已就绪。现在可以离线整理灵感。";
    else if (info.state === "downloading") {
      bar.max = info.total; bar.value = info.bytes;
      text.textContent = "正在下载 " + Math.floor(100 * info.bytes / info.total) + "%，共 " + size + "。关闭此窗口后会继续下载。";
      downloadPoll = setTimeout(() => { if (current()) void updateModelDownload(false); }, 1000);
    } else text.textContent = (info.error ? info.error + " " : "") + info.name + "，含运行组件共 " + size + "。下载后即可在本机离线整理。";
    button.disabled = false;
  } catch (error) {
    if (current()) { text.textContent = error.message; button.hidden = bar.hidden = true; }
  }
}
function undoQuickPreview() {
  if (!quickSuggestion || $("new-idea").value !== quickSuggestion.text) return;
  $("new-idea").value = quickSuggestion.before;
  if ($("new-idea").value === quickOriginal) quickOriginal = null;
  clearQuickPreview(); $("new-idea").focus();
}
function showEditPanel(panel) {
  $("edit-tools").hidden = true; $("open-edit-tools").setAttribute("aria-expanded","false");
  document.querySelectorAll("#edit-extras .edit-section").forEach((el) => { el.hidden = el.id !== panel + "-section"; });
}
async function genAI() {
  if (!editBase || $("ai-run").disabled) return;
  const ticket = ++aiTicket, mode = $("ai-mode").value;
  aiResult = null; $("ai-apply").hidden = $("ai-preview").hidden = true; $("ai-run").disabled = true;
  $("ai-message").textContent = "本地模型正在生成…";
  try {
    const item = editorCard();
    const context = mode === "clean" ? {...item, idea:item.original || item.idea} : item;
    const owner = user, model = await resolveModel(owner, () => ticket === aiTicket);
    if (!model || ticket !== aiTicket) return;
    const answer = await feature().runAI(model.provider, model.model, mode, context, owner);
    if (ticket !== aiTicket) return;
    const structured = mode === "clean" || mode === "card";
    const preview = structured
      ? ["idea","source","nextStep"].filter((k) => typeof answer[k] === "string" && answer[k].trim()).map((k) => labels[k] + "：" + answer[k]).join("\n\n") || answer.text
      : answer.text || answer.nextStep;
    if (!preview?.trim()) throw new Error("模型没有返回可用内容，请重试。");
    aiResult = {mode, answer, preview};
    $("ai-preview").textContent = preview; $("ai-preview").hidden = $("ai-apply").hidden = false;
    $("ai-apply").textContent = structured ? "采纳到草稿" : mode === "next" ? "采纳为下一步" : "加入推进笔记";
    $("ai-message").textContent = "预览已生成，可核对后采纳。";
  } catch (error) { if (ticket === aiTicket) $("ai-message").textContent = error.message; }
  finally { if (ticket === aiTicket) $("ai-run").disabled = false; }
}
function applyAI() {
  if (!aiResult) return;
  const {mode, answer, preview} = aiResult;
  if (mode === "card" || mode === "clean") {
    for (const [key, id] of [["idea","edit-idea"],["source","edit-source"],["nextStep","edit-next"]]) {
      if (typeof answer[key] === "string" && answer[key].trim()) $(id).value = answer[key];
    }
    if (!answer.idea && answer.text) $("edit-idea").value = answer.text;
    showField("edit-source", !!$("edit-source").value); showField("edit-next", !!$("edit-next").value);
  } else if (mode === "next") {
    if ([...preview].length > 20000) { $("ai-message").textContent = "建议超过 20000 字符，请重新生成较短的下一步。"; return; }
    $("edit-next").value = preview; showField("edit-next", true);
  } else {
    const notes = $("edit-notes"), merged = [notes.value.trim(), preview.trim()].filter(Boolean).join("\n\n");
    if ([...merged].length > 20000) { $("ai-message").textContent = "推进笔记将超过 20000 字符，请先缩短笔记。"; return; }
    notes.value = merged; showEditPanel("notes");
  }
  $("ai-message").textContent = "已加入当前草稿，保存后会同步。"; $("ai-apply").hidden = true; aiResult = null;
}
async function copyPrompt(item, mode) {
  const generation = epoch;
  try {
    if (!item) return;
    await feature().copyPrompt(item, mode);
    if (generation === epoch) toast("提示词已复制");
  } catch (error) {
    if (generation !== epoch) return;
    if (!feature()?.prompt || !item) { toast(error.message || "复制失败，请重试。"); return; }
    $("manual-prompt").value = feature().prompt(item, mode);
    $("prompt-dialog").showModal(); $("manual-prompt").select();
  }
}
function clearOutline() {
  outlineTicket++; outlineInput = "";
  $("outline-text").value = $("outline-message").textContent = "";
  for (const id of ["outline-text","outline-retry","outline-settings","outline-copy","outline-download"]) $(id).hidden = true;
}
function openOutline() {
  const items = allCards().filter(item => !item.deleted && selected.has(String(item.id)));
  if (items.length < 2) return;
  clearOutline();
  outlineInput = JSON.stringify(items.map(({idea,source,nextStep,tags,notes}) =>
    Object.fromEntries(Object.entries({idea,source,nextStep,tags,notes}).filter(([,value]) => value?.length))));
  $("outline-dialog").showModal();
  if ([...outlineInput].length > 20000) {
    $("outline-message").textContent = "所选内容超过本地模型的单次输入上限。请减少选择，或复制提示词。";
    $("outline-copy").hidden = false; return;
  }
  void generateOutline();
}
async function generateOutline() {
  const owner = user, generation = epoch, ticket = ++outlineTicket;
  const current = () => owned(owner,generation) && ticket === outlineTicket && $("outline-dialog").open;
  $("outline-message").textContent = "正在用本地模型整理所选灵感…";
  for (const id of ["outline-settings","outline-copy","outline-retry"]) $(id).hidden = true;
  try {
    const model = await resolveModel(owner,current);
    if (!model || !current()) return;
    const result = await feature().runAI(model.provider, model.model, "outline", {idea:outlineInput}, owner);
    if (!current()) return;
    if (typeof result.text !== "string" || !result.text.trim()) throw new Error("模型未生成提纲，请重试。");
    $("outline-text").value = result.text.trim();
    $("outline-message").textContent = "可以直接修改提纲，再导出 Markdown。";
    $("outline-text").hidden = $("outline-download").hidden = false;
  } catch (error) {
    if (!current()) return;
    $("outline-message").textContent = error.message;
    for (const id of ["outline-settings","outline-copy","outline-retry"]) $(id).hidden = false;
  }
}
async function downloadOutline() {
  const text = $("outline-text").value, ticket = outlineTicket;
  if (!text.trim()) { $("outline-text").focus(); return; }
  const current = () => ticket === outlineTicket && $("outline-dialog").open;
  try { await feature().exportOutline(text, current); }
  catch (error) { if (current()) $("outline-message").textContent = error.message; }
}
function openExport(items) {
  if (!items.length) return;
  exportItems = items; $("export-count").textContent = "已选择 " + items.length + " 条灵感";
  $("export-error").textContent = ""; $("export-dialog").showModal();
}
async function downloadExport(event) {
  event.preventDefault(); const generation = epoch, owner = user;
  $("download-export").disabled = true;
  try {
    await feature().exportIdeas(exportItems, $("export-format").value, $("with-original").checked, () => owned(owner, generation));
    if (epoch === generation) { $("export-dialog").close(); toast("已生成导出文件"); }
  } catch (error) { if (epoch === generation) $("export-error").textContent = error.message; }
  finally { $("download-export").disabled = false; }
}
function connectPhone() {
  const local = ["localhost","127.0.0.1","[::1]"].includes(location.hostname);
  const url = pairUrl || (!local && location.origin);
  $("pair-controls").hidden = !url;
  $("connect-message").textContent = url
    ? (url.startsWith("http://") ? "手机与电脑连入同一可信 Wi-Fi，扫码后登录同一个账号。手机要离线重开网页，需要通过 HTTPS 访问。" : "用手机扫码打开网页，并登录同一个账号。")
    : "当前工作区仅在这台电脑上可用。";
  if (url) {
    $("pair-url").value = url; $("pair-qr").hidden = true;
    try { window.drawPairCode($("pair-qr"), url); $("pair-qr").hidden = false; } catch {}
  }
  $("connect-dialog").showModal();
}
window.parkingQuickCapture = function () {
  if (!user || document.querySelector("dialog[open]") || captureBusy || !$("quick-split").hidden) return false;
  if (view !== "active") setView("active");
  $("new-idea").focus(); return true;
};
window.parkingOwnerToken = () => user ? pageNonce + "." + epoch + "." + user.accountKey : null;
window.parkingCapture = function (text, token) {
  if (token !== undefined && (!token || token !== window.parkingOwnerToken())) return false;
  if (typeof text !== "string" || !text.trim() || !window.parkingQuickCapture()) return false;
  const input = $("new-idea"), value = input.value + (input.value && !input.value.endsWith("\n") ? "\n" : "") + text;
  if (value.length > input.maxLength) return false;
  input.value = value; input.dispatchEvent(new Event("input", {bubbles:true})); input.setSelectionRange(value.length, value.length); return true;
};
window.parkingVoiceStatus = (message) => { if (typeof message === "string") toast(message); };
let voiceHeld = false;
function voiceStart(event) {
  if (voiceHeld || !user || $("voice-toggle").disabled || (!bridge() && !feature()?.canRecord?.()) || (event.type === "keydown" && !["Enter"," "].includes(event.key))) return;
  event.preventDefault(); voiceHeld = true; $("voice-toggle").setAttribute("aria-pressed","true");
  if (event.pointerId !== undefined) $("voice-toggle").setPointerCapture(event.pointerId);
  if (bridge()) bridge().postMessage({action:"voiceStart"});
  else {
    const token = window.parkingOwnerToken();
    const status = (msg) => { if (window.parkingOwnerToken() === token) window.parkingVoiceStatus(msg); };
    Promise.resolve(feature().voiceStart(token, (text) => window.parkingCapture(text,token), status, user)).catch((e) => status(e.message));
  }
}
function voiceStop() {
  if (!voiceHeld) return;
  voiceHeld = false; $("voice-toggle").setAttribute("aria-pressed","false");
  if (bridge()) bridge().postMessage({action:"voiceStop"});
  else feature()?.voiceStop?.();
}
$("voice-toggle").addEventListener("pointerdown", voiceStart);
$("voice-toggle").addEventListener("keydown", voiceStart);
for (const event of ["pointerup","pointercancel","lostpointercapture","keyup","blur"]) $("voice-toggle").addEventListener(event, voiceStop);
$("auth-form").addEventListener("submit", signIn);
$("auth-toggle").addEventListener("click", () => { register = !register; updateAuthMode(); });
$("logout").addEventListener("click", signOut);
$("capture-form").addEventListener("submit", createIdea);
$("edit-form").addEventListener("submit", (event) => { event.preventDefault(); void saveEdit(); });
$("edit-archive").addEventListener("click", () => void saveEdit(true));
$("edit-dialog").addEventListener("cancel", (e) => { if ($("edit-dialog").querySelector("[data-close-dialog]").disabled) e.preventDefault(); });
$("edit-dialog").addEventListener("close", () => { aiTicket++; modelTicket++; editBase = aiResult = null; });
$("organize-new").addEventListener("click", quickClean);
$("new-idea").addEventListener("input", () => { clearQuickPreview(); if (!$("new-idea").value) quickOriginal = null; });
$("quick-ai-apply").addEventListener("click", acceptQuickPreview);
$("quick-ai-dismiss").addEventListener("click", () => { clearQuickPreview(); $("new-idea").focus(); });
$("quick-split").addEventListener("change", updateQuickSave);
$("quick-ai-undo").addEventListener("click", undoQuickPreview);
$("model-settings").addEventListener("click", openModelSettings);
$("quick-ai-settings").addEventListener("click", openModelSettings);
$("quick-ai-install").addEventListener("click", openModelDownload);
$("settings-install").addEventListener("click", openModelDownload);
$("download-model-start").addEventListener("click", () => updateModelDownload(true));
$("download-model-dialog").addEventListener("close", () => { downloadTicket++; clearTimeout(downloadPoll); $("download-model-start").hidden = $("download-model-progress").hidden = true; });
$("quick-ai-copy").addEventListener("click", () => copyPrompt({idea:$("new-idea").value}, "split"));
$("settings-provider").addEventListener("change", loadModels); $("settings-model").addEventListener("change", rememberModel);
$("settings-refresh").addEventListener("click", loadModels);
$("ai-mode").addEventListener("change", () => {
  aiTicket++; aiResult = null; $("ai-run").disabled = false;
  $("ai-preview").hidden = $("ai-apply").hidden = true; $("ai-message").textContent = "";
});
$("edit-more").addEventListener("click", () => {
  const expanded = $("edit-extras").hidden;
  $("edit-extras").hidden = !expanded; $("edit-more").setAttribute("aria-expanded",String(expanded));
  $("edit-more").textContent = expanded ? "收起" : "更多";
});
$("open-edit-tools").addEventListener("click", () => {
  const expanded = $("edit-tools").hidden;
  $("edit-tools").hidden = !expanded; $("open-edit-tools").setAttribute("aria-expanded",String(expanded));
});
for (const button of document.querySelectorAll("[data-add]")) button.addEventListener("click", () => {
  if (button.closest("details")) button.closest("details").open = false;
  showField(button.dataset.add, true, true);
});
for (const button of document.querySelectorAll("[data-edit-panel]")) button.addEventListener("click", () => showEditPanel(button.dataset.editPanel));
$("manage-toggle").addEventListener("click", () => setManaging(!managing));
$("ai-run").addEventListener("click", genAI); $("ai-apply").addEventListener("click", applyAI);
$("copy-prompt").addEventListener("click", () => { try { void copyPrompt(editorCard(), $("prompt-mode").value); } catch (e) { toast(e.message); } });
$("export-one").addEventListener("click", () => {
  if (!editBase || editBase.unsaved) { toast("先停放这条想法，再导出已保存的版本。"); return; }
  openExport([allCards().find((card) => String(card.id) === String(editBase.id)) || editBase]);
});
$("export-selected").addEventListener("click", () => openExport(allCards().filter((item) => selected.has(String(item.id)))));
$("outline-selected").addEventListener("click", openOutline);
$("outline-dialog").addEventListener("close", clearOutline);
$("outline-retry").addEventListener("click", generateOutline);
$("outline-settings").addEventListener("click", openModelSettings);
$("outline-copy").addEventListener("click", () => copyPrompt({idea:outlineInput}, "outline"));
$("outline-download").addEventListener("click", downloadOutline);
$("clear-selected").addEventListener("click", () => { selected.clear(); render(); });
$("export-form").addEventListener("submit", downloadExport);
$("select-all").addEventListener("change", () => {
  for (const item of visible) if ($("select-all").checked) selected.add(String(item.id)); else selected.delete(String(item.id));
  render();
});
$("results").addEventListener("change", (e) => {
  const id = e.target.dataset.select;
  if (id) { if (e.target.checked) selected.add(id); else selected.delete(id); selectionInfo(); }
});
$("results").addEventListener("click", (e) => {
  const button = e.target.closest("button");
  if (!button) return;
  const item = visible.find((c) => String(c.id) === (button.dataset.id || button.dataset.prompt || button.dataset.export || button.dataset.archived || button.dataset.deleted || button.dataset.pin));
  if (!item) return;
  const menu = button.closest("details"); if (menu) menu.open = false;
  if (button.dataset.pin) togglePin(item);
  else if (button.dataset.archived) void moveCard(item,"archived");
  else if (button.dataset.deleted) void moveCard(item,"deleted");
  else if (button.dataset.id) showEditor(item);
  else if (button.dataset.export) openExport([item]);
  else void copyPrompt(item,"next");
});
document.addEventListener("click", (event) => {
  for (const menu of document.querySelectorAll("details.menu[open]")) {
    if (!menu.contains(event.target) || event.target.closest("button")) menu.open = false;
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  const menu = document.querySelector("details.menu[open]");
  if (menu) { menu.open = false; menu.querySelector("summary").focus(); }
});
for (const name of Object.keys(viewNames)) $("tab-" + name).addEventListener("click", () => setView(name));
$("undo-action").addEventListener("click", () => { if (undo) void moveCard(undo.record, undo.field, true); });
$("search").addEventListener("input", render); $("tag-filter").addEventListener("change", render);
$("review-button").addEventListener("click", openReview);
for (const action of ["start","later","archive"]) $("review-" + action).addEventListener("click", () => void decideReview(action));
$("connect-button").addEventListener("click", connectPhone);
$("copy-url").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("pair-url").value); toast("链接已复制"); }
  catch { $("pair-url").select(); $("connect-message").textContent = "链接已选中，可手动复制。"; }
});
for (const close of document.querySelectorAll("[data-close-dialog]")) close.addEventListener("click", () => close.closest("dialog").close());
$("retry-button").addEventListener("click", refresh);
function protectVisibleAccount() {
  if (user && (!sameUser(user, readLocal(activeKey,null)) || readLocal(lockKey,false))) changeUser(null, false);
}
if (location.protocol !== "file:") {
  $("file-entry").hidden = true;
  $("auth-screen").hidden = false;
  $("app-manifest").rel = "manifest";
  window.addEventListener("online", refresh);
  window.addEventListener("offline", () => { online = false; render(); });
  window.addEventListener("storage", (event) => {
    if (event.key === activeKey || event.key === lockKey) {
      protectVisibleAccount(); void refresh();
    } else if (user && event.key?.startsWith(queuePrefix(user))) { render(); void refresh(); }
    else if (user && event.key?.startsWith(pinPrefix(user))) render();
  });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { protectVisibleAccount(); void refresh(); } else voiceStop(); });
  window.addEventListener("pageshow", (e) => { if (e.persisted) { protectVisibleAccount(); void refresh(); } });
  if ("serviceWorker" in navigator && window.isSecureContext) navigator.serviceWorker.register("/sw.js").catch(() => {});
  setInterval(() => { if (!document.hidden) void refresh(); }, 3500);
  updateAuthMode(); void refresh();
}
