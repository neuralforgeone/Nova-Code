// Scripts run in the browser page over the DevTools protocol: the text snapshot with
// element refs, element centers for mouse input, the agent cursor, the picker and text
// waits. They run in the page's own context and return JSON strings.

// Refs reach into open shadow roots and same-origin iframes. A frame's element is placed
// by the frame's own offset, so its center is in the top page's viewport.
const PAGE_TREE_JS = `
  const frameDoc = (el) => { try { return el.tagName === "IFRAME" ? el.contentDocument : null; } catch (e) { return null; } };
  const kids = (el) => { const d = frameDoc(el); return [...(el.shadowRoot ? el.shadowRoot.children : []), ...(d && d.body ? [d.body] : []), ...el.children]; };
  const LIMIT = { nodes: 20000, depth: 200 };
  const NO_TEXT = ["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"];
  const textOf = (el) => { let s = ""; for (const n of el.childNodes) { if (n.nodeType === 3) s += n.textContent + " "; else if (n.nodeType === 1 && !NO_TEXT.includes(n.tagName.toUpperCase())) s += textOf(n) + " "; } return s; };
  const visit = (el, ox, oy, f, depth, st) => {
    if (st.cut) return;
    if (++st.n > LIMIT.nodes || depth > LIMIT.depth) { st.cut = true; return; }
    f(el, ox, oy);
    const d = frameDoc(el);
    if (d && d.body) { const r = el.getBoundingClientRect(); visit(d.body, ox + r.left + el.clientLeft, oy + r.top + el.clientTop, f, depth + 1, st); }
    if (el.shadowRoot) for (const c of el.shadowRoot.children) visit(c, ox, oy, f, depth + 1, st);
    for (const c of el.children) visit(c, ox, oy, f, depth + 1, st);
  };
  const eachNode = (el, ox, oy, f) => { const st = { n: 0, cut: false }; visit(el, ox, oy, f, 0, st); return st; };
  const locate = (ref) => { let hit = null; eachNode(document.documentElement, 0, 0, (el, ox, oy) => { if (!hit && el.getAttribute && el.getAttribute("data-nova-ref") === ref) hit = { el, ox, oy }; }); return hit; };
  const activeEl = () => { let a = document.activeElement; for (;;) { const d = a && frameDoc(a); if (d && d.activeElement) a = d.activeElement; else if (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement; else return a; } };
  const fieldInfo = (el) => { const text = (s) => String(s || "").replace(/\\s+/g, " ").trim(); const kind = (el.getAttribute("type") || "text").toLowerCase(); const takesText = el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && !["button", "checkbox", "color", "date", "datetime-local", "file", "hidden", "image", "month", "radio", "range", "reset", "submit", "time", "week"].includes(kind)) || el.isContentEditable || (el.getAttribute("contenteditable") ?? "false") !== "false" || el.getAttribute("role") === "textbox"; return { type: (el.getAttribute("type") || "").toLowerCase(), label: text(el.getAttribute("aria-label") || textOf(el) || el.getAttribute("name")).slice(0, 40), id: el.id || "", autocomplete: text(el.getAttribute("autocomplete")).toLowerCase(), labelText: text([...(el.labels || [])].map((l) => l.textContent).join(" ")).slice(0, 80), name: text(el.getAttribute("name")), placeholder: text(el.getAttribute("placeholder")), title: text(el.getAttribute("title")), readOnly: !!el.readOnly, maxLength: typeof el.maxLength === "number" ? el.maxLength : -1, takesText }; };
`;

// Deepest element at a point, through shadow roots and frames.
const AIM_JS = `
  const deepest = (root, x, y) => {
    let h = root.elementFromPoint(x, y);
    for (let i = 0; h && i < 100; i++) {
      const s = h.shadowRoot ? h.shadowRoot.elementFromPoint(x, y) : null;
      const d = frameDoc(h);
      if (s && s !== h) h = s;
      else if (d && d.body) { const r = h.getBoundingClientRect(); x -= r.left + h.clientLeft; y -= r.top + h.clientTop; h = d.elementFromPoint(x, y); }
      else break;
    }
    return h;
  };
  const within = (n, a) => { for (let x = n; x; x = x.parentNode || x.host) if (x === a) return true; return false; };
  // A label may hold a link or a button of its own: there a click does something else.
  const hits = (el, h) => (within(h, el) && !(el.tagName === "LABEL" && h.closest && h.closest("a[href],button") && within(h.closest("a[href],button"), el))) || [...(el.labels || [])].some((l) => within(h, l)) || (h.tagName === "LABEL" && h.control === el);
  const inRect = (q, x, y) => x >= q.left && x < q.left + q.width && y >= q.top && y < q.top + q.height;
  const disabledEl = (el) => { try { return el.matches(":disabled"); } catch (e) { return false; } };
  const labelOf = (h) => { const t = String(textOf(h) || "").replace(/\\s+/g, " ").trim().slice(0, 60); return h.tagName.toLowerCase() + (h.id ? "#" + h.id : "") + (t ? ": " + t : ""); };
`;

/** Accessibility-style snapshot: roles, names, text; interactive elements get refs (e1, e2…). */
export const SNAPSHOT_JS = `(() => {
  ${PAGE_TREE_JS}
  // Things to use get a ref; lines have no ref; any other role is a container, named ones get a line.
  const THINGS = ["button", "link", "checkbox", "radio", "switch", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "treeitem", "textbox", "searchbox", "combobox", "spinbutton", "slider", "file"];
  const INPUT_ROLES = Object.assign(Object.create(null), { checkbox: "checkbox", radio: "radio", hidden: "", range: "slider", number: "spinbutton", file: "file", image: "button", submit: "button", button: "button", reset: "button" });
  const CHECKABLE = ["checkbox", "radio", "switch", "menuitemcheckbox", "menuitemradio"];
  const VALUE_ROLES = ["textbox", "searchbox", "spinbutton", "slider", "combobox"];
  const LINE_ROLES = ["heading", "img", "alert", "status"];
  const CONTAINER_TAGS = Object.assign(Object.create(null), { article: "article", aside: "complementary", details: "group", dialog: "dialog", fieldset: "group", figure: "figure", footer: "contentinfo", form: "form", header: "banner", li: "listitem", main: "main", menu: "list", nav: "navigation", ol: "list", section: "region", table: "table", ul: "list" });
  const out = []; let seen = 0; let cut = false;
  const focused = activeEl();
  const vis = (el) => { if (el.hasAttribute("hidden")) return false; const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none"; };
  const clean = (s) => String(s || "").replace(/\\s+/g, " ").trim().slice(0, 80);
  const roleOf = (el) => {
    const explicit = (el.getAttribute("role") || "").trim().split(/\\s+/)[0].toLowerCase();
    if (explicit === "none" || explicit === "presentation") return "";
    if (explicit === "combobox" && el.querySelector("input,textarea")) return "";
    if (explicit) return explicit;
    const t = el.tagName.toLowerCase(); const ty = (el.getAttribute("type") || "").toLowerCase();
    const ce = el.getAttribute("contenteditable");
    if ((el.isContentEditable || (ce !== null && ce !== "false")) && !(el.parentElement && el.parentElement.isContentEditable)) return "textbox";
    if (t === "a") return el.hasAttribute("href") ? "link" : "";
    if (t === "button" || t === "summary") return "button";
    if (t === "input") return INPUT_ROLES[ty] || "textbox";
    if (t === "textarea") return "textbox";
    if (t === "select") return "combobox";
    if (/^h[1-6]$/.test(t)) return "heading";
    if (t === "img") return "img";
    // A label of a hidden checkbox or radio is that control, with the label as its ref.
    if (t === "label" && el.control && ["checkbox", "radio"].includes(el.control.type) && !vis(el.control)) return el.control.type;
    return CONTAINER_TAGS[t] || "";
  };
  const isThing = (el) => THINGS.includes(roleOf(el));
  const hidden = (el) => { const s = getComputedStyle(el); return el.hasAttribute("hidden") || el.getAttribute("aria-hidden") === "true" || NO_TEXT.includes(el.tagName) || s.display === "none" || s.visibility === "hidden"; };
  const svgName = (el) => el.getAttribute("aria-label") || ([...el.children].find((k) => k.tagName.toLowerCase() === "title") || { textContent: "" }).textContent;
  /** What an element adds to a name: an image's alt, an svg's label or title, else its text. */
  const textPart = (el) => (el.tagName === "IMG" ? el.getAttribute("alt") || "" : el.tagName.toLowerCase() === "svg" ? svgName(el) : visibleText(el));
  /** What is drawn inside an element: a shadow tree instead of its own children, and in a slot what was put there. */
  const flat = (el) => { const given = el.tagName === "SLOT" ? el.assignedNodes() : []; return given.length ? given : [...(el.shadowRoot || el).childNodes]; };
  const inside = (el) => flat(el).filter((c) => c.nodeType === 1);
  /** The text of an element without the text of the things inside it, which are listed on their own. */
  const visibleText = (el) => { let s = ""; for (const c of flat(el)) { if (c.nodeType === 3) s += c.textContent + " "; else if (c.nodeType === 1 && !isThing(c) && !hidden(c)) s += textPart(c) + " "; } return s; };
  const long = (s) => { const t = String(s || "").replace(/\\s+/g, " ").trim(); return t.length > 160 ? t.slice(0, 159) + "…" : t; };
  const labelOf = (el) => { const ids = (el.getAttribute("aria-labelledby") || "").trim(); return clean(ids ? ids.split(/\\s+/).map((id) => { const t = (el.getRootNode ? el.getRootNode() : document).getElementById(id); return t ? textPart(t) : ""; }).join(" ") : el.getAttribute("aria-label")); };
  const placeholderOf = (el) => el.getAttribute("placeholder") || el.getAttribute("aria-placeholder") || el.getAttribute("data-placeholder") || "";
  /** A field is named by its labels, then its placeholder, title and button text, then its name attribute; other things by their text. */
  const name = (el) => {
    if (["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)) {
      const ty = (el.getAttribute("type") || "").toLowerCase();
      const labels = el.labels ? [...el.labels].map((l) => visibleText(l)).join(" ") : "";
      const own = ty === "image" ? el.getAttribute("alt") : ["submit", "reset", "button"].includes(ty) ? el.getAttribute("value") || { submit: "Submit", reset: "Reset" }[ty] || "" : "";
      return long(labelOf(el) || labels || placeholderOf(el) || el.getAttribute("title") || own || el.getAttribute("name"));
    }
    return long(labelOf(el) || textPart(el) || el.getAttribute("title") || placeholderOf(el));
  };
  const flag = (on, word) => (on ? " (" + word + ")" : "");
  /** What follows a line's ref: focus, then the states in a fixed order, then the value and the options of a field. */
  const stateOf = (el, r) => {
    const at = (k) => el.getAttribute(k);
    const src = el.control || el; // a label that is a checkbox or radio: the control has the state
    let s = src === focused ? " [focused]" : "";
    s += flag(src.type === "password", "password");
    if (CHECKABLE.includes(r)) s += flag(src.indeterminate || at("aria-checked") === "mixed", "mixed") || flag(src.checked === true || at("aria-checked") === "true", "checked");
    s += flag(src.matches(":disabled") || at("aria-disabled") === "true", "disabled") + flag(src.readOnly === true || at("aria-readonly") === "true", "read-only");
    const expanded = at("aria-expanded") ?? (el.tagName === "SUMMARY" && el.parentElement && el.parentElement.tagName === "DETAILS" ? String(el.parentElement.open) : null);
    s += flag(expanded === "true", "expanded") || flag(expanded === "false", "collapsed");
    s += flag(at("aria-selected") === "true", "selected") + flag(at("aria-pressed") === "true", "pressed");
    s += flag(at("aria-current") !== null && at("aria-current") !== "false", "current") + flag(at("aria-invalid") === "true", "invalid");
    if (VALUE_ROLES.includes(r) && el.type !== "password") {
      if (el.tagName === "SELECT") {
        const picked = el.options[el.selectedIndex];
        if (picked) s += ' value="' + clean(picked.textContent) + '"';
        const opts = [...el.options].map((o) => clean(o.textContent));
        s += ' options="' + opts.slice(0, 20).join(" | ") + (opts.length > 20 ? " | … " + (opts.length - 20) + " more" : "") + '"';
      } else if (el.value) s += ' value="' + clean(el.value) + '"';
    }
    return s;
  };
  eachNode(document.documentElement, 0, 0, (el) => { if (el.removeAttribute) el.removeAttribute("data-nova-ref"); });
  // The text since the last line; inline elements continue it, a block, a thing or a line ends it.
  // Each line keeps its element's bottom edge in the top window (offY: the frames above it), for the window of lines.
  let run = ""; let runTop = 0; let runBottom = 0; let offY = 0;
  // Stands for a line break that is drawn as one (code, pre-wrap): such a line keeps its indent.
  const BR = "\\u0001";
  const flush = () => {
    const parts = run.split(BR); run = "";
    parts.forEach((part, i) => {
      const t = parts.length > 1 ? part.replace(/\\s+$/, "") : part.replace(/\\s+/g, " ").trim();
      if (!t.trim()) return;
      const line = "text: " + t;
      out.push({ head: line.length > 300 ? line.slice(0, 299) + "…" : line, el: null, bottom: runTop + ((runBottom - runTop) * (i + 1)) / parts.length, thing: false, state: "" });
    });
  };
  const add = (head, el, thing, state) => out.push({ head, el, bottom: offY + el.getBoundingClientRect().bottom, thing, state });
  const breakMemo = new WeakMap();
  /** Whether an element holds something a text line cannot run through: a thing, a line, a shadow root or a frame. */
  const breaks = (el) => { if (!breakMemo.has(el)) breakMemo.set(el, Boolean(el.shadowRoot || el.tagName === "IFRAME" || roleOf(el) || inside(el).some(breaks))); return breakMemo.get(el); };
  const thingMemo = new WeakMap();
  const hasThing = (el) => { if (!thingMemo.has(el)) thingMemo.set(el, inside(el).some((k) => isThing(k) || hasThing(k))); return thingMemo.get(el); };
  /** An element with no role that a click handler, a tabindex of 0 or more, or a pointer cursor (its parent has another) makes clickable. A label names its field, and a long text with a tab stop is there to be scrolled. */
  const isClickable = (c, s) => { if (c.tagName === "LABEL") return false; const stop = c.getAttribute("tabindex"); const tab = stop === null || c.tagName === "PRE" || visibleText(c).length > 160 ? null : stop; const up = c.parentElement ? getComputedStyle(c.parentElement).cursor : "auto"; return c.hasAttribute("onclick") || (tab !== null && /^\\s*\\d+\\s*$/.test(tab)) || (s.cursor === "pointer" && up !== "pointer"); };
  const contentOf = (el) => { const d = frameDoc(el); return [...(d && d.body ? [d.body] : []), ...flat(el)]; };
  // mode: 0 lists everything; 1 is inside a heading, alert or status and 2 inside a thing, where only things (and clickables in 1) are listed.
  // quiet: the text is the name of a control.
  const walk = (el, depth, mode, quiet) => {
    const closed = el.tagName === "DETAILS" && !el.open;
    const own = getComputedStyle(el);
    const textOk = mode === 0 && !quiet && !closed && own.visibility !== "hidden";
    const lines = /^(pre|break-spaces)/.test(own.whiteSpace || "");
    for (const c of contentOf(el)) {
      if (cut) return;
      if (c.nodeType === 3) { if (textOk) { if (!run) { const box = el.getBoundingClientRect(); runTop = offY + box.top; runBottom = offY + box.bottom; } run += lines ? c.textContent.replace(/\\n/g, BR) : c.textContent + " "; } continue; }
      if (c.nodeType === 1 && (!closed || c.tagName === "SUMMARY")) showNode(c, depth, mode, quiet);
    }
  };
  const thingLine = (c, r, t) => add(r + ' "' + t + '"', c, true, stateOf(c, r));
  const showNode = (c, depth, mode, quiet) => {
    if (++seen > LIMIT.nodes || depth > LIMIT.depth) { cut = true; return; }
    if (c.id === "__nova_cursor" || c.id === "__nova_pick") return;
    if (NO_TEXT.includes(c.tagName) || c.getAttribute("aria-hidden") === "true") return;
    const s = getComputedStyle(c);
    if (c.hasAttribute("hidden") || s.display === "none") return;
    const shown = vis(c);
    const r = shown ? roleOf(c) : "";
    // A label whose visible control is in it: the label's text is the control's name.
    const q = quiet || (c.tagName === "LABEL" && !!c.control && vis(c.control));
    if (THINGS.includes(r)) {
      flush();
      thingLine(c, r, name(c));
      walk(c, depth + 1, 2, q);
      return;
    }
    if (c.tagName === "IFRAME" && !frameDoc(c)) {
      flush();
      if (shown && mode === 0) add('frame "' + clean(c.getAttribute("title") || (c.getAttribute("src") || "").split("?")[0]) + '" (its content cannot be read)', c, false, "");
      return;
    }
    if (!r && shown && mode < 2 && isClickable(c, s) && !hasThing(c)) {
      const t = name(c);
      if (t) {
        flush();
        thingLine(c, "clickable", t);
        // A name that was cut leaves the rest unsaid: then the text follows as usual.
        walk(c, depth + 1, t.endsWith("…") ? mode : 2, q);
        flush();
        return;
      }
    }
    if (r) {
      flush();
      if (mode === 0) {
        const t = LINE_ROLES.includes(r) ? name(c) : labelOf(c);
        if (t) add(r + ' "' + t + '"', c, false, "");
      }
      walk(c, depth + 1, LINE_ROLES.includes(r) ? Math.max(mode, 1) : mode, q);
      flush();
      return;
    }
    const inline = s.display.startsWith("inline") || s.display === "contents";
    if (inline && !breaks(c)) return walk(c, depth + 1, mode, q);
    flush();
    const saved = offY;
    if (c.tagName === "IFRAME") offY += c.getBoundingClientRect().top + c.clientTop;
    walk(c, depth + 1, mode, q);
    offY = saved;
    flush();
  };
  walk(document.body || document.documentElement, 0, 0, false);
  flush();
  // 400 lines from the first one at or below the top of the window, or the last 400 when fewer remain.
  const total = out.length;
  const first = out.findIndex((e) => e.bottom > 0);
  const start = total > 400 ? Math.min(first < 0 ? total : first, total - 400) : 0;
  const win = out.slice(start, start + 400);
  let k = 0;
  const lines = win.map((e) => {
    if (!e.thing) return e.head;
    const ref = "e" + (++k);
    e.el.setAttribute("data-nova-ref", ref);
    return e.head + " [ref=" + ref + "]" + e.state;
  });
  return JSON.stringify({ url: location.href, title: document.title, lines, before: start, after: total - start - win.length, cut });
})()`;

/** Point to click on an element, or "hidden" or "covered". Null without such a ref. */
export const centerJs = (ref: string) => `(() => {
  ${PAGE_TREE_JS}
  ${AIM_JS}
  const id = ${JSON.stringify(ref.replace(/[^\w-]/g, ""))};
  const first = locate(id);
  if (!first) return JSON.stringify(null);
  const emptyOrHidden = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width === 0 || r.height === 0 || s.visibility === "hidden" || s.display === "none"; };
  if (emptyOrHidden(first.el)) return JSON.stringify({ state: "hidden" });
  first.el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  const { el, ox, oy } = locate(id);
  const r = el.getBoundingClientRect();
  let box = r;
  let m = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  const rects = [...el.getClientRects()];
  if (rects.length && !rects.some((q) => inRect(q, m.x, m.y))) { box = rects[0]; m = { x: box.left + box.width / 2, y: box.top + box.height / 2 }; }
  const point = (p) => ({ x: ox + p.x, y: oy + p.y, tag: el.tagName, ...fieldInfo(el), disabled: disabledEl(el) });
  if (disabledEl(el)) return JSON.stringify(point(m));
  const corner = (fx, fy) => ({ x: box.left + box.width * fx, y: box.top + box.height * fy });
  const spots = [m, corner(0.25, 0.25), corner(0.75, 0.25), corner(0.25, 0.75), corner(0.75, 0.75), corner(0.04, 0.5), corner(0.97, 0.5)];
  const hitAt = (p) => deepest(document, ox + p.x, oy + p.y);
  for (const p of spots) { const h = hitAt(p); if (h && hits(el, h)) return JSON.stringify(point(p)); }
  const top = hitAt(m);
  return JSON.stringify({ state: "covered", by: top ? labelOf(top) : "outside the window" });
})()`;

/** The focused field's details before a printable key is typed; `unreadable` when focus is in a frame we cannot read. */
export const FOCUSED_FIELD_JS = `(() => {
  ${PAGE_TREE_JS}
  const el = activeEl();
  if (!el) return JSON.stringify(null);
  if (el.tagName === "IFRAME" && !frameDoc(el)) return JSON.stringify({ unreadable: true });
  const notText = ["button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit"];
  const typing = (el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && !notText.includes((el.getAttribute("type") || "text").toLowerCase()))) || el.isContentEditable || (el.getAttribute("contenteditable") ?? "false") !== "false" || el.getAttribute("role") === "textbox";
  return JSON.stringify(typing ? fieldInfo(el) : null);
})()`;

const OVERLAY_SEL = JSON.stringify("[role=dialog],[role=menu],[aria-modal=true],dialog[open]");
const SHOWN_JS = `const shown = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none"; };`;

/** Before a click: remembers the dialogs and menus already shown, so the check after it finds only new ones. */
export const OVERLAY_MARK_JS = `(() => {
  ${SHOWN_JS}
  const seen = new WeakSet();
  for (const el of document.querySelectorAll(${OVERLAY_SEL})) if (shown(el)) seen.add(el);
  window.__novaOverlays = seen;
  return JSON.stringify(true);
})()`;

/** After a click: the dialogs and menus shown now that were not before, with their names. */
export const NEW_OVERLAYS_JS = `(() => {
  ${SHOWN_JS}
  const seen = window.__novaOverlays || new WeakSet();
  const out = [];
  for (const el of document.querySelectorAll(${OVERLAY_SEL})) {
    if (seen.has(el) || !shown(el)) continue;
    const by = el.getAttribute("aria-labelledby");
    const named = el.getAttribute("aria-label") || (by && document.getElementById(by.split(" ")[0])?.textContent) || el.querySelector("h1,h2,h3,[role=heading]")?.textContent || "";
    out.push({ kind: el.getAttribute("role") === "menu" ? "menu" : "dialog", name: String(named).replace(/\\s+/g, " ").trim().slice(0, 80) });
  }
  return JSON.stringify(out.slice(0, 3));
})()`;

/** Focuses a field and selects its text. */
export const focusJs = (ref: string) => `(() => {
  ${PAGE_TREE_JS}
  const hit = locate(${JSON.stringify(ref.replace(/[^\w-]/g, ""))});
  if (!hit) return JSON.stringify(false);
  const el = hit.el;
  el.focus();
  if (el.isContentEditable) {
    // A range inside a shadow root is selected through that root where the browser offers it.
    const r = document.createRange(); r.selectNodeContents(el);
    const root = el.getRootNode(); const sel = (root.getSelection ? root : document).getSelection();
    sel.removeAllRanges(); sel.addRange(r);
  } else if (typeof el.select === "function") el.select();
  return JSON.stringify(true);
})()`;

/** Picks the option with this text. Returns the options when none fits. */
export const chooseOptionJs = (ref: string, text: string) => `(() => {
  ${PAGE_TREE_JS}
  const hit = locate(${JSON.stringify(ref.replace(/[^\w-]/g, ""))});
  if (!hit || hit.el.tagName !== "SELECT") return JSON.stringify(null);
  const sel = hit.el;
  const clean = (s) => String(s || "").replace(/\\s+/g, " ").trim();
  const q = ${JSON.stringify(text.trim().toLowerCase())};
  const opts = [...sel.options];
  let pick = opts.find((o) => clean(o.text).toLowerCase() === q) || opts.find((o) => clean(o.value).toLowerCase() === q);
  if (!pick) { const found = opts.filter((o) => clean(o.text).toLowerCase().includes(q)); if (found.length === 1) pick = found[0]; }
  if (!pick) return JSON.stringify({ options: opts.slice(0, 50).map((o) => clean(o.text)) });
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(sel, pick.value);
  sel.dispatchEvent(new Event("input", { bubbles: true }));
  sel.dispatchEvent(new Event("change", { bubbles: true }));
  return JSON.stringify({ option: clean(pick.text) });
})()`;

/** Sets a date, time, color or range input. Says whether it worked. */
export const setValueJs = (ref: string, text: string) => `(() => {
  ${PAGE_TREE_JS}
  const hit = locate(${JSON.stringify(ref.replace(/[^\w-]/g, ""))});
  if (!hit) return JSON.stringify(null);
  const el = hit.el;
  el.focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, ${JSON.stringify(text)});
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  const held = el.type === "color" ? el.value.toLowerCase() === ${JSON.stringify(text.toLowerCase())} : el.value === ${JSON.stringify(text)};
  return JSON.stringify({ held });
})()`;

/** Remembers the field before typing. */
export const aimedFieldJs = (ref: string) => `(() => {
  ${PAGE_TREE_JS}
  const hit = ${ref ? `locate(${JSON.stringify(ref.replace(/[^\w-]/g, ""))})` : "null"};
  window.__novaField = hit ? hit.el : activeEl();
  return JSON.stringify(true);
})()`;

/** Text of the remembered field, and whether the focus moved. */
export const FIELD_AFTER_JS = `(() => {
  ${PAGE_TREE_JS}
  const el = window.__novaField;
  if (!el) return JSON.stringify(null);
  const value = el.isContentEditable ? el.textContent : (el.value ?? el.textContent ?? "");
  return JSON.stringify({ value: String(value), moved: activeEl() !== el });
})()`;

/** The visible agent cursor: glides to (x, y); a badge shows what it types. */
export const cursorJs = (x: number, y: number, badge: string, click: boolean) => `(() => {
  let c = document.getElementById("__nova_cursor");
  if (!c) {
    c = document.createElement("div");
    c.id = "__nova_cursor";
    c.setAttribute("aria-hidden", "true");
    c.style.cssText = "position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;transition:transform .45s cubic-bezier(.22,1,.36,1);transform:translate(40px,40px)";
    c.innerHTML = '<svg width="22" height="22" viewBox="0 0 22 22" style="filter:drop-shadow(0 2px 3px #0006)"><path d="M3 2l14 8-6.5 1.6L7.5 18z" fill="#e8a33c" stroke="#1d1b18" stroke-width="1.2" stroke-linejoin="round"/></svg><span style="position:absolute;left:20px;top:16px;background:#e8a33c;color:#1d1b18;font:600 11px system-ui;padding:2px 6px;border-radius:5px;white-space:nowrap;display:none"></span><i style="position:absolute;left:-9px;top:-9px;width:22px;height:22px;border:2px solid #e8a33c;border-radius:50%;opacity:0"></i>';
    document.documentElement.appendChild(c);
  }
  c.style.transform = "translate(" + ${Math.round(x)} + "px," + ${Math.round(y)} + "px)";
  const b = c.querySelector("span"); const label = ${JSON.stringify(badge.slice(0, 40))};
  b.textContent = label; b.style.display = label ? "block" : "none";
  if (${click ? "true" : "false"}) { const ring = c.querySelector("i"); ring.animate([{ opacity: 1, transform: "scale(.6)" }, { opacity: 0, transform: "scale(1.6)" }], { duration: 500, delay: 420 }); }
  return JSON.stringify(true);
})()`;

export const CURSOR_HIDE_JS = `(() => { const c = document.getElementById("__nova_cursor"); if (c) c.remove(); return JSON.stringify(true); })()`;

/** Element picker: hover highlights, click picks (the page does not get the click), Escape cancels. */
export const PICK_START_JS = `(() => {
  if (window.__novaPicking) return JSON.stringify(true);
  window.__novaPicking = true; window.__novaPick = null;
  const box = document.createElement("div");
  box.id = "__nova_pick";
  box.style.cssText = "position:fixed;z-index:2147483646;pointer-events:none;border:2px solid #e8a33c;background:#e8a33c22;border-radius:3px;transition:all .08s";
  document.documentElement.appendChild(box);
  const sel = (el) => {
    if (el.id) return "#" + CSS.escape(el.id);
    const parts = [];
    for (let e = el; e && e.nodeType === 1 && parts.length < 5; e = e.parentElement) {
      let p = e.tagName.toLowerCase();
      const cls = [...e.classList].slice(0, 2).map((c) => "." + CSS.escape(c)).join("");
      p += cls;
      const sib = e.parentElement ? [...e.parentElement.children].filter((x) => x.tagName === e.tagName) : [];
      if (sib.length > 1) p += ":nth-of-type(" + (sib.indexOf(e) + 1) + ")";
      parts.unshift(p);
      if (e.id) { parts[0] = "#" + CSS.escape(e.id); break; }
    }
    return parts.join(" > ");
  };
  // The frames the picker listens in, each with the offset of its content in the top window.
  const allDocs = (doc, out) => { out.push(doc); for (const f of doc.querySelectorAll("iframe")) { let d = null; try { d = f.contentDocument; } catch (e) { d = null; } if (d && d.body) allDocs(d, out); } return out; };
  const docs = allDocs(document, []);
  const offsetOf = (doc) => { let x = 0, y = 0; for (let w = doc.defaultView; w && w.frameElement; w = w.parent) { const f = w.frameElement; const r = f.getBoundingClientRect(); x += r.left + f.clientLeft; y += r.top + f.clientTop; } return { x, y }; };
  // The element under the pointer is the one in the innermost shadow root (the event is retargeted to the host otherwise).
  const under = (e) => e.composedPath()[0];
  const boxOf = (el) => { const r = el.getBoundingClientRect(); const o = offsetOf(el.ownerDocument); return { x: r.left + o.x, y: r.top + o.y, width: r.width, height: r.height }; };
  const move = (e) => { const el = under(e); if (!el || !el.getBoundingClientRect) return; const r = boxOf(el); Object.assign(box.style, { left: r.x + "px", top: r.y + "px", width: r.width + "px", height: r.height + "px" }); };
  const done = (pick) => { window.__novaPick = pick; window.__novaPicking = false; window.__novaStopPick = null; box.remove(); for (const doc of docs) for (const [type, fn] of fns) doc.removeEventListener(type, fn, true); };
  const click = (e) => { e.preventDefault(); e.stopPropagation(); const el = under(e); const r = boxOf(el); const html = el.outerHTML.replace(/\\s+/g, " "); done({ selector: sel(el), html: html.length > 600 ? html.slice(0, 600) + "…" : html, text: (el.innerText || "").trim().slice(0, 120), rect: r, url: location.href }); };
  const key = (e) => { if (e.key === "Escape") { e.preventDefault(); done({ cancelled: true }); } };
  const fns = [["mousemove", move], ["click", click], ["keydown", key]];
  for (const doc of docs) for (const [type, fn] of fns) doc.addEventListener(type, fn, true);
  window.__novaStopPick = () => done({ cancelled: true });
  return JSON.stringify(true);
})()`;

/** Whether the picker runs, and its last pick. */
export const PICK_POLL_JS = `(() => { const p = window.__novaPick; if (p) window.__novaPick = null; return JSON.stringify({ there: !!window.__novaPicking, pick: p || null }); })()`;
/** Stops the picker in every frame. */
export const PICK_CANCEL_JS = `(() => { if (window.__novaStopPick) window.__novaStopPick(); window.__novaPick = null; return JSON.stringify(true); })()`;

/** Whether a reader can see this text on the page. */
export const hasTextJs = (text: string) => `(() => {
  const SKIP = ["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "HEAD"];
  const readerText = (el) => {
    if (SKIP.includes(el.tagName) || el.hidden) return "";
    const cs = getComputedStyle(el);
    if (cs.display === "none") return "";
    if (el.tagName === "BR") return " ";
    if (el.tagName === "IFRAME") { let d = null; try { d = el.contentDocument; } catch (e) { d = null; } return d && d.body ? readerText(d.body) : ""; }
    const shown = cs.visibility === "visible";
    const kids = el.shadowRoot ? [...el.shadowRoot.childNodes] : el.tagName === "SLOT" && el.assignedNodes ? el.assignedNodes({ flatten: true }) : [...el.childNodes];
    let s = "";
    for (const n of kids) {
      if (n.nodeType === 3) { if (shown) s += n.textContent; }
      else if (n.nodeType === 1) s += readerText(n);
    }
    return cs.display === "inline" ? s : " " + s + " ";
  };
  const norm = (s) => s.replace(/\\s+/g, " ").trim().toLowerCase();
  return JSON.stringify(norm(readerText(document.documentElement)).includes(norm(${JSON.stringify(text)})));
})()`;

/** Scrolls 80% of the window: the page, or the box that can scroll. */
export const scrollJs = (dir: 1 | -1) => `(() => {
  const dir = ${dir};
  const doc = document.scrollingElement || document.documentElement;
  const pageCan = dir > 0 ? scrollY < doc.scrollHeight - innerHeight - 1 : scrollY > 0;
  const scrolls = (e) => { const o = getComputedStyle(e).overflowY; return (o === "auto" || o === "scroll" || o === "overlay") && e.scrollHeight > e.clientHeight; };
  const canMove = (e) => (dir > 0 ? e.scrollTop + e.clientHeight < e.scrollHeight - 1 : e.scrollTop > 0);
  let box = null;
  if (!pageCan) {
    const mid = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
    for (let e = mid; e && e !== doc && e !== document.body; e = e.parentElement) if (scrolls(e) && canMove(e)) { box = e; break; }
    if (!box) {
      let area = 0;
      for (const e of document.querySelectorAll("*")) {
        if (!scrolls(e) || !canMove(e)) continue;
        const r = e.getBoundingClientRect();
        const visible = r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
        if (visible && r.width * r.height > area) { area = r.width * r.height; box = e; }
      }
    }
  }
  if (!pageCan && !box) return JSON.stringify({ moved: false });
  if (pageCan) window.scrollBy({ top: dir * Math.round(innerHeight * 0.8), behavior: "instant" });
  else box.scrollBy({ top: dir * Math.round(box.clientHeight * 0.8), behavior: "instant" });
  const pct = pageCan ? scrollY / Math.max(1, doc.scrollHeight - innerHeight) : box.scrollTop / Math.max(1, box.scrollHeight - box.clientHeight);
  return JSON.stringify({ moved: true, pct: Math.round(pct * 100) });
})()`;

export const PAGE_INFO_JS = `JSON.stringify({ url: location.href, title: document.title, ready: document.readyState })`;

/** A CDP key event for browser_press. `modifiers` is CDP's bitmask: Alt 1, Control 2, Meta 4, Shift 8. */
export interface KeyEvent {
  key: string;
  code: string;
  windowsVirtualKeyCode: number;
  modifiers: number;
  text?: string;
  /** Editing command for an arrow key (with or without Shift), so the page moves the caret or selection the same way for every direction. */
  commands?: string[];
}

const MODIFIER_BITS: Record<string, number> = { alt: 1, control: 2, meta: 4, shift: 8 };
/** US keys for punctuation, with and without Shift. */
const PUNCT_KEYS: Record<string, [string, number]> = {
  ";": ["Semicolon", 186], ":": ["Semicolon", 186], "=": ["Equal", 187], "+": ["Equal", 187],
  ",": ["Comma", 188], "<": ["Comma", 188], "-": ["Minus", 189], "_": ["Minus", 189],
  ".": ["Period", 190], ">": ["Period", 190], "/": ["Slash", 191], "?": ["Slash", 191],
  "`": ["Backquote", 192], "~": ["Backquote", 192], "[": ["BracketLeft", 219], "{": ["BracketLeft", 219],
  "\\": ["Backslash", 220], "|": ["Backslash", 220], "]": ["BracketRight", 221], "}": ["BracketRight", 221],
  "'": ["Quote", 222], "\"": ["Quote", 222],
};
/** Own entries only, not "constructor". */
const own = <T>(table: Record<string, T>, key: string): boolean => Object.prototype.hasOwnProperty.call(table, key);
const ARROW_MOVES: Record<string, string> = { ArrowUp: "moveUp", ArrowDown: "moveDown", ArrowLeft: "moveLeft", ArrowRight: "moveRight" };

const NAMED_KEYS: Record<string, { key: string; code: string; vk: number; text?: string }> = {
  enter: { key: "Enter", code: "Enter", vk: 13, text: "\r" },
  tab: { key: "Tab", code: "Tab", vk: 9 },
  escape: { key: "Escape", code: "Escape", vk: 27 },
  backspace: { key: "Backspace", code: "Backspace", vk: 8 },
  delete: { key: "Delete", code: "Delete", vk: 46 },
  space: { key: " ", code: "Space", vk: 32, text: " " },
  home: { key: "Home", code: "Home", vk: 36 },
  end: { key: "End", code: "End", vk: 35 },
  pageup: { key: "PageUp", code: "PageUp", vk: 33 },
  pagedown: { key: "PageDown", code: "PageDown", vk: 34 },
  arrowup: { key: "ArrowUp", code: "ArrowUp", vk: 38 },
  arrowdown: { key: "ArrowDown", code: "ArrowDown", vk: 40 },
  arrowleft: { key: "ArrowLeft", code: "ArrowLeft", vk: 37 },
  arrowright: { key: "ArrowRight", code: "ArrowRight", vk: 39 },
};
for (let i = 1; i <= 12; i++) NAMED_KEYS[`f${i}`] = { key: `F${i}`, code: `F${i}`, vk: 111 + i };

/** Paste (Control+v, Meta+v, with or without Shift) and Shift+Insert: they would bring in the user's clipboard. */
export function isPasteCombo(combo: string): boolean {
  const parts = combo.toLowerCase().split("+");
  const main = parts.pop() ?? "";
  const has = (m: string) => parts.includes(m);
  return (main === "v" && (has("control") || has("meta"))) || (main === "insert" && has("shift"));
}

/** CDP key event for a key such as "Enter", "a" or "Shift+Tab"; null when the key is not supported. */
export function keyEvents(combo: string): KeyEvent | null {
  const parts = combo.split("+");
  const main = parts.pop() ?? "";
  let modifiers = 0;
  for (const m of parts) {
    const bit = MODIFIER_BITS[m.toLowerCase()];
    if (!bit) return null;
    modifiers |= bit;
  }
  const shift = (modifiers & MODIFIER_BITS.shift) !== 0;
  const typed = (modifiers & (MODIFIER_BITS.alt | MODIFIER_BITS.control | MODIFIER_BITS.meta)) === 0;
  let spec: { key: string; code: string; vk: number; text?: string };
  if (/^[a-z]$/i.test(main)) {
    // Capitals type as capitals.
    const up = main.toUpperCase();
    const key = shift || (typed && main !== main.toLowerCase()) ? up : main.toLowerCase();
    spec = { key, code: `Key${up}`, vk: up.charCodeAt(0), text: key };
  } else if (/^[0-9]$/.test(main)) {
    // Symbols above the digits on a US keyboard.
    const key = shift ? ")!@#$%^&*(".charAt(Number(main)) : main;
    spec = { key, code: `Digit${main}`, vk: main.charCodeAt(0), text: key };
  } else if (own(PUNCT_KEYS, main)) {
    spec = { key: main, code: PUNCT_KEYS[main][0], vk: PUNCT_KEYS[main][1], text: main };
  } else if (own(NAMED_KEYS, main.toLowerCase())) {
    spec = NAMED_KEYS[main.toLowerCase()];
  } else if (/^\S$/u.test(main)) {
    spec = { key: main, code: "", vk: 0, text: main };
  } else return null;
  const move = ARROW_MOVES[spec.key];
  const commands = move && (modifiers & ~MODIFIER_BITS.shift) === 0 ? [shift ? `${move}AndModifySelection` : move] : undefined;
  return { key: spec.key, code: spec.code, windowsVirtualKeyCode: spec.vk, modifiers, ...(typed && spec.text !== undefined ? { text: spec.text } : {}), ...(commands ? { commands } : {}) };
}
