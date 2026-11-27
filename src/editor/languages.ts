// Syntax per file type. Each language loads on first use (its own chunk), so
// startup only pays for the editor core.

import type { Extension } from "@codemirror/state";
import { basename } from "../lib/paths";

type Loader = () => Promise<Extension>;

const js = (ts: boolean, jsx: boolean): Loader => async () => (await import("@codemirror/lang-javascript")).javascript({ typescript: ts, jsx });
const toml: Loader = async () => {
  const [{ StreamLanguage }, { toml }] = await Promise.all([import("@codemirror/language"), import("@codemirror/legacy-modes/mode/toml")]);
  return StreamLanguage.define(toml);
};

const BY_EXT: Record<string, [name: string, load: Loader]> = {
  rs: ["Rust", async () => (await import("@codemirror/lang-rust")).rust()],
  ts: ["TypeScript", js(true, false)],
  mts: ["TypeScript", js(true, false)],
  cts: ["TypeScript", js(true, false)],
  tsx: ["TypeScript JSX", js(true, true)],
  js: ["JavaScript", js(false, false)],
  mjs: ["JavaScript", js(false, false)],
  cjs: ["JavaScript", js(false, false)],
  jsx: ["JavaScript JSX", js(false, true)],
  json: ["JSON", async () => (await import("@codemirror/lang-json")).json()],
  jsonc: ["JSON", async () => (await import("@codemirror/lang-json")).json()],
  toml: ["TOML", toml],
  md: ["Markdown", async () => (await import("@codemirror/lang-markdown")).markdown()],
  markdown: ["Markdown", async () => (await import("@codemirror/lang-markdown")).markdown()],
  py: ["Python", async () => (await import("@codemirror/lang-python")).python()],
  pyi: ["Python", async () => (await import("@codemirror/lang-python")).python()],
  css: ["CSS", async () => (await import("@codemirror/lang-css")).css()],
  html: ["HTML", async () => (await import("@codemirror/lang-html")).html()],
  htm: ["HTML", async () => (await import("@codemirror/lang-html")).html()],
};

const BY_NAME: Record<string, string> = { "cargo.lock": "toml", "tsconfig.json": "jsonc", ".prettierrc": "json" };

function extOf(path: string): string {
  const name = basename(path).toLowerCase();
  if (BY_NAME[name]) return BY_NAME[name];
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i + 1) : "";
}

/** Display name of the file's language, "Plain text" when unknown. */
export function languageName(path: string): string {
  return BY_EXT[extOf(path)]?.[0] ?? "Plain text";
}

/** Loads the language support for a path, or null for plain text. */
export async function loadLanguage(path: string): Promise<Extension | null> {
  const l = BY_EXT[extOf(path)];
  return l ? l[1]() : null;
}
