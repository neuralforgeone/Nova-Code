// A reply rendered from Markdown, one top-level block at a time. While a reply streams only
// the blocks that changed (usually the last) are rebuilt: finished paragraphs and code blocks
// keep their DOM, so long replies stay cheap and a code block's "copied" state survives.

import { For, createMemo, type JSX } from "solid-js";
import { createRenderer } from "../../lib/markdown";

/** DOM nodes for one block. The HTML is already escaped. */
function nodes(html: string): Node[] {
  const t = document.createElement("template");
  t.innerHTML = html;
  return [...t.content.childNodes];
}

export function Markdown(props: { text: string; class?: string }): JSX.Element {
  const render = createRenderer();
  const blocks = createMemo(() => render(props.text));
  return (
    <div class={props.class}>
      <For each={blocks()}>{(html) => nodes(html)}</For>
    </div>
  );
}
