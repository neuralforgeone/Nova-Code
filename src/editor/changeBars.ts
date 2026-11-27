// Gutter change bars against git HEAD: green for added or changed lines, red
// where lines were removed. The diff reruns shortly after typing stops.

import { StateEffect, StateField, type Text, type Extension } from "@codemirror/state";
import { EditorView, GutterMarker, ViewPlugin, gutter, type ViewUpdate } from "@codemirror/view";
import { lineMarks, textOf, type LineMarks } from "../lib/diffmodel";

/** Sets (or clears, with null) the HEAD text to compare against. */
export const setOriginal = StateEffect.define<string | null>();
const setMarks = StateEffect.define<LineMarks>();

interface BarState {
  original: Text | null;
  marks: LineMarks;
}

const NONE: LineMarks = { added: new Set(), removed: new Set() };

export const barField = StateField.define<BarState>({
  create: () => ({ original: null, marks: NONE }),
  update(v, tr) {
    let out = v;
    for (const e of tr.effects) {
      if (e.is(setOriginal)) {
        const original = e.value === null ? null : textOf(e.value);
        out = { original, marks: original ? lineMarks(original, tr.state.doc) : NONE };
      } else if (e.is(setMarks)) {
        out = { ...out, marks: e.value };
      }
    }
    return out;
  },
});

class Bar extends GutterMarker {
  constructor(readonly kind: "a" | "d") {
    super();
  }
  eq(o: Bar) {
    return o.kind === this.kind;
  }
  toDOM() {
    const el = document.createElement("div");
    el.className = `cm-chg ${this.kind}`;
    return el;
  }
}
const ADDED = new Bar("a");
const REMOVED = new Bar("d");

const recompute = ViewPlugin.fromClass(
  class {
    timer: ReturnType<typeof setTimeout> | undefined;
    constructor(readonly view: EditorView) {}
    update(u: ViewUpdate) {
      if (!u.docChanged || !u.state.field(barField).original) return;
      clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        const s = this.view.state.field(barField);
        if (s.original) this.view.dispatch({ effects: setMarks.of(lineMarks(s.original, this.view.state.doc)) });
      }, 180);
    }
    destroy() {
      clearTimeout(this.timer);
    }
  },
);

export const changeBars: Extension = [
  barField,
  recompute,
  gutter({
    class: "cm-chg-gutter",
    lineMarker(view, line) {
      const { marks } = view.state.field(barField);
      const n = view.state.doc.lineAt(line.from).number;
      return marks.added.has(n) ? ADDED : marks.removed.has(n) ? REMOVED : null;
    },
    lineMarkerChange: (u) => u.transactions.some((t) => t.effects.some((e) => e.is(setMarks) || e.is(setOriginal))),
    initialSpacer: () => ADDED,
  }),
];
