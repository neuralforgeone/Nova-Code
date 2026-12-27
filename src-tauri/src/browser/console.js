// Runs in every page of the browser on macOS, before the page's own scripts: sends console
// calls and uncaught errors to mac.rs, which checks them. WebKit has no other way to read them.
(() => {
  const MAX = 2000;
  const PER_SECOND = 200;
  const cut = (s) => (s.length > MAX ? s.slice(0, MAX) : s);

  // The first page can start before mac.rs has added the handler: its messages wait for it.
  let waiting = [];
  let sent = 0;
  let since = 0;
  const send = (m) => {
    const now = Date.now();
    if (now - since > 1000) {
      since = now;
      sent = 0;
    }
    if (++sent > PER_SECOND) return;
    waiting.push(JSON.stringify(m));
    flush(50);
  };
  const flush = (tries) => {
    const handler = window.webkit?.messageHandlers?.novaConsole;
    if (handler) for (const m of waiting.splice(0)) handler.postMessage(m);
    else if (tries) setTimeout(() => flush(tries - 1), 20);
    else waiting = [];
  };

  const describe = (v, depth) => {
    if (v instanceof Error) return `${v.name}: ${v.message}${v.stack ? `\n${v.stack}` : ""}`;
    if (typeof v === "string") return depth ? JSON.stringify(v) : v;
    if (typeof v !== "object" || v === null) return String(v);
    if (v instanceof Node) return v.nodeType === 1 ? v.cloneNode(false).outerHTML : v.nodeName;
    const name = v.constructor?.name ?? "Object";
    if (depth > 1) return Array.isArray(v) ? `Array(${v.length})` : name;
    const keys = Object.keys(v);
    const more = keys.length > 10 ? ", …" : "";
    if (Array.isArray(v)) return `[${v.slice(0, 10).map((x) => describe(x, depth + 1)).join(", ")}${more}]`;
    const body = keys.slice(0, 10).map((k) => `${k}: ${describe(v[k], depth + 1)}`).join(", ");
    return `${name === "Object" ? "" : `${name} `}{${body}${more}}`;
  };
  const safe = (v) => {
    try {
      return cut(describe(v, 0));
    } catch {
      return "(unreadable value)";
    }
  };

  const TYPES = { log: "log", info: "info", debug: "debug", warn: "warning", error: "error", trace: "trace", dir: "dir", table: "table", assert: "assert" };
  for (const [name, type] of Object.entries(TYPES)) {
    const real = console[name];
    if (typeof real !== "function") continue;
    console[name] = function (...args) {
      const shown = name === "assert" ? args.slice(1) : args;
      if (name !== "assert" || !args[0]) send({ type, args: shown.slice(0, 20).map(safe) });
      return real.apply(this, args);
    };
  }
  addEventListener("error", (e) => e instanceof ErrorEvent && send({ type: "exception", args: [e.error instanceof Error ? safe(e.error) : cut(e.message)] }), true);
  addEventListener("unhandledrejection", (e) => send({ type: "exception", args: [cut(`Uncaught (in promise) ${safe(e.reason)}`)] }));
})();
