"use strict";

const Garage = (() => {
  const find = id => document.getElementById(id);
  const bays = find("bays"), hint = find("bay-hint"), results = find("results");
  const prefix = index => index < 26 ? String.fromCharCode(65+index) : String(index+1) + "·";
  const number = index => prefix(Math.floor(index / 6)) + String((index%6)+1).padStart(2,"0");
  let page = 0, notes = [], last = "", arrival = null, changing = false, hintTimer, pair = null;
  const compact = matchMedia("(max-width: 820px)");
  const fleet = new Map();
  function assignCars(all) {
    fleet.clear();
    const ordered = all.slice().sort((a,b) => a.createdAt.localeCompare(b.createdAt) || String(a.requestId).localeCompare(String(b.requestId)));
    ordered.forEach((item,rank) => fleet.set(item.requestId || item.id,[4,2,0,5,3,1][rank%6]));
  }
  function fitCar(el, note) {
    const type = fleet.get(note.requestId || note.id) ?? 0;
    el.style.setProperty("--cx",[12.5,50,87.5][type%3]+"%");
    el.style.setProperty("--cy",type < 3 ? "0%" : "100%");
    el.dataset.vehicle = String(type);
  }
  const rowFor = index => results.querySelector('[data-bay="' + index + '"]');
  function clearHover() {
    clearTimeout(hintTimer);
    for (const el of document.querySelectorAll(".at-bay")) el.classList.remove("at-bay");
    hint.hidden = true; hint.textContent = "";
  }
  function highlight(index, fromCar) {
    const note = notes[index];
    if (!note) return;
    const desired = Math.floor(index/6);
    if (desired !== page && !fromCar && !pair) { page = desired; paint(); }
    clearHover();
    const row = rowFor(index), bay = bays.querySelector('[data-slot="' + index + '"]');
    if (!bay) return;
    row?.classList.add("at-bay"); bay.classList.add("at-bay");
    if (fromCar && !pair) {
      hint.textContent = note.idea;
      hint.dataset.side = index % 2 ? "right" : "left";
      hint.style.setProperty("--y", [28.43,50,71.57][Math.floor((index % 6) / 2)] + "%");
      hint.hidden = false;
    }
  }
  function paint() {
    clearHover();
    const total = Math.max(1,Math.ceil(notes.length / 6));
    page = Math.max(0, Math.min(page,total-1));
    const count = Math.min(6,notes.length - page*6);
    find("zone").textContent = compact.matches ? "查看 " + prefix(page) + " 区 " + count + " 条 ↓" : prefix(page) + " 区   " + (page+1) + " / " + total;
    find("zone").setAttribute("aria-label","定位到 " + prefix(page) + " 区的 " + count + " 条灵感");
    find("previous-lot").disabled = find("next-lot").disabled = total < 2;
    find("zone").parentElement.hidden = !!pair || total < 2;
    find("thread-word").hidden = !pair;
    if (pair) find("wire").removeAttribute("hidden"); else find("wire").setAttribute("hidden","");
    find("thread-word").textContent = pair?.word || "";
    find("vacancy").hidden = !!notes.length;
    bays.hidden = !notes.length;
    const fresh = document.createDocumentFragment();
    for (let slot=0; slot<6; slot++) {
      const linked = compact.matches ? [1,4] : [0,5];
      if (pair && !linked.includes(slot)) {
        const blank = document.createElement("div"); blank.className = "slot empty-slot"; fresh.append(blank); continue;
      }
      const index = pair ? pair.indices[linked.indexOf(slot)] : 6*page + slot;
      const note = notes[index];
      const btn = document.createElement("button"), plate = document.createElement("span");
      btn.type = "button"; btn.className = "slot " + (slot%2 ? "right" : "left");
      btn.dataset.slot = index;
      btn.style.setProperty("--row",Math.floor(slot/2)-1);
      plate.className = "stencil"; plate.textContent = number(index);
      btn.append(plate);
      if (note) {
        const car = document.createElement("span");
        car.className = "car"; car.setAttribute("aria-hidden","true");
        fitCar(car, note);
        if (arrival && note.requestId === arrival) btn.classList.add("arrived");
        btn.setAttribute("aria-label",number(index) + "，打开" + note.idea.slice(0,52));
        btn.append(car);
        btn.addEventListener("click", () => {
          clearHover();
          rowFor(index)?.querySelector(".idea-open")?.click();
        });
        btn.addEventListener("pointerenter",e => { if (e.pointerType !== "touch") highlight(index,true); });
        btn.addEventListener("mouseleave",clearHover);
        btn.addEventListener("focus",() => {if (btn.matches(":focus-visible")) highlight(index,true);});
        btn.addEventListener("blur",clearHover);
      } else {
        btn.disabled = true; btn.setAttribute("aria-label",number(index) + "，空车位");
      }
      fresh.append(btn);
    }
    bays.replaceChildren(fresh);
  }
  function update(items,emptyText) {
    find("vacancy").querySelector("span").textContent = emptyText;
    const sig = JSON.stringify(items.map(n => [n.requestId || n.id,n.idea,fleet.get(n.requestId || n.id)]));
    notes = items;
    if (last === sig && !arrival) return;
    if (arrival) {
      const index = items.findIndex(n => n.requestId === arrival);
      if (index >= 0) {
        page = Math.floor(index/6);
        rowFor(index)?.classList.add("fresh-note");
        find("capture-form").getAnimations().forEach(a=>a.cancel());
        if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
          find("capture-form").animate([{transform:"translateY(0)"},{transform:"translateY(-5px)"},{transform:"translateY(0)"}],{duration:330});
        }
      }
    }
    last = sig; paint(); arrival = null;
  }
  function advance(delta) {
    const total = Math.max(1,Math.ceil(notes.length / 6));
    page = (page+delta+total)%total; paint();
    if (!compact.matches) jump();
  }
  function jump() {
    const row = rowFor(page*6);
    if (row) {
      changing = true;
      row.scrollIntoView({block:"start",behavior:"instant"});
      row.querySelector(".idea-open")?.focus({preventScroll:true});
      requestAnimationFrame(()=> { changing = false; });
    }
  }
  find("zone").addEventListener("click",jump);
  compact.addEventListener("change",paint);
  find("previous-lot").addEventListener("click",()=>advance(-1));
  find("next-lot").addEventListener("click",()=>advance(1));
  function syncRow(event) {
    if (changing || event.pointerType === "touch") return;
    const row = event.target.closest("[data-bay]");
    if (!row || row.contains(event.relatedTarget)) return;
    clearTimeout(hintTimer);
    hintTimer = setTimeout(()=>highlight(Number(row.dataset.bay),false),event.type==="focusin" ? 0 : 70);
  }
  results.addEventListener("pointerover",syncRow);
  results.addEventListener("focusin",syncRow);
  results.addEventListener("pointerout", e=> {
    const row = e.target.closest("[data-bay]");
    if (row && !row.contains(e.relatedTarget)) clearHover();
  });
  results.addEventListener("focusout",clearHover);
  function fold(hide) {
    find("app-screen").classList.toggle("focus-writing",hide);
    find("collapse-deck").querySelector("span").textContent = hide ? "展开车库" : "收起车库";
    find("collapse-deck").setAttribute("aria-expanded",String(!hide));
    find("deck").hidden = hide;
  }
  find("collapse-deck").addEventListener("click", () => {
    fold(!find("deck").hidden);
    try {localStorage.setItem("parking.deck.fold",JSON.stringify(find("deck").hidden));} catch {}
  });
  try { fold(JSON.parse(localStorage.getItem("parking.deck.fold")) === true); } catch {}
  return {
    number, update, assignCars, fitCar,
    reset: () => {
      page = 0; notes=[]; last=""; arrival=null; pair=null; fleet.clear(); clearHover(); bays.replaceChildren();
      find("thread-word").textContent = ""; find("wire").setAttribute("hidden","");
    },
    first: () => {page = 0; last=""; pair=null;},
    join: (a,b,word) => {
      const indices = [a,b].map(item=>notes.findIndex(n=>n.id===item.id));
      pair = indices.includes(-1) ? null : {indices,word};
      paint();
    },
    unjoin: () => {if (pair) {pair=null;paint();}},
    park: requestId => {arrival = requestId;}
  };
})();
