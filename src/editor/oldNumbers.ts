// Old (HEAD) line numbers for the unified diff, as a gutter left of the new
// line numbers: kept lines show their old number, added lines show none, and
// each removed block shows the old numbers of its lines, one per row.

import { getChunks, getOriginalDoc, type Chunk } from "@codemirror/merge";
import type { EditorState } from "@codemirror/state";
import { GutterMarker, gutter } from "@codemirror/view";
import { oldLineNumbers, type OldNumbers } from "../lib/diffmodel";

class Num extends GutterMarker {
  constructor(readonly text: string) {
    super();
  }
  eq(o: Num) {
    return o instanceof Num && o.text === this.text;
  }
  toDOM() {
    return document.createTextNode(this.text);
  }
}

class Nums extends GutterMarker {
  constructor(readonly nums: number[]) {
    super();
  }
  eq(o: Nums) {
    return o instanceof Nums && o.nums.join() === this.nums.join();
  }
  toDOM() {
    const el = document.createElement("div");
    el.className = "cm-oldNums";
    for (const n of this.nums) {
      const row = document.createElement("div");
      row.textContent = String(n);
      el.appendChild(row);
    }
    return el;
  }
}

const cache = new WeakMap<readonly Chunk[], OldNumbers>();

function numbers(state: EditorState): OldNumbers | null {
  const r = getChunks(state);
  if (!r) return null;
  let d = cache.get(r.chunks);
  if (!d) {
    d = oldLineNumbers(getOriginalDoc(state), state.doc, r.chunks);
    cache.set(r.chunks, d);
  }
  return d;
}

export const oldLineNumberGutter = gutter({
  class: "cm-lineNumbers cm-oldNumbers",
  lineMarker(view, line) {
    const n = numbers(view.state)?.byLine[view.state.doc.lineAt(line.from).number];
    return n == null ? null : new Num(String(n));
  },
  widgetMarker(view, _widget, block) {
    const nums = numbers(view.state)?.deleted.get(block.from);
    return nums && block.height > 0 ? new Nums(nums) : null;
  },
  lineMarkerChange: (u) => getChunks(u.state)?.chunks !== getChunks(u.startState)?.chunks,
  initialSpacer: (view) => new Num(String(getOriginalDoc(view.state).lines)),
});
