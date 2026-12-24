// The select remains the form's source of truth, including async model lists.
(() => {
  "use strict";
  const controls = new Map();
  let active = null;

  function element(tag, className, text) {
    const node = document.createElement(tag);
    node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function close() {
    if (!active) return;
    const {trigger, menu} = active;
    active = null;
    trigger.setAttribute("aria-expanded", "false");
    trigger.removeAttribute("aria-activedescendant");
    if (menu.hidePopover && menu.matches(":popover-open")) menu.hidePopover();
    menu.hidden = true;
    menu.replaceChildren();
  }

  function position() {
    const {trigger, menu} = active;
    const rect = trigger.getBoundingClientRect();
    const view = window.visualViewport;
    const left = (view?.offsetLeft ?? 0) + 10, top = (view?.offsetTop ?? 0) + 10;
    const right = left + (view?.width ?? innerWidth) - 20;
    const bottom = top + (view?.height ?? innerHeight) - 20;
    if (!rect.width || rect.top > bottom || rect.bottom < top) return close();
    menu.style.minWidth = Math.min(Math.max(162, rect.width), right-left) + "px";
    menu.style.maxWidth = Math.min(Math.max(340, rect.width), right-left) + "px";
    const below = bottom - rect.bottom - 6, above = rect.top - top - 6;
    const up = below < Math.min(menu.scrollHeight + 2, 340) && above > below;
    menu.style.maxHeight = Math.min(340, up ? above : below) + "px";
    menu.style.left = Math.max(left, Math.min(rect.left, right-menu.offsetWidth)) + "px";
    menu.style.top = (up ? rect.top - menu.offsetHeight - 6 : rect.bottom + 6) + "px";
    if (active.current >= 0) reveal(active.rows[active.current], menu);
  }

  function reveal(row, menu) {
    const r = row.getBoundingClientRect(), m = menu.getBoundingClientRect();
    if (r.top < m.top+5 || r.height > m.height-10) menu.scrollTop -= m.top+5-r.top;
    else if (r.bottom > m.bottom-5) menu.scrollTop += r.bottom-m.bottom+5;
  }

  function highlight(index, keyboard = true) {
    const {trigger, menu, rows, current} = active;
    rows[current]?.classList.remove("pointed");
    active.current = Math.min(rows.length-1, Math.max(0,index));
    const row = rows[active.current];
    active.navigated = keyboard;
    row.classList.toggle("pointed", keyboard);
    trigger.setAttribute("aria-activedescendant", row.id);
    reveal(row, menu);
  }

  function choose(index) {
    const {select, trigger, rows} = active;
    const option = select.options[rows[index].dataset.index];
    close();
    trigger.focus({preventScroll:true});
    if (!option || option.disabled || option.selected) return;
    option.selected = true;
    select.dispatchEvent(new Event("input", {bubbles:true}));
    select.dispatchEvent(new Event("change", {bubbles:true}));
  }

  function open(control) {
    close();
    const {select, trigger, menu} = control;
    if (trigger.disabled) return;
    const rows = [];
    let group = null, container = menu;
    for (const option of select.options) {
      const parent = option.closest("optgroup");
      if (option.hidden || parent?.hidden) continue;
      if (group !== parent) {
        group = parent;
        container = menu;
        if (group) {
          container = element("div", "pick-group");
          container.setAttribute("role", "group");
          container.setAttribute("aria-label", group.label);
          const heading = element("div", "pick-caption", group.label);
          heading.setAttribute("aria-hidden", "true");
          container.append(heading);
          menu.append(container);
        }
      }
      const row = element("div", "pick-option", option.label);
      row.id = menu.id + "-" + option.index;
      row.dataset.index = option.index;
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(option.selected));
      if (option.disabled || parent?.disabled) row.setAttribute("aria-disabled", "true");
      else {
        const index = rows.length;
        rows.push(row);
        row.addEventListener("click", () => { if (active?.menu === menu) choose(index); });
      }
      container.append(row);
    }
    if (!rows.length) { menu.replaceChildren(); return; }
    trigger.focus({preventScroll:true});
    active = {...control, rows, current:-1, prefix:"", typedAt:0};
    trigger.setAttribute("aria-expanded", "true");
    menu.hidden = false;
    if (menu.showPopover) menu.showPopover();
    position();
    if (active) highlight(rows.findIndex(row => +row.dataset.index === select.selectedIndex), false);
  }

  function keydown(event, control) {
    if (event.isComposing || event.ctrlKey || event.metaKey) return;
    const key = event.key, expanded = active?.trigger === control.trigger;
    if (key === "Tab") {
      if (expanded && active.navigated) choose(active.current);
      else close();
      return;
    }
    if (key === "Escape" && !expanded) return;
    const type = key.length === 1 && key !== " " && !event.altKey;
    if (!type && !["Escape","Enter"," ","ArrowDown","ArrowUp","Home","End","PageUp","PageDown"].includes(key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (key === "Escape" || (expanded && key === "ArrowUp" && event.altKey)) return close();
    if (!expanded) open(control);
    if (!active) return;
    const {current, rows} = active;
    if (type) {
      const now = performance.now(), letter = key.toLocaleLowerCase();
      active.prefix = (now - active.typedAt < 650 ? active.prefix : "") + letter;
      active.typedAt = now;
      for (const prefix of [active.prefix, letter]) {
        for (let n = 1; n <= rows.length; n++) {
          const i = (current+n) % rows.length;
          if (rows[i].textContent.toLocaleLowerCase().startsWith(prefix)) {
            active.prefix = prefix;
            return highlight(i);
          }
        }
      }
    } else if (key === "Home") highlight(0);
    else if (key === "End") highlight(rows.length-1);
    else if (!expanded) return;
    else if (key === "Enter" || key === " ") choose(current);
    else highlight(current + ({ArrowUp:-1, ArrowDown:1, PageUp:-6, PageDown:6})[key]);
  }

  for (const select of document.querySelectorAll("select[id]:not([multiple])")) {
    const label = select.labels[0];
    const name = select.getAttribute("aria-label") || label?.firstChild?.textContent.trim() || select.id;
    const dialog = select.closest("dialog");
    const trigger = element("button", "pick-trigger");
    const value = element("span", "pick-value");
    const menu = element("div", "pick-menu");
    const control = {select, trigger, menu};
    trigger.id = select.id + "-trigger";
    trigger.type = "button";
    trigger.setAttribute("role", "combobox");
    trigger.setAttribute("aria-label", name);
    trigger.setAttribute("aria-haspopup", "listbox");
    trigger.setAttribute("aria-expanded", "false");
    trigger.append(value);
    menu.id = select.id + "-list";
    menu.hidden = true;
    menu.setAttribute("role", "listbox");
    menu.setAttribute("aria-label", name);
    if (menu.showPopover) menu.setAttribute("popover", "manual");
    trigger.setAttribute("aria-controls", menu.id);
    (dialog || document.body).append(menu);
    select.before(trigger);
    if (label) {
      label.htmlFor = trigger.id;
      if (label.contains(select)) label.after(select);
    }
    select.classList.add("pick-source");
    select.tabIndex = -1;
    select.setAttribute("aria-hidden", "true");
    function sync() {
      const text = select.selectedOptions[0]?.label || "暂无可选项";
      if (value.textContent !== text) value.textContent = text;
      if (text.length > 14) trigger.title = text;
      else trigger.removeAttribute("title");
      trigger.disabled = select.disabled || !select.options.length;
    }
    controls.set(select, sync);
    sync();
    select.addEventListener("input", sync);
    select.addEventListener("change", sync);
    new MutationObserver(() => {
      if (active?.select === select) close();
      sync();
    }).observe(select, {attributes:true, childList:true, characterData:true, subtree:true});
    if (dialog) new MutationObserver(() => {
      if (!dialog.open && active?.select === select) close();
      sync();
    }).observe(dialog, {attributes:true, attributeFilter:["open"]});
    trigger.addEventListener("click", () => active?.trigger === trigger ? close() : open(control));
    trigger.addEventListener("keydown", e => keydown(e, control));
    menu.addEventListener("mousedown", e => e.preventDefault());
  }

  function outside(e) {
    if (active && !active.trigger.contains(e.target) && !active.menu.contains(e.target)) close();
  }
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("focusin", outside, true);
  document.addEventListener("reset", () => queueMicrotask(() => controls.forEach(sync => sync())), true);
  document.addEventListener("scroll", e => {
    if (active && !active.menu.contains(e.target)) position();
  }, true);
  window.addEventListener("resize", () => { if (active) position(); });
  window.visualViewport?.addEventListener("resize", () => { if (active) position(); });
  window.visualViewport?.addEventListener("scroll", () => { if (active) position(); });
  window.addEventListener("blur", close);
  window.addEventListener("pagehide", close);
  window.addEventListener("pageshow", () => controls.forEach(sync => sync()));
})();
