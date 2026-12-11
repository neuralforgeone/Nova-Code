// Find in this conversation: the bar above the thread (ctrl f while the chat has
// focus). The editor's own ctrl f and Find in Files (ctrl shift f) are not touched.

import { createEffect, createSignal, on, onCleanup, onMount, type JSX } from "solid-js";
import { findCount, matchItems, stepMatch, textSpans } from "../../lib/findchat";
import { t } from "../../lib/i18n";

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

export function FindBar(props: { root: () => HTMLElement | null; watch: () => unknown; onClose: () => void; api?: (a: FindApi) => void }): JSX.Element {
  const [q, setQ] = createSignal("");
  const [hits, setHits] = createSignal<HTMLElement[]>([]);
  const [cur, setCur] = createSignal(0);
  let input!: HTMLInputElement;

  const clear = () => {
    for (const h of hits()) h.classList.remove("hitm", "hcur");
    HL()?.delete("nova-find");
    HL()?.delete("nova-find-cur");
  };

  /** Text highlights inside the matching items (the current one stronger). */
  const paint = () => {
    const hl = HL();
    if (!hl || !Highlight) return;
    const all: Range[] = [];
    const now: Range[] = [];
    hits().forEach((el, i) => {
      for (const n of readText(el)) {
        for (const [a, b] of textSpans(n.nodeValue ?? "", q())) {
          const r = document.createRange();
          r.setStart(n, a);
          r.setEnd(n, b);
          (i === cur() ? now : all).push(r);
        }
      }
    });
    hl.set("nova-find", new Highlight(...all));
    hl.set("nova-find-cur", new Highlight(...now));
  };

  const show = (scroll: boolean) => {
    hits().forEach((h, i) => h.classList.toggle("hcur", i === cur()));
    paint();
    const el = hits()[cur()];
    // An instant jump: off-screen items in a long thread have estimated heights, so a smooth
    // scroll aims at a guess and stops short.
    if (scroll && el) el.scrollIntoView({ block: "center", behavior: "auto" });
  };

  /** Searches the thread's items again; `keep` holds the place (the thread changed under it). */
  const run = (keep: boolean) => {
    clear();
    const root = props.root();
    if (!root || !q().trim()) {
      setHits([]);
      setCur(0);
      return;
    }
    const items = [...root.children].filter((el) => !el.classList.contains("empty")) as HTMLElement[];
    const found = matchItems(
      items.map((el) => readText(el).map((n) => n.nodeValue ?? "").join("")),
      q(),
    ).map((i) => items[i]);
    found.forEach((h) => h.classList.add("hitm"));
    const prev = hits()[cur()];
    setHits(found);
    // Same element if it is still there, else the same place in the list.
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
