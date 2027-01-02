// Find in this conversation: the bar above the thread (ctrl f while the chat has
// focus). The editor's own ctrl f and Find in Files (ctrl shift f) are not touched.

import { createEffect, createSignal, on, onCleanup, onMount, type JSX } from "solid-js";
import { findCount, stepMatch, textSpans } from "../../lib/findchat";
import { t } from "../../lib/i18n";
import type { ThreadView } from "./view";

/** CSS Custom Highlight API, when the webview has it (WebView2 and WebKit do). */
const HL = () => (typeof CSS !== "undefined" && "highlights" in CSS ? (CSS as unknown as { highlights: Map<string, unknown> }).highlights : null);
const Highlight = (globalThis as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;

/** The text nodes a reader sees in a thread item, without the copy buttons' labels or the message actions (copy, fork…). */
function readText(el: HTMLElement): Text[] {
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement?.closest(".cpy, [role=toolbar]") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const out: Text[] = [];
  for (let n = w.nextNode(); n; n = w.nextNode()) out.push(n as Text);
  return out;
}

export interface FindApi {
  focus(): void;
}

export function FindBar(props: {
  /** The items with the query in them. */
  find: (q: string) => number[];
  watch: () => unknown;
  view: ThreadView;
  goTo: (item: number) => void;
  onClose: () => void;
  api?: (a: FindApi) => void;
}): JSX.Element {
  const [q, setQ] = createSignal("");
  const [hits, setHits] = createSignal<number[]>([]);
  const [cur, setCur] = createSignal(0);
  let input!: HTMLInputElement;
  let marked: Element[] = [];

  const clear = () => {
    for (const h of marked) h.classList.remove("hitm", "hcur");
    marked = [];
    HL()?.delete("nova-find");
    HL()?.delete("nova-find-cur");
  };

  /** Marks the matches that are on the page and their words (the current one stronger). */
  const paint = () => {
    clear();
    const on = new Set(props.view.rows());
    const now = hits()[cur()];
    const words: Record<"all" | "now", Range[]> = { all: [], now: [] };
    for (const i of hits()) {
      const row = on.has(i) ? props.view.row(i) : null;
      const box = row?.firstElementChild;
      if (!row || !box) continue;
      box.classList.add("hitm");
      box.classList.toggle("hcur", i === now);
      marked.push(box);
      if (!Highlight) continue;
      for (const n of readText(row)) {
        for (const [a, b] of textSpans(n.nodeValue ?? "", q())) {
          const r = document.createRange();
          r.setStart(n, a);
          r.setEnd(n, b);
          words[i === now ? "now" : "all"].push(r);
        }
      }
    }
    if (!Highlight) return;
    HL()?.set("nova-find", new Highlight(...words.all));
    HL()?.set("nova-find-cur", new Highlight(...words.now));
  };

  const show = (scroll: boolean) => {
    if (scroll && hits().length) props.goTo(hits()[cur()]);
    paint();
  };

  /** Searches the items again; `keep` holds the place (the thread changed under it). */
  const run = (keep: boolean) => {
    const found = props.find(q());
    const prev = hits()[cur()];
    setHits(found);
    // The same item if it still matches, else the same place in the list.
    const at = found.indexOf(prev);
    setCur(!keep ? 0 : at >= 0 ? at : Math.min(cur(), Math.max(0, found.length - 1)));
    show(!keep);
  };

  const move = (dir: 1 | -1) => {
    if (!hits().length) return;
    setCur(stepMatch(cur(), hits().length, dir));
    show(true);
  };

  // New or streaming items: search again once they are drawn (one pass per frame).
  let frame = 0;
  createEffect(
    on(
      props.watch,
      () => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => run(true));
      },
      { defer: true },
    ),
  );

  // Scrolling brings other rows.
  createEffect(on(() => props.view.rows(), paint, { defer: true }));

  const close = () => {
    clear();
    props.onClose();
  };

  onMount(() => {
    props.api?.({
      focus: () => {
        input.focus();
        input.select();
      },
    });
    input.focus();
  });
  onCleanup(() => {
    cancelAnimationFrame(frame);
    clear();
  });

  // Keys: "{i} of {n}", "no matches".
  const count = () => {
    const c = findCount(cur(), hits().length, q());
    return c ? t(c.key, c.vars) : "";
  };

  return (
    <div
      class="findbar"
      role="search"
      onKeyDown={(e) => {
        // On the box or a button: esc closes here and must not also stop a running turn.
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        close();
      }}
    >
      <label class="sr" for="chatfindq">
        {t("Find in this conversation")}
      </label>
      <input
        id="chatfindq"
        ref={input}
        class="sin"
        placeholder={t("Find in this conversation")}
        autocomplete="off"
        spellcheck={false}
        value={q()}
        onInput={(e) => {
          setQ(e.currentTarget.value);
          run(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            move(e.shiftKey ? -1 : 1);
          }
        }}
      />
      <span class="fn" aria-live="polite">
        {count()}
      </span>
      <button type="button" class="btn" aria-label={t("previous match")} data-tip={t("previous match")} disabled={!hits().length} onClick={() => move(-1)}>
          ↑
        </button>
        <button type="button" class="btn" aria-label={t("next match")} data-tip={t("next match")} disabled={!hits().length} onClick={() => move(1)}>
          ↓
        </button>
        <button type="button" class="btn" aria-label={t("close find")} data-tip={t("close find")} onClick={close}>
          ×
        </button>
    </div>
  );
}
