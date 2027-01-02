// Find in files (ctrl shift f): a palette-style overlay. Searches as you type
// (Rust walks the project with the .gitignore rules), with case and regex
// toggles. Arrow keys move through matches; Enter opens one with openAt.

import { For, Show, createMemo, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { fmtNumber, t } from "../lib/i18n";
import { displayCombo, plainKey } from "../lib/keybindings";
import { isMac } from "../lib/os";
import { errText } from "../lib/errtext";
import type { FindHit, FindResults } from "../lib/ipc";
import { basename, dirname } from "../lib/paths";
import type { AppState } from "../state";

// The last search survives closing the overlay.
const [query, setQuery] = createSignal("");
const [caseSensitive, setCase] = createSignal(false);
const [regex, setRegex] = createSignal(false);

export function FindInFiles(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const ws = app.ws;
  const [results, setResults] = createSignal<FindResults | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [sel, setSel] = createSignal(0);
  const prevFocus = document.activeElement as HTMLElement | null;
  let input!: HTMLInputElement;
  let list!: HTMLDivElement;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let seq = 0;

  const run = () => {
    clearTimeout(timer);
    const text = query();
    if (!text) {
      // A search still under way must not fill the empty list.
      seq++;
      setBusy(false);
      setResults(null);
      setError(null);
      return;
    }
    timer = setTimeout(async () => {
      const my = ++seq;
      setBusy(true);
      try {
        const r = await ws.api.find({ text, regex: regex(), caseSensitive: caseSensitive() });
        if (my !== seq || r.cancelled) return;
        setResults(r);
        setError(null);
        setSel(0);
      } catch (e) {
        if (my === seq) setError(errText(e));
      } finally {
        if (my === seq) setBusy(false);
      }
    }, 180);
  };

  const groups = createMemo(() => {
    const out: { path: string; hits: { hit: FindHit; i: number }[] }[] = [];
    (results()?.hits ?? []).forEach((hit, i) => {
      const last = out[out.length - 1];
      if (last && last.path === hit.path) last.hits.push({ hit, i });
      else out.push({ path: hit.path, hits: [{ hit, i }] });
    });
    return out;
  });

  onMount(() => {
    input.focus();
    input.select();
    if (query()) run();
  });
  onCleanup(() => {
    clearTimeout(timer);
    seq++;
    prevFocus?.focus?.();
  });

  const open = (hit: FindHit) => {
    app.actions.closeFind();
    void ws.openAt(hit.path, hit.line);
  };

  const onKey = (e: KeyboardEvent) => {
    const hits = results()?.hits ?? [];
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!hits.length) return;
      setSel((sel() + (e.key === "ArrowDown" ? 1 : -1) + hits.length) % hits.length);
      list.querySelector(".fh.sel")?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter") {
      e.preventDefault();
      const h = hits[sel()];
      if (h) open(h);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      app.actions.closeFind();
    } else if (e.altKey && ["c", "r"].includes(plainKey(e, isMac()))) {
      e.preventDefault();
      (plainKey(e, isMac()) === "c" ? setCase : setRegex)((v) => !v);
      run();
    }
  };

  const summary = () => {
    const r = results();
    if (error()) return error();
    if (!query()) return t("type to search every file the Explorer shows");
    if (!r) return busy() ? t("searching…") : "";
    const n = r.hits.length;
    const files = new Set(r.hits.map((h) => h.path)).size;
    if (!n) return t("no matches in {n} files", { n: r.files });
    // A capped search shows "2000+": the count becomes text so the plus sign stays with it.
    const count = r.truncated ? `${fmtNumber(n)}+` : n;
    const text =
      n === 1 && !r.truncated
        ? t("1 match in 1 file")
        : files === 1
          ? t("{n} matches in 1 file", { n: count })
          : t("{n} matches in {files} files", { n: count, files });
    return r.truncated ? t("{summary} (first {max} shown)", { summary: text, max: "2000" }) : text;
  };

  return (
    <div class="scrim" onMouseDown={(e) => e.target === e.currentTarget && app.actions.closeFind()}>
      <div class="pal fif" role="dialog" aria-label={t("find in files")}>
        <div class="fifq">
          <input
            ref={input}
            value={query()}
            onInput={(e) => {
              setQuery(e.currentTarget.value);
              run();
            }}
            onKeyDown={onKey}
            placeholder={ws.project() ? t("Find in {project}", { project: ws.project()!.name }) : t("Find in files")}
            autocomplete="off"
            spellcheck={false}
            aria-label={t("text to find")}
            role="combobox"
            aria-expanded="true"
            aria-controls="fifres"
          />
          <button class="tog" aria-pressed={caseSensitive()} aria-label={t("match case")} aria-keyshortcuts="Alt+C" data-tip={`${t("match case")} (${displayCombo("alt+c")})`} onClick={() => (setCase(!caseSensitive()), run(), input.focus())}>
            Aa
          </button>
          <button class="tog" aria-pressed={regex()} aria-label={t("regular expression")} aria-keyshortcuts="Alt+R" data-tip={`${t("regular expression")} (${displayCombo("alt+r")})`} onClick={() => (setRegex(!regex()), run(), input.focus())}>
            .*
          </button>
        </div>
        <div class="fifs" classList={{ err: !!error() }} role="status">
          {summary()}
        </div>
        <div class="res" id="fifres" role="listbox" ref={list}>
          <For each={groups()}>
            {(g) => (
              <div class="fg">
                <div class="fgh">
                  <span>{basename(g.path)}</span>
                  <span class="fd">{dirname(g.path)}</span>
                  <span class="n">{g.hits.length}</span>
                </div>
                <For each={g.hits}>
                  {({ hit, i }) => (
                    <button
                      class="fh"
                      classList={{ sel: i === sel() }}
                      role="option"
                      aria-selected={i === sel()}
                      tabIndex={-1}
                      onMouseMove={() => setSel(i)}
                      onClick={() => open(hit)}
                    >
                      <span class="ln">{hit.line}</span>
                      <span class="pv">
                        {hit.preview.slice(0, hit.start)}
                        <mark>{hit.preview.slice(hit.start, hit.end)}</mark>
                        {hit.preview.slice(hit.end)}
                      </span>
                    </button>
                  )}
                </For>
              </div>
            )}
          </For>
          <Show when={busy() && !results()}>
            <div class="none">{t("searching…")}</div>
          </Show>
        </div>
      </div>
    </div>
  );
}
