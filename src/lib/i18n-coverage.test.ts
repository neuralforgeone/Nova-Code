// Every UI string written as a literal in t("…"), tr("…"), tx("…") or tn(n, "…", "…")
// has a Turkish entry. Strings passed in variables are covered where they are defined.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { TR } from "../i18n/tr";
import { SLASH } from "./slash";
import { CATALOG } from "./agentcfg";

const ROOT = path.resolve(__dirname, "..");
/** Calls named t() that are not translation: sessions.ts reads a pull request with a local t(field). */
const NOT_UI = new Set(["url", "owner", "repo", "headSha"]);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n);
    if (statSync(p).isDirectory()) return n === "i18n" ? [] : files(p);
    return /\.(ts|tsx)$/.test(n) && !/\.test\.ts$/.test(n) ? [p] : [];
  });
}

/** The literal first arguments (and both forms of tn) in one file. */
function keys(text: string): string[] {
  const out: string[] = [];
  const src = text
    .split("\n")
    .filter((l) => !/^\s*(\/\/|\*)/.test(l))
    .join("\n");
  const lit = String.raw`"((?:[^"\\]|\\.)*)"`;
  for (const m of src.matchAll(new RegExp(String.raw`\b(?:t|tr|tx)\(\s*` + lit, "g"))) out.push(m[1]);
  for (const m of src.matchAll(new RegExp(String.raw`\btn\([^,()]+,\s*` + lit + String.raw`\s*,\s*` + lit, "g"))) out.push(m[1], m[2]);
  return out.map((k) => k.replace(/\\"/g, '"').replace(/\\n/g, "\n"));
}

describe("Turkish coverage", () => {
  it("every literal UI string has a Turkish entry", () => {
    const missing: string[] = [];
    for (const f of files(ROOT)) for (const k of keys(readFileSync(f, "utf8"))) if (!(k in TR) && !NOT_UI.has(k)) missing.push(`${path.relative(ROOT, f)}: ${k}`);
    expect([...new Set(missing)]).toEqual([]);
  });

  it("provider catalog descriptions (shown as t(desc)) have Turkish entries", () => {
    expect(CATALOG.map((c) => c.desc).filter((d) => !(d in TR))).toEqual([]);
  });

  it("slash command descriptions (shown as t(desc)) have Turkish entries", () => {
    expect(SLASH.map((c) => c.desc).filter((d) => !(d in TR))).toEqual([]);
  });
});
