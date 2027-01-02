// UI language layer: every string goes through t() with the English text as the key
// (gettext style), e.g. t("Kept {run} · {model}", { run: "r2", model: "Opus 5.5" }).
// Switching language is a signal, so no restart; a missing translation shows English.

import { createSignal } from "solid-js";
import { TR } from "../i18n/tr";

export type Lang = "en" | "tr";
export const LANGS: readonly { id: Lang; name: string }[] = [
  { id: "en", name: "English" },
  { id: "tr", name: "Türkçe" },
];

const DICTS: Record<Lang, Record<string, string>> = { en: {}, tr: TR };
const LOCALES: Record<Lang, string> = { en: "en-US", tr: "tr-TR" };

const [lang, setLangRaw] = createSignal<Lang>("en");
export { lang };

export function setLang(l: Lang) {
  setLangRaw(l);
  if (typeof document !== "undefined") document.documentElement.lang = l;
}

/** The UI text for `key` in the current language, with {name} filled from `vars`. */
export function t(key: string, vars?: Record<string, string | number>): string {
  const s = DICTS[lang()][key] ?? key;
  if (!vars) return s;
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? fmtVar(vars[k]) : m));
}

const fmtVar = (v: string | number) => (typeof v === "number" ? fmtNumber(v) : v);

/** Plural choice: t(n === 1 ? one : many) with English rules; Turkish nouns do not change after numbers. */
export function tn(n: number, one: string, many: string, vars?: Record<string, string | number>): string {
  return t(n === 1 ? one : many, { n, ...(vars ?? {}) });
}

export const locale = () => LOCALES[lang()];

/** Making a format is slow, and every line with a number in it asks for one. */
const plain = new Map<string, Intl.NumberFormat>();

export function fmtNumber(n: number, opts?: Intl.NumberFormatOptions): string {
  const l = locale();
  if (opts) return new Intl.NumberFormat(l, opts).format(n);
  const f = plain.get(l) ?? new Intl.NumberFormat(l);
  plain.set(l, f);
  return f.format(n);
}

export function fmtDate(t: number | Date, opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }): string {
  return new Intl.DateTimeFormat(locale(), opts).format(t);
}

export function fmtTime(t: number | Date): string {
  return new Intl.DateTimeFormat(locale(), { hour: "2-digit", minute: "2-digit" }).format(t);
}

/** Every key the dictionaries know, for the coverage test. */
export const dictionaries = DICTS;
