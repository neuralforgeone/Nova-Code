// Find in files (ctrl shift f): a palette-style overlay. Searches as you type
// (Rust walks the project with the .gitignore rules), with case and regex
// toggles. Arrow keys move through matches; Enter opens one with openAt.

import { For, Show, createMemo, createSignal, onCleanup, onMount, type JSX } from "solid-js";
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
        if (my === seq) setError(e instanceof Error ? e.message : String(e));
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
    } else if (e.altKey && (e.key === "c" || e.key === "r")) {
      e.preventDefault();
      (e.key === "c" ? setCase : setRegex)((v) => !v);
      run();
    }
  };

  const summary = () => {
    const r = results();
    if (error()) return error();
    if (!query()) return "type to search every file the Explorer shows";
    if (!r) return busy() ? "searching…" : "";
    const n = r.hits.length;
    const files = new Set(r.hits.map((h) => h.path)).size;
    if (!n) return `no matches in ${r.files} files`;
    return `${n}${r.truncated ? "+" : ""} ${n === 1 ? "match" : "matches"} in ${files} ${files === 1 ? "file" : "files"}${r.truncated ? " (first 2000 shown)" : ""}`;
  };

  return (
    <div class="scrim" onMouseDown={(e) => e.target === e.currentTarget && app.actions.closeFind()}>
      <div class="pal fif" role="dialog" aria-label="find in files">
        <div class="fifq">
          <input
            ref={input}
            value={query()}
            onInput={(e) => {
              setQuery(e.currentTarget.value);
              run();
            }}
            onKeyDown={onKey}
            placeholder={`Find in ${ws.project()?.name ?? "files"}`}
            autocomplete="off"
            spellcheck={false}
            aria-label="text to find"
            role="combobox"
            aria-expanded="true"
            aria-controls="fifres"
          />
          <button class="tog" aria-pressed={caseSensitive()} title="match case (alt c)" onClick={() => (setCase(!caseSensitive()), run(), input.focus())}>
            Aa
          </button>
          <button class="tog" aria-pressed={regex()} title="regular expression (alt r)" onClick={() => (setRegex(!regex()), run(), input.focus())}>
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
            <div class="none">searching…</div>
          </Show>
        </div>
      </div>
    </div>
  );
}
