// Keys, text and focus for the browser page on macOS. mac.rs calls this function with an
// operation and its DevTools parameters, in NovaCode's own script world: the page sees the
// events but cannot see or replace anything here. It answers with a JSON string.
(op, p) => {
  // `log`: the focus events WebKit sent by itself since the operation began. `dirty`: fields typed into since their last change event.
  const st = (window.__novaInput ??= { log: [], dirty: new WeakSet(), watched: new WeakSet(), from: null, menu: null, space: null, restore: null });
  const answer = (v = {}) => JSON.stringify(v);

  const frameDoc = (el) => {
    try {
      return el?.tagName === "IFRAME" ? el.contentDocument : null;
    } catch {
      return null;
    }
  };
  /** The focused element, inside open shadow roots and same-origin frames. */
  const active = () => {
    let a = document.activeElement;
    for (;;) {
      const inner = frameDoc(a)?.activeElement ?? a?.shadowRoot?.activeElement;
      if (!inner) return a ?? document.body ?? document.documentElement;
      a = inner;
    }
  };
  /** The element at a point of the page, and that point inside the element's own frame. */
  const under = (x, y) => {
    let el = null;
    for (let root = document; root; ) {
      const hit = root.elementFromPoint(x, y);
      if (!hit || hit === el) break;
      el = hit;
      const doc = frameDoc(el);
      if (doc) {
        const r = el.getBoundingClientRect();
        x -= r.left + el.clientLeft;
        y -= r.top + el.clientTop;
      }
      root = doc ?? el.shadowRoot;
    }
    return { el, x, y };
  };
  const winOf = (el) => el.ownerDocument.defaultView;
  const isPage = (el) => !el || el === el.ownerDocument.body || el === el.ownerDocument.documentElement;

  const NOT_TEXT = ["button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit"];
  const isInput = (el) => el.tagName === "INPUT";
  const isText = (el) => el.tagName === "TEXTAREA" || (isInput(el) && !NOT_TEXT.includes(el.type));
  const isEditable = (el) => (isText(el) && !el.readOnly && !el.disabled) || el.isContentEditable;
  /** A select that opens a menu. On macOS that is a system menu, which holds the app until someone closes it. */
  const isMenu = (el) => el?.tagName === "SELECT" && !el.multiple && el.size <= 1;

  const watch = (doc) => {
    if (st.watched.has(doc)) return;
    st.watched.add(doc);
    const w = doc.defaultView;
    const target = (e) => e.composedPath()[0];
    for (const type of ["focus", "blur", "focusin", "focusout", "mousemove"]) w.addEventListener(type, (e) => e.isTrusted && st.log.push([type, target(e)]), true);
    w.addEventListener("input", (e) => st.dirty.add(target(e)), true);
    w.addEventListener("change", (e) => st.dirty.delete(target(e)), true);
  };
  const changed = (el) => {
    if (st.dirty.has(el)) el.dispatchEvent(new (winOf(el).Event)("change", { bubbles: true }));
  };
  const begin = () => {
    st.log = [];
    st.from = active();
    watch(document);
    watch(st.from.ownerDocument);
  };
  /**
   * WebKit sends focus events only to the page that has the window's keyboard focus, which stays
   * with what the user is typing in. The ones it left out are sent here.
   */
  const end = () => {
    const from = st.from;
    const to = active();
    if (!from || from === to) return;
    const fire = (el, type, bubbles, other) => {
      if (!st.log.some(([t, e]) => t === type && e === el)) el.dispatchEvent(new (winOf(el).FocusEvent)(type, { bubbles, composed: true, relatedTarget: other }));
    };
    if (!isPage(from) && from.isConnected && winOf(from)) {
      changed(from);
      fire(from, "blur", false, to);
      fire(from, "focusout", true, to);
    }
    if (!isPage(to)) {
      fire(to, "focus", false, from);
      fire(to, "focusin", true, from);
    }
  };

  const KEYMODS = { altKey: 1, ctrlKey: 2, metaKey: 4, shiftKey: 8 };
  const mods = Object.fromEntries(Object.entries(KEYMODS).map(([k, bit]) => [k, ((p.modifiers ?? 0) & bit) !== 0]));

  const pointer = (type, at, buttons) => {
    const w = winOf(at.el);
    const init = { bubbles: true, cancelable: true, composed: true, view: w, clientX: at.x, clientY: at.y, button: type.endsWith("move") ? -1 : 0, buttons, ...mods };
    at.el.dispatchEvent(type.startsWith("pointer") ? new w.PointerEvent(type, { ...init, pointerId: 1, pointerType: "mouse", isPrimary: true }) : new w.MouseEvent(type, { ...init, button: 0 }));
  };

  /**
   * macOS may rewrite typed text ("--" to a dash, straight quotes to curly ones, the user's own
   * shortcuts), which spell checking being off prevents. Returns what puts the field back.
   */
  const exact = (el) => {
    const host = isText(el) ? el : el.closest?.("[contenteditable]");
    if (!host?.spellcheck) return () => {};
    const was = host.getAttribute("spellcheck");
    host.setAttribute("spellcheck", "false");
    return () => (was === null ? host.removeAttribute("spellcheck") : host.setAttribute("spellcheck", was));
  };
  const exec = (el, command, value) => {
    const restore = exact(el);
    el.ownerDocument.execCommand(command, false, value);
    restore();
  };
  const valueSet = (el) => {
    for (const type of ["input", "change"]) el.dispatchEvent(new (winOf(el).Event)(type, { bubbles: true }));
  };
  const choose = (el, index) => {
    if (index < 0 || index === el.selectedIndex) return;
    el.selectedIndex = index;
    valueSet(el);
  };
  const usable = (o) => !o.disabled && !o.parentElement?.disabled && !o.hidden;
  /** The option a typed text means: the same label or value, else the next label that starts with it. */
  const optionFor = (el, text) => {
    const want = text.trim().toLowerCase();
    const all = [...el.options];
    const label = (o) => o.label.trim().toLowerCase();
    const exact = all.findIndex((o) => usable(o) && (label(o) === want || o.value.toLowerCase() === want));
    if (exact >= 0 || !want) return exact;
    const from = want.length === 1 ? el.selectedIndex + 1 : 0;
    return [...all.slice(from), ...all.slice(0, from)].find((o) => usable(o) && label(o).startsWith(want))?.index ?? -1;
  };
  const stepOption = (el, by) => {
    let i = el.selectedIndex;
    do i += by;
    while (el.options[i] && !usable(el.options[i]));
    if (el.options[i]) choose(el, i);
  };

  /** Enter in a field: the form's default button, or the form itself when it has none and only one such field. */
  const submit = (el) => {
    changed(el);
    const form = el.form;
    if (!form) return;
    const fields = [...form.elements];
    const button = fields.find((e) => e.type === "submit") ?? form.querySelector("input[type=image]");
    if (button) button.click();
    else if (fields.filter((e) => isInput(e) && !NOT_TEXT.includes(e.type)).length <= 1) form.requestSubmit();
  };

  const shown = (el) => el.getClientRects().length > 0 && winOf(el).getComputedStyle(el).visibility !== "hidden";
  const TABBABLE = "a[href],area[href],button,input,select,textarea,summary,iframe,audio[controls],video[controls],[tabindex],[contenteditable]";
  const tab = (by) => {
    const list = [];
    const visit = (el) => {
      if (el.inert) return;
      const doc = frameDoc(el);
      const others = el.type === "radio" && el.name ? [...el.getRootNode().querySelectorAll("input[type=radio]")].filter((r) => r.name === el.name && r.form === el.form) : [];
      const inGroup = !others.length || (others.find((r) => r.checked) ?? others[0]) === el;
      if (!doc && inGroup && el.matches(TABBABLE) && el.tabIndex >= 0 && !el.matches(":disabled") && shown(el)) list.push(el);
      for (const c of [...(doc?.body ? [doc.body] : []), ...(el.shadowRoot?.children ?? []), ...el.children]) visit(c);
    };
    visit([...document.querySelectorAll("dialog:modal")].pop() ?? document.documentElement);
    list.sort((a, b) => (a.tabIndex || Infinity) - (b.tabIndex || Infinity) || 0);
    const at = list.indexOf(active());
    const next = list[at < 0 ? (by > 0 ? 0 : list.length - 1) : (at + by + list.length) % list.length];
    if (!next) return;
    next.focus();
    if (isText(next)) next.select();
  };

  const escape = (doc) => {
    const popover = [...doc.querySelectorAll("[popover]")].filter((e) => e.popover === "auto" && e.matches(":popover-open")).pop();
    const dialog = [...doc.querySelectorAll("dialog:modal")].pop();
    if (popover) popover.hidePopover();
    else if (dialog) {
      if (dialog.dispatchEvent(new (doc.defaultView.Event)("cancel", { cancelable: true }))) dialog.close();
    } else if (doc.fullscreenElement) void doc.exitFullscreen();
  };

  const scroll = (el, x, y) => {
    const root = el.ownerDocument.scrollingElement ?? el.ownerDocument.documentElement;
    let s = el;
    const scrolls = (e) => ["auto", "scroll"].includes(winOf(e).getComputedStyle(e)[y ? "overflowY" : "overflowX"]) && (y ? e.scrollHeight > e.clientHeight : e.scrollWidth > e.clientWidth);
    while (s && s !== root && !scrolls(s)) s = s.parentElement;
    (s ?? root).scrollBy({ left: x, top: y, behavior: "instant" });
  };
  /** How far a page key goes: most of the visible height, as browsers do. */
  const page = (el) => winOf(el).innerHeight * 0.875;

  const ARROWS = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
  const move = (el, way, unit) => winOf(el).getSelection().modify(mods.shiftKey ? "extend" : "move", way, unit);

  const arrow = (el) => {
    const [x, y] = ARROWS[p.key];
    const by = x || y;
    if (el.tagName === "SELECT") stepOption(el, by);
    else if (isInput(el) && el.type === "radio") {
      const group = [...el.getRootNode().querySelectorAll("input[type=radio]")].filter((r) => r.name === el.name && r.form === el.form && !r.disabled);
      const next = group[(group.indexOf(el) + by + group.length) % group.length];
      next.focus();
      next.click();
    } else if (isInput(el) && (el.type === "range" || (el.type === "number" && y))) {
      const before = el.value;
      if ((el.type === "range" && x ? x : -y) > 0) el.stepUp();
      else el.stepDown();
      if (el.value !== before) valueSet(el);
    } else if (isEditable(el)) {
      const far = mods.metaKey ? (y ? "documentboundary" : "lineboundary") : mods.altKey || mods.ctrlKey ? (y ? "paragraph" : "word") : y ? "line" : "character";
      move(el, x ? (x > 0 ? "right" : "left") : y > 0 ? "forward" : "backward", far);
    } else scroll(el, x * 40, y * 40);
  };

  // No undo or redo: WebKit would take the last edit of the whole window, which can be the user's in the chat.
  const EDITS = { a: "selectAll", b: "bold", i: "italic", u: "underline" };
  /** What the browser does for a key the page did not handle. `el` has the focus. */
  const act = (el) => {
    const key = p.key;
    const chord = mods.ctrlKey || mods.metaKey;
    const editable = isEditable(el);
    if (key === "Tab") {
      if (!chord && !mods.altKey) tab(mods.shiftKey ? -1 : 1);
    } else if (key === "Escape") escape(el.ownerDocument);
    else if (ARROWS[key]) arrow(el);
    else if (key === "Enter") {
      if (chord || mods.altKey) return;
      if (el.tagName === "TEXTAREA") exec(el, "insertText", "\n");
      else if (el.isContentEditable) exec(el, mods.shiftKey ? "insertLineBreak" : "insertParagraph");
      else if (isInput(el) && !["button", "submit", "reset", "image", "file", "color"].includes(el.type)) submit(el);
      else if (el.matches("a[href],area[href],button,input,summary")) el.click();
    } else if (key === "Backspace" || key === "Delete") {
      if (!editable) return;
      const way = key === "Delete" ? "forward" : "backward";
      const s = winOf(el).getSelection();
      const caret = isText(el) ? el.selectionStart === el.selectionEnd : s.isCollapsed;
      if (caret && (chord || mods.altKey)) s.modify("extend", way, mods.metaKey ? "lineboundary" : "word");
      exec(el, key === "Delete" ? "forwardDelete" : "delete");
    } else if (key === "Home" || key === "End") {
      const down = key === "End";
      if (editable) move(el, down ? "forward" : "backward", chord ? "documentboundary" : "lineboundary");
      else if (el.tagName === "SELECT") stepOption(el, down ? el.options.length - 1 - el.selectedIndex : -el.selectedIndex);
      else scroll(el, 0, down ? 1e7 : -1e7);
    } else if (key === "PageUp" || key === "PageDown") scroll(el, 0, key === "PageDown" ? page(el) : -page(el));
    else if (chord && !mods.altKey) {
      const command = EDITS[key.toLowerCase()];
      if (command) exec(el, command);
    } else if (p.text !== undefined) {
      if (editable) exec(el, "insertText", p.text);
      else if (key === " ") {
        if (el.matches("button,summary,input[type=button],input[type=submit],input[type=reset],input[type=checkbox],input[type=radio]")) st.space = el;
        else if (isPage(el) || !el.matches("select,input")) scroll(el, 0, mods.shiftKey ? -page(el) : page(el));
      } else if (el.tagName === "SELECT") choose(el, optionFor(el, p.text));
    }
  };

  /**
   * Sends one key event; false when the page cancelled it. WebKit acts on a script's keypress when
   * its charCode is Enter or Space (it submits the form, clicks, scrolls), which `act` does itself.
   */
  const keyEvent = (el, type, code) =>
    el.dispatchEvent(new (winOf(el).KeyboardEvent)(type, { key: p.key, code: p.code, keyCode: code, which: code, charCode: type === "keypress" && code > 32 ? code : 0, bubbles: true, cancelable: true, composed: true, view: winOf(el), ...mods }));

  switch (op) {
    // Around a native mouse event. `handled`: a select, which must not get the native event.
    case "before": {
      begin();
      const at = under(p.x, p.y);
      if (p.type === "mousePressed") {
        st.menu = isMenu(at.el) ? at.el : null;
        if (st.menu && !st.menu.disabled) {
          pointer("pointerdown", at, 1);
          st.menu.focus();
          end();
        }
      }
      const handled = !!st.menu && p.type !== "mouseMoved";
      if (handled && p.type === "mouseReleased") {
        if (at.el === st.menu && !st.menu.disabled) {
          pointer("pointerup", at, 0);
          pointer("click", at, 0);
        }
        st.menu = null;
      }
      return answer({ handled });
    }
    case "after": {
      if (p.type === "mouseMoved" && !st.log.some(([t]) => t === "mousemove")) {
        const at = under(p.x, p.y);
        if (at.el) {
          pointer("pointermove", at, 0);
          pointer("mousemove", at, 0);
        }
      }
      st.restore?.();
      st.restore = null;
      end();
      return answer();
    }
    // Text goes in natively ("after" follows), except where typing means choosing a value.
    case "text": {
      begin();
      const el = st.from;
      if (el.tagName === "SELECT") {
        choose(el, optionFor(el, p.text));
        return answer({ handled: true });
      }
      if (isInput(el) && ["date", "time", "datetime-local", "month", "week", "color", "range"].includes(el.type) && !el.disabled && !el.readOnly) {
        const before = el.value;
        el.value = p.text.trim();
        if (el.value !== before) valueSet(el);
        return answer({ handled: true });
      }
      st.restore = exact(el);
      return answer({ handled: false });
    }
    case "key": {
      begin();
      const el = st.from;
      if (el.tagName === "IFRAME" && !frameDoc(el)) return answer({ error: "The focus is in a frame from another site, where NovaCode cannot press keys on macOS. browser_click and browser_type work there." });
      if (p.type === "keyUp") {
        const go = keyEvent(el, "keyup", p.windowsVirtualKeyCode);
        if (go && p.key === " " && st.space === el) el.click();
        st.space = null;
      } else {
        let go = keyEvent(el, "keydown", p.windowsVirtualKeyCode);
        // The page may have moved the focus: the rest goes where it is now.
        const now = active();
        if (go && p.text !== undefined && now.tagName !== "SELECT") go = keyEvent(now, "keypress", p.text.charCodeAt(0));
        if (go) act(now);
      }
      end();
      return answer();
    }
  }
  return answer({ error: "unknown input operation" });
}
