// Crash reports (redaction, opt-in, preview before send), usage
// counts, notifications, updates and the language layer.

import { createRoot } from "solid-js";
import { describe, expect, it } from "vitest";
import { createCrash, osLine } from "./crash";
import { redactReport as redact } from "../../sidecar/redact.ts";
import { dictionaries, fmtNumber, lang, setLang, t } from "./i18n";
import { createNotify } from "./notify";
import { sanitizePrefs } from "./prefs";
import { createUpdates, type UpdateApi } from "./updates";
import { createUsage, restoreUsage } from "./usage";

const HOME = "C:\\Users\\ada";

describe("crash reports", () => {
  it("redact home paths, keys, tokens and long quoted text", () => {
    const s = redact(
      `at f (C:\\Users\\ada\\proj\\src\\x.ts:3) at g (C:/Users/ada/proj/y.ts) file:///C:/Users/ada/z key sk-ant-api03-abcdefghijklmnop token=ghp_abcdefghijklmnopqrstuvwxyz0123 Bearer abcdefghijkl password: hunter2hunter2 "${"x".repeat(150)}" C:\\Users\\bob\\other`,
      [HOME],
    );
    expect(s).not.toContain("ada");
    expect(s).not.toContain("bob");
    expect(s).not.toContain("sk-ant");
    expect(s).not.toContain("ghp_");
    expect(s).not.toContain("hunter2");
    expect(s).not.toContain("x".repeat(150));
    expect(s).toContain("at f (x.ts:3) at g (y.ts)");
    expect(s).toContain("[redacted]");
  });

  it("off: nothing is captured or sent; on: the user sees the report, then it goes", async () => {
    let on = false;
    let ep = "";
    const sent: string[] = [];
    const c = createRoot(() => createCrash({ enabled: () => on, endpoint: () => ep, version: () => "1.0.0", home: () => [HOME], send: async (_e, body) => void sent.push(body) }));
    expect(c.capture("ui-error", "boom at C:\\Users\\ada\\x")).toBeNull();
    expect(c.pending()).toEqual([]);
    on = true;
    const r = c.capture("ui-error", "boom at C:\\Users\\ada\\x", "Error: boom\n  at C:\\Users\\ada\\x.ts:1")!;
    expect(r.message).toBe("boom at x");
    expect(c.pending()).toHaveLength(1);
    expect(await c.sendReport(r.id)).toMatch(/No crash report endpoint/);
    ep = "http://127.0.0.1:4331/reports";
    on = false;
    expect(await c.sendReport(r.id)).toMatch(/off/);
    expect(sent).toEqual([]);
    on = true;
    expect(await c.sendReport(r.id)).toBeNull();
    expect(JSON.parse(sent[0])).toMatchObject({ app: "NovaCode", version: "1.0.0", kind: "ui-error" });
    expect(sent[0]).not.toContain("ada");
  });

  it("paths: repo-relative inside a project, else the file name; folder names never leave", () => {
    const root = "C:\\Users\\ada\\Documents\\secret-project";
    const s = redact(
      [
        `at f (C:\\Users\\ada\\Documents\\secret-project\\src\\app.ts:12:5)`,
        `at g (file:///C:/Users/ada/Documents/secret-project/src/lib/x.ts:3:1)`,
        `opened C:\\Users\\ada\\Documents\\secret-project`,
        `read ~\\Documents\\other-secret\\notes\\plan.md failed`,
        `copy D:\\work\\client-acme\\build\\out.log`,
        `linux /home/ada/clients/hush/main.rs:4`,
        `at h (http://tauri.localhost/assets/index-abc.js:1:200)`,
        `relative src/keep.ts and 1/2`,
      ].join("\n"),
      [HOME],
      [root],
    );
    expect(s).toContain("at f (src/app.ts:12:5)");
    expect(s).toContain("at g (src/lib/x.ts:3:1)");
    expect(s).toContain("opened .");
    expect(s).toContain("read plan.md failed");
    expect(s).toContain("copy out.log");
    expect(s).toContain("linux main.rs:4");
    expect(s).toContain("http://tauri.localhost/assets/index-abc.js:1:200");
    expect(s).toContain("relative src/keep.ts and 1/2");
    for (const secret of ["secret-project", "other-secret", "client-acme", "hush", "ada", "Documents"]) expect(s).not.toContain(secret);
  });

  it("core panics: queued only when on, redacted like the rest", async () => {
    let on = false;
    const c = createRoot(() => createCrash({ enabled: () => on, endpoint: () => "", version: () => "1.0.0", home: () => [HOME], send: async () => {} }));
    const panic = { message: "index out of bounds at C:\\Users\\ada\\Documents\\secret\\a.rs", location: "C:\\Users\\ada\\.cargo\\registry\\src\\x-1.0\\src\\lib.rs:10:5", thread: "tokio-1" };
    expect(await c.takeCore(async () => panic)).toBeNull();
    on = true;
    expect(await c.takeCore(async () => null)).toBeNull();
    const r = (await c.takeCore(async () => panic))!;
    expect(r.kind).toBe("core-panic");
    expect(r.message).toBe("panic: index out of bounds at a.rs");
    expect(r.stack).toBe("at lib.rs:10:5 (thread tokio-1)");
    expect(c.pending()).toHaveLength(1);
  });

  it("os line: OS name, version and web view only", () => {
    expect(osLine("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.2903.86")).toBe("Windows NT 10.0 · WebView2 131.0");
    expect(osLine("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)")).toBe("macOS 10.15.7 · WebKit 605.1");
    expect(osLine("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)")).toBe("Linux · WebKitGTK 605.1");
  });
});

describe("usage", () => {
  it("counts runs and output tokens per model and survives a reload", async () => {
    let store: string | null = null;
    const u = createRoot(() => createUsage({ load: async () => store, save: async (d) => void (store = d), now: () => 1000 }));
    u.add("Anthropic · Opus 5.5", 1200);
    u.add("Anthropic · Opus 5.5", 300);
    u.add("Scripted · demo", 50);
    expect(u.total()).toEqual({ runs: 3, tokens: 1550 });
    expect(restoreUsage(JSON.parse(store!)).models["Anthropic · Opus 5.5"]).toEqual({ runs: 2, tokens: 1500 });
    u.reset();
    expect(u.total()).toEqual({ runs: 0, tokens: 0 });
  });
});

describe("notifications", () => {
  it("nothing notifies in the foreground (more in notify.test.ts)", () => {
    const n = createNotify({ prefs: () => ({ needsYou: true, finished: true, failed: true, attention: false, sound: false }) });
    // jsdom-free: document may be undefined here, which counts as foreground.
    expect(n.update([{ id: "a", state: "working" }])).toEqual([]);
    expect(n.update([{ id: "a", state: "needs" }])).toEqual([]);
  });
});

describe("updates", () => {
  it("check, download (verified by the core), then restart only after asking", async () => {
    const calls: string[] = [];
    let ok = true;
    const api: UpdateApi = {
      version: async () => "1.0.0",
      check: async (e, ch) => (calls.push(`check ${e} ${ch}`), { version: "1.1.0", current: "1.0.0" }),
      download: async () => {
        calls.push("download");
        if (!ok) throw new Error("The update was refused: signature mismatch");
        return "1.1.0";
      },
      ready: async () => "1.1.0",
      install: async () => void calls.push("install"),
    };
    let answer = false;
    let ep = "";
    const u = createRoot(() => createUpdates({ api, endpoint: () => ep, channel: () => "beta", ask: async () => answer }));
    await u.check();
    expect(u.state()).toBe("error");
    expect(calls).toEqual([]);
    ep = "http://127.0.0.1:4330/{{channel}}/latest.json";
    await u.check();
    expect(u.state()).toBe("available");
    ok = false;
    await u.download();
    expect(u.state()).toBe("error");
    expect(u.statusText()).toMatch(/refused/);
    ok = true;
    await u.check();
    await u.download();
    expect(u.state()).toBe("ready");
    await u.installNow();
    expect(calls).not.toContain("install");
    answer = true;
    await u.installNow();
    expect(calls.at(-1)).toBe("install");
  });

  it("asks about unsaved files and saves settings before installing", async () => {
    const calls: string[] = [];
    const api = {
      version: async () => "1.0.0",
      check: async () => ({ version: "1.1.0", notes: "", date: null }),
      download: async () => {},
      ready: async () => "1.1.0",
      install: async () => void calls.push("install"),
    } as unknown as Parameters<typeof createUpdates>[0]["api"];
    let quit = false;
    const u = createRoot(() =>
      createUpdates({ api, endpoint: () => "http://127.0.0.1:4330/x.json", channel: () => "stable", ask: async () => true, mayQuit: async () => (calls.push("mayQuit"), quit), flush: async () => void calls.push("flush") }),
    );
    await u.installNow();
    expect(calls).toEqual(["mayQuit"]);
    quit = true;
    await u.installNow();
    expect(calls).toEqual(["mayQuit", "mayQuit", "flush", "install"]);
  });
});

describe("language", () => {
  it("switches live, fills placeholders and formats numbers per locale", () => {
    expect(lang()).toBe("en");
    expect(t("Usage counts reset")).toBe("Usage counts reset");
    setLang("tr");
    expect(t("Usage counts reset")).toBe("Kullanım sayıları sıfırlandı");
    expect(t("{runs} runs · {tokens} output tokens", { runs: 2, tokens: 12500 })).toBe("2 çalışma · 12.500 çıktı token'ı");
    expect(fmtNumber(1234.5)).toBe("1.234,5");
    expect(t("a string nobody translated")).toBe("a string nobody translated");
    setLang("en");
    expect(fmtNumber(1234.5)).toBe("1,234.5");
  });

  it("every Turkish entry keeps the English placeholders", () => {
    for (const [en, tr] of Object.entries(dictionaries.tr)) {
      const a = (en.match(/\{\w+\}/g) ?? []).sort().join();
      const b = (tr.match(/\{\w+\}/g) ?? []).sort().join();
      expect(b, `${en} → ${tr}`).toBe(a);
    }
  });

  it("prefs default to English, system motion and crash reports off", () => {
    const p = sanitizePrefs({ crash: { enabled: "yes", endpoint: "ftp://x" }, language: "de" });
    expect(p).toMatchObject({ language: "en", motion: "system", crash: { enabled: false, endpoint: "" }, updates: { endpoint: "" }, onboarded: false });
  });
});
