// The "jump to code" highlight: openAt(path, line) marks the target line with
// a soft background (jline) and a one-off flash (jump), as in the mockup.
// Pure state, so it runs in tests without a DOM.

import { StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";

/** Marks a 1-based line. Clamped to the document. */
export const jumpTo = StateEffect.define<number>();
export const clearJump = StateEffect.define<null>();

interface JumpState {
  line: number | null;
  /** Alternates so a second jump to the same line restarts the flash animation. */
  flip: boolean;
  deco: DecorationSet;
}

export function clampLine(state: EditorState, line: number): number {
  return Math.max(1, Math.min(state.doc.lines, Math.floor(line) || 1));
}

function build(state: EditorState, line: number, flip: boolean): DecorationSet {
  const l = state.doc.line(line);
  return Decoration.set([Decoration.line({ class: `cm-jline ${flip ? "cm-jump-b" : "cm-jump-a"}` }).range(l.from)]);
}

export const jumpField = StateField.define<JumpState>({
  create: () => ({ line: null, flip: false, deco: Decoration.none }),
  update(v, tr) {
    for (const e of tr.effects) {
      if (e.is(jumpTo)) {
        const line = clampLine(tr.state, e.value);
        const flip = !v.flip;
        return { line, flip, deco: build(tr.state, line, flip) };
      }
      if (e.is(clearJump)) return { line: null, flip: v.flip, deco: Decoration.none };
    }
    if (v.line === null) return v;
    if (tr.docChanged) {
      const deco = v.deco.map(tr.changes);
      let line: number | null = null;
      deco.between(0, tr.state.doc.length, (from) => {
        line = tr.state.doc.lineAt(from).number;
      });
      return { ...v, line, deco };
    }
    return v;
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
});

/** The transaction spec that selects, scrolls to and flashes a line. */
export function revealLine(state: EditorState, line: number) {
  const l = state.doc.line(clampLine(state, line));
  return {
    selection: { anchor: l.from },
    effects: [jumpTo.of(l.number), EditorView.scrollIntoView(l.from, { y: "center" })],
  };
}

export const jumpExtension: Extension = jumpField;
