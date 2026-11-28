// The editor's extension set and the state factory the workspace uses for
// every opened file.

import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, indentOnInput, indentUnit } from "@codemirror/language";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import {
  EditorView,
  crosshairCursor,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  rectangularSelection,
} from "@codemirror/view";
import { changeBars } from "./changeBars";
import { jumpField } from "./jump";
import { novaLook } from "./theme";

/** Holds the file's language; filled in once its parser has loaded. */
export const languageSlot = new Compartment();
/** Settings › Editor: font size, tab size, word wrap, line numbers. */
export const prefsSlot = new Compartment();
export interface EditorLook {
  fontSize: number;
  tabSize: number;
  wordWrap: boolean;
  lineNumbers: boolean;
}
let look: EditorLook = { fontSize: 13, tabSize: 4, wordWrap: false, lineNumbers: true };
export function setEditorLook(l: EditorLook) {
  look = l;
}
export function prefsExtension(l: EditorLook = look): Extension[] {
  return [
    l.lineNumbers ? lineNumbers() : [],
    l.wordWrap ? EditorView.lineWrapping : [],
    EditorState.tabSize.of(l.tabSize),
    EditorView.theme({ ".cm-content, .cm-gutters": { fontSize: `${l.fontSize}px` } }),
  ];
}

/** Guesses the indent unit from the first indented lines: a tab, 2 or 4 spaces. */
export function detectIndent(text: string): string {
  let tabs = 0;
  let two = 0;
  let four = 0;
  let seen = 0;
  for (const line of text.split("\n", 2000)) {
    if (line.startsWith("\t")) tabs++;
    else {
      const m = /^( +)\S/.exec(line);
      if (!m) continue;
      const n = m[1].length;
      if (n % 4 === 0) four++;
      else if (n % 2 === 0) two++;
    }
    if (++seen > 200) break;
  }
  if (tabs > two + four) return "\t";
  return two > 0 && two * 3 >= four ? "  " : "    ";
}

export function editorExtensions(text: string): Extension[] {
  return [
    prefsSlot.of(prefsExtension()),
    changeBars,
    highlightActiveLineGutter(),
    history(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    indentUnit.of(detectIndent(text)),
    bracketMatching(),
    closeBrackets(),
    rectangularSelection(),
    crosshairCursor(),
    highlightActiveLine(),
    highlightSelectionMatches(),
    search({ top: true }),
    keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, indentWithTab]),
    jumpField,
    languageSlot.of([]),
    novaLook,
  ];
}

export function createEditorState(_path: string, text: string): EditorState {
  return EditorState.create({ doc: text, extensions: editorExtensions(text) });
}
