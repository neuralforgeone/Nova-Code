// A "changes" tab: HEAD against the work tree for one file, with @codemirror/merge.
// Unified by default, side by side on toggle. It reloads when the file, its open
// editor buffer or HEAD changes.

import { Show, createEffect, createSignal, on, onCleanup, type JSX } from "solid-js";
import { MergeView, unifiedMergeView } from "@codemirror/merge";
import { EditorState, type Extension } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import { loadLanguage } from "../editor/languages";
import { oldLineNumberGutter } from "../editor/oldNumbers";
import { novaLook } from "../editor/theme";
import { lineCounts, textOf } from "../lib/diffmodel";
import { t } from "../lib/i18n";
import { errText } from "../lib/errtext";
import { DIFF_LAYOUTS } from "../lib/settings";
import type { AppState } from "../state";

interface Sides {
  head: string;
  work: string;
  missing: boolean;
}

export function DiffView(props: { app: AppState; path: string }): JSX.Element {
  const app = props.app;
  const ws = app.ws;
  const [sides, setSides] = createSignal<Sides | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  let body!: HTMLDivElement;
  let destroy: (() => void) | undefined;
  let lang: { of: string; ext: Extension | null } = { of: "", ext: null };
  let loadSeq = 0;

  async function load(path: string) {
    const seq = ++loadSeq;
    try {
      const head = (await ws.api.headText(path).catch(() => null)) ?? "";
      let work = ws.docText(path);
      let missing = false;
      if (work === undefined) {
        work = await ws.api.readFile(path).then(
          (f) => f.text,
          (e: Error) => {
            if (/binary|too large|UTF-8/.test(e.message)) throw e;
            missing = true;
            return "";
          },
        );
      }
      const ext = lang.of === path ? lang.ext : await loadLanguage(path);
      if (seq !== loadSeq) return;
      lang = { of: path, ext };
      setError(null);
      setSides({ head, work, missing });
    } catch (e) {
      if (seq === loadSeq) setError(errText(e));
    }
  }

  // Reload on any change to this file (disk, editor, HEAD), lightly debounced.
  let timer: ReturnType<typeof setTimeout> | undefined;
  createEffect(
    on(
      () => [props.path, ws.revs[props.path]] as const,
      ([path], prev) => {
        clearTimeout(timer);
        if (!prev || prev[0] !== path) void load(path);
        else timer = setTimeout(() => void load(path), 250);
      },
    ),
  );
  onCleanup(() => clearTimeout(timer));

  const counts = () => {
    const s = sides();
    return s ? lineCounts(textOf(s.head), textOf(s.work)) : { added: 0, removed: 0 };
  };

  const gutterJump = (side: "a" | "b") =>
    lineNumbers({
      domEventHandlers: {
        mousedown(view, line) {
          if (side === "a") return false;
          void ws.openAt(props.path, view.state.doc.lineAt(line.from).number);
          return true;
        },
      },
    });

  const shared = (): Extension[] => [EditorState.readOnly.of(true), EditorView.editable.of(false), novaLook, lang.ext ?? []];

  // Build the merge view; keep the scroll position across rebuilds.
  createEffect(
    on(
      () => [sides(), app.settings().diffLayout] as const,
      ([s, layout]) => {
        const top = body?.querySelector(".cm-scroller")?.scrollTop ?? 0;
        destroy?.();
        destroy = undefined;
        if (!s || !body) return;
        const collapse = { margin: 3, minSize: 6 };
        if (layout === "split") {
          const mv = new MergeView({
            a: { doc: s.head, extensions: [gutterJump("a"), ...shared()] },
            b: { doc: s.work, extensions: [gutterJump("b"), ...shared()] },
            parent: body,
            gutter: true,
            highlightChanges: true,
            collapseUnchanged: collapse,
          });
          mv.b.scrollDOM.scrollTop = top;
          destroy = () => mv.destroy();
        } else {
          const v = new EditorView({
            parent: body,
            doc: s.work,
            extensions: [
              oldLineNumberGutter,
              gutterJump("b"),
              unifiedMergeView({ original: s.head, mergeControls: false, gutter: true, highlightChanges: true, syntaxHighlightDeletions: true, collapseUnchanged: collapse }),
              ...shared(),
            ],
          });
          v.scrollDOM.scrollTop = top;
          destroy = () => v.destroy();
        }
      },
    ),
  );
  onCleanup(() => destroy?.());

  return (
    <div class="diffv">
      <div class="edbar">
        <span class="p">{props.path}</span>
        <Show when={sides()}>
          <span class="c">
            <span class="a">+{counts().added}</span> <span class="d">−{counts().removed}</span>
          </span>
        </Show>
        <Show when={sides()?.missing}>
          <span class="hint">{t("deleted in the work tree")}</span>
        </Show>
        <span class="sp" />
        <span class="hint">{t("click a line number to open it")}</span>
        <div class="seg" role="group" aria-label={t("diff layout")}>
          {DIFF_LAYOUTS.map((l) => (
            <button aria-pressed={app.settings().diffLayout === l} onClick={() => app.actions.setDiffLayout(l)}>
              {l === "split" ? t("side by side") : t("unified")}
            </button>
          ))}
        </div>
        <button class="btn" disabled={sides()?.missing} onClick={() => void ws.openAt(props.path, 1)}>
          {t("open file")}
        </button>
      </div>
      <Show when={error()}>
        <div class="empty sm">
          <b>{t("No text diff")}</b>
          {error()}
        </div>
      </Show>
      <Show when={sides() && sides()!.head === sides()!.work.replace(/\r\n?/g, "\n") && !sides()!.missing}>
        <div class="empty sm">
          <b>{t("No changes")}</b>
          {t("This file matches HEAD.")}
        </div>
      </Show>
      <div class="dbody" ref={body} />
    </div>
  );
}
