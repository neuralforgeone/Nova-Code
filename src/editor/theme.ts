// Editor look, from the design tokens in src/styles/tokens.css. Every color is
// a CSS variable, so one theme serves soft, hard and paper and follows a look
// change without rebuilding the editor. Matches the mockup's code view:
// mid-gray text, faint line numbers, keywords in fg, strings in green,
// comments dim italic.

import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";

const sel = "color-mix(in srgb, var(--acc) 24%, transparent)";

export const novaTheme = EditorView.theme({
  "&": { color: "var(--mid)", backgroundColor: "transparent", fontSize: "12px", height: "100%" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "var(--ui)", lineHeight: "1.7", userSelect: "text" },
  ".cm-content": { caretColor: "var(--acc)", padding: "10px 0 40px" },
  ".cm-line": { padding: "0 14px 0 6px" },
  ".cm-cursor, .cm-dropCursor": { borderLeft: "1.5px solid var(--acc)" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
    backgroundColor: `${sel} !important`,
  },
  ".cm-selectionMatch": { backgroundColor: "color-mix(in srgb, var(--acc) 12%, transparent)" },
  ".cm-activeLine": { backgroundColor: "rgba(127,127,127,.045)" },
  ".cm-gutters": { backgroundColor: "transparent", border: "none", color: "var(--faint)" },
  ".cm-lineNumbers .cm-gutterElement": { minWidth: "38px", padding: "0 6px 0 8px", textAlign: "right" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--dim)" },
  ".cm-chg-gutter": { width: "3px" },
  ".cm-chg-gutter .cm-gutterElement": { padding: "0" },
  ".cm-matchingBracket, &.cm-focused .cm-matchingBracket": {
    backgroundColor: "transparent",
    color: "var(--fg)",
    outline: "1px solid var(--line2)",
    borderRadius: "2px",
  },
  ".cm-nonmatchingBracket": { color: "var(--del)" },
  ".cm-searchMatch": {
    backgroundColor: "color-mix(in srgb, var(--acc) 16%, transparent)",
    outline: "1px solid color-mix(in srgb, var(--acc) 45%, transparent)",
    borderRadius: "2px",
  },
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "color-mix(in srgb, var(--acc) 34%, transparent)" },
  ".cm-foldPlaceholder": { backgroundColor: "var(--s3)", border: "1px solid var(--line)", color: "var(--dim)" },
  ".cm-tooltip": { backgroundColor: "var(--s2)", border: "1px solid var(--line2)", color: "var(--fg)", borderRadius: "var(--r2)" },
  // Find / replace and go-to-line panels.
  ".cm-panels": { backgroundColor: "var(--s2)", color: "var(--fg)", fontFamily: "var(--ui)", fontSize: "12px" },
  ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--line)" },
  ".cm-panels.cm-panels-bottom": { borderTop: "1px solid var(--line)" },
  ".cm-panel.cm-search, .cm-panel.cm-gotoLine, .cm-dialog": { padding: "8px 34px 8px 12px", display: "flex", flexWrap: "wrap", gap: "6px", alignItems: "center" },
  ".cm-panel.cm-search br": { flexBasis: "100%", height: 0, content: '""' },
  ".cm-panel input[type=text], .cm-panel .cm-textfield, .cm-dialog input": {
    background: "var(--s1)",
    border: "1px solid var(--line)",
    borderRadius: "var(--r2)",
    color: "var(--fg)",
    font: "12px var(--ui)",
    padding: "4px 8px",
    margin: "0",
    outline: "none",
    minWidth: "180px",
  },
  ".cm-panel input[type=text]:focus, .cm-panel .cm-textfield:focus, .cm-dialog input:focus": { borderColor: "var(--dim)" },
  ".cm-panel button, .cm-panel .cm-button, .cm-dialog button": {
    background: "none",
    backgroundImage: "none",
    border: "1px solid var(--line2)",
    borderRadius: "var(--r2)",
    color: "var(--mid)",
    font: "11.5px var(--ui)",
    padding: "3px 9px",
    margin: "0",
    cursor: "pointer",
    textTransform: "lowercase",
  },
  ".cm-panel button:hover, .cm-panel .cm-button:hover, .cm-dialog button:hover": { color: "var(--fg)", backgroundColor: "var(--s3)" },
  ".cm-panel label": { color: "var(--dim)", fontSize: "11.5px", display: "inline-flex", alignItems: "center", gap: "4px", margin: "0 2px" },
  ".cm-panel input[type=checkbox]": { accentColor: "var(--acc)", margin: "0" },
  ".cm-panel button[name=close], .cm-dialog button[name=close]": {
    position: "absolute",
    top: "6px",
    right: "8px",
    border: "0",
    fontSize: "16px",
    lineHeight: "1",
    padding: "2px 6px",
    color: "var(--dim)",
  },
});

export const novaHighlight = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword, t.definitionKeyword, t.modifier], color: "var(--fg)", fontWeight: "500" },
  { tag: [t.string, t.special(t.string), t.regexp, t.character], color: "var(--add)" },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: "var(--dim)", fontStyle: "italic" },
  { tag: [t.number, t.bool, t.null, t.atom], color: "var(--fg)" },
  { tag: [t.typeName, t.className, t.namespace], color: "var(--fg)" },
  { tag: [t.function(t.definition(t.variableName)), t.function(t.variableName), t.macroName], color: "var(--fg)" },
  { tag: [t.definition(t.variableName), t.definition(t.propertyName)], color: "var(--fg)" },
  { tag: [t.punctuation, t.separator, t.bracket, t.operator], color: "var(--dim)" },
  { tag: [t.meta, t.annotation, t.processingInstruction], color: "var(--dim)" },
  { tag: [t.tagName], color: "var(--fg)" },
  { tag: [t.attributeName, t.propertyName], color: "var(--mid)" },
  { tag: [t.heading], color: "var(--fg)", fontWeight: "600" },
  { tag: [t.strong], fontWeight: "600", color: "var(--fg)" },
  { tag: [t.emphasis], fontStyle: "italic" },
  { tag: [t.link, t.url], color: "var(--mid)", textDecoration: "underline" },
  { tag: [t.quote], color: "var(--dim)" },
  { tag: [t.monospace], color: "var(--add)" },
  { tag: [t.invalid], color: "var(--del)" },
  { tag: [t.inserted], color: "var(--add)" },
  { tag: [t.deleted], color: "var(--del)" },
]);

export const novaLook: Extension = [novaTheme, syntaxHighlighting(novaHighlight)];
