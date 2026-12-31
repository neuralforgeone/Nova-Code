import { afterEach, describe, expect, it } from "vitest";
import { setLang } from "./i18n";
import { isPicture, stepMeta, stepTarget } from "./stepmeta";

afterEach(() => setLang("en"));

// [English stored meta, English shown, Turkish shown]
const CASES: [string, string, string][] = [
  ["8 passed", "8 passed", "8 geçti"],
  ["2 failed", "2 failed", "2 başarısız"],
  ["8 passed · 2 failed", "8 passed · 2 failed", "8 geçti · 2 başarısız"],
  ["exit 1", "exit 1", "çıkış 1"],
  ["exit null", "exit null", "çıkış null"],
  ["exit ?", "exit ?", "çıkış ?"],
  ["1 line", "1 line", "1 satır"],
  ["12 lines", "12 lines", "12 satır"],
  ["1 match", "1 match", "1 eşleşme"],
  ["3 matches", "3 matches", "3 eşleşme"],
  ["200+ matches", "200+ matches", "200+ eşleşme"],
  ["1 file", "1 file", "1 dosya"],
  ["14 files", "14 files", "14 dosya"],
  ["about 370 tokens", "about 370 tokens", "yaklaşık 370 token"],
  ["1200 lines", "1,200 lines", "1.200 satır"],
  ["picture", "picture", "resim"],
  ["3 pictures", "3 pictures", "3 resim"],
  ["timed out after 30 s", "timed out after 30 s", "30 sn sonra zaman aşımı"],
  ["timed out", "timed out", "zaman aşımı"],
  ["done", "done", "tamam"],
  ["failed", "failed", "başarısız"],
  ["error", "error", "hata"],
  ["ok", "ok", "tamam"],
  ["ready", "ready", "hazır"],
  ["loaded", "loaded", "yüklendi"],
  ["not found", "not found", "bulunamadı"],
  ["stopped", "stopped", "durduruldu"],
  ["not finished", "not finished", "bitmedi"],
  ["denied by you", "denied by you", "sen reddettin"],
  ["switched off", "switched off", "kapalı"],
  ["blocked", "blocked by the hook", "hook engelledi"],
  ["no change", "no change", "değişiklik yok"],
  ["no isolation", "no isolation", "yalıtım yok"],
  ["up to date", "up to date", "güncel"],
  ["no remote", "no remote", "remote yok"],
  ["secrets from keychain", "secrets from keychain", "gizli değerler anahtar zincirinden"],
  ["not signed in: local main", "not signed in: local main", "giriş yapılmamış: yerel main"],
  ["offline: local main", "offline: local main", "çevrimdışı: yerel main"],
  ["1.4 s", "1.4 s", "1,4 sn"],
  ["320 ms", "320 ms", "320 ms"],
  ["not allowed in Review", "not allowed in Review", "İncele rolünde izin yok"],
  ["file not found", "file not found", "dosya bulunamadı"],
  ["../x is outside the project folder", "../x is outside the project folder", "../x proje klasörünün dışında"],
  ["old_string appears 3 times; add context or set replace_all", "old_string appears 3 times; add context or set replace_all", "old_string 3 kez geçiyor; bağlam ekle ya da replace_all kullan"],
];

describe("step results", () => {
  it("show in English as stored", () => {
    for (const [meta, en] of CASES) expect(stepMeta(meta), meta).toBe(en);
  });

  it("show in Turkish, with the numbers and names kept", () => {
    setLang("tr");
    for (const [meta, , tr] of CASES) expect(stepMeta(meta), meta).toBe(tr);
  });

  it("leave diff counts, tool text and empty results as they are", () => {
    setLang("tr");
    expect(stepMeta("+4 −2")).toBe("+4 −2");
    expect(stepMeta("")).toBe("");
    expect(stepMeta("Found 3 callers in the route table")).toBe("Found 3 callers in the route table");
    expect(stepMeta("8 geçti")).toBe("8 geçti");
  });
});

describe("project map rows", () => {
  it("show the file count in both languages", () => {
    expect(stepTarget("map", "9 files")).toBe("9 files");
    expect(stepTarget("map", "1 file")).toBe("1 file");
    setLang("tr");
    expect(stepTarget("map", "9 files")).toBe("9 dosya");
    expect(stepTarget("map", "1 file")).toBe("1 dosya");
  });

  it("show the file and note counts in both languages", () => {
    const cases: [string, string, string][] = [
      ["5 files, 2 notes", "5 files, 2 notes", "5 dosya, 2 not"],
      ["1 file, 1 note", "1 file, 1 note", "1 dosya, 1 not"],
      ["2 notes", "2 notes", "2 not"],
      ["1 note", "1 note", "1 not"],
    ];
    for (const [target, en] of cases) expect(stepTarget("map", target), target).toBe(en);
    setLang("tr");
    for (const [target, , tr] of cases) expect(stepTarget("map", target), target).toBe(tr);
  });
});

describe("setup step targets", () => {
  it("translate the shapes the app and the sidecar write, in both languages", () => {
    const cases: [string, string, string][] = [
      ["worktree nova/fix-login from origin/main", "worktree nova/fix-login from origin/main", "origin/main üzerinden worktree nova/fix-login"],
      ["fetch origin/main", "fetch origin/main", "origin/main için fetch"],
      ["fetch skipped", "fetch skipped", "fetch atlandı"],
      ["1 variable loaded", "1 variable loaded", "1 değişken yüklendi"],
      ["3 variables loaded", "3 variables loaded", "3 değişken yüklendi"],
      ["container from .devcontainer", "container from .devcontainer", ".devcontainer ile container"],
      ["devbox over SSH", "devbox over SSH", "SSH ile devbox"],
      ["this folder (not a git repository, so no worktree)", "this folder (not a git repository, so no worktree)", "bu klasör (git deposu değil, worktree yok)"],
      ["npm ci", "npm ci", "npm ci"],
    ];
    for (const [raw, en] of cases) expect(stepTarget("setup", raw), raw).toBe(en);
    setLang("tr");
    for (const [raw, , tr] of cases) expect(stepTarget("setup", raw), raw).toBe(tr);
  });

  it("never touch the targets of other step kinds (paths, commands)", () => {
    setLang("tr");
    expect(stepTarget("run", "fetch origin/main")).toBe("fetch origin/main");
    expect(stepTarget("read", "done")).toBe("done");
  });
});

describe("a step that read a picture", () => {
  const read = (path: string, lines: string[] = []) => isPicture({ kind: "read", path, start: 1, lines, total: lines.length });
  it("is known by its file, also in chats from before pictures were kept", () => {
    expect(read("docs/a.png")).toBe(true);
    expect(read("C:/shots/B 1.JPG")).toBe(true);
  });
  it("is known by what it brought: the pages of a PDF are pictures too", () => {
    expect(isPicture({ kind: "read", path: "a.pdf", start: 1, lines: [], total: 0, pics: ["s1/1.png", "s1/2.png"] })).toBe(true);
  });
  it("is not an empty file, nor a picture that is text", () => {
    expect(read("a.txt")).toBe(false);
    expect(read("logo.svg", ["<svg/>"])).toBe(false);
    expect(isPicture({ kind: "text", text: "a.png" })).toBe(false);
    expect(isPicture(undefined)).toBe(false);
  });
});
