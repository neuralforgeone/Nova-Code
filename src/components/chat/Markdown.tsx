// A reply rendered from Markdown, one top-level block at a time. While a reply streams only
// the blocks that changed (usually the last) are rebuilt: finished paragraphs and code blocks
// keep their DOM, so long replies stay cheap and a code block's "copied" state survives.

import { For, createMemo, untrack, type JSX } from "solid-js";
import { imageApi } from "../../lib/images";
import { t } from "../../lib/i18n";
import { createRenderer } from "../../lib/markdown";
import { absOf, isAbsPath } from "../../lib/pathmenu";

/** DOM nodes for one block. The HTML is already escaped. */
function nodes(html: string, root: string | null): Node[] {
  const box = document.createElement("template");
  box.innerHTML = html;
  for (const el of box.content.querySelectorAll<HTMLElement>(".mdimg")) void picture(el, root);
  return [...box.content.childNodes];
}

/** Loads a local picture. Its name stays as a link when that fails. */
async function picture(el: HTMLElement, root: string | null) {
  const path = el.dataset.img!;
  const abs = isAbsPath(path) ? path : root && absOf(root, path);
  if (!abs) return;
  const img = new Image();
  img.alt = el.dataset.alt ?? "";
  try {
    img.src = await imageApi.show(abs);
    await img.decode();
  } catch {
    return;
  }
  el.dataset.abs = abs;
  el.classList.add("on");
  // Enter opens it, like a click.
  Object.assign(el, { tabIndex: 0, role: "link", ariaLabel: t("open {name}", { name: img.alt || path }) });
  const words = document.createElement("span");
  words.textContent = img.alt;
  el.replaceChildren(img, ...(img.alt ? [words] : []));
}

export function Markdown(props: { text: string; class?: string; /** Folder for relative picture paths. */ root?: string | null }): JSX.Element {
  const render = createRenderer();
  const blocks = createMemo(() => render(props.text));
  return (
    <div class={props.class}>
      <For each={blocks()}>{(html) => nodes(html, untrack(() => props.root ?? null))}</For>
    </div>
  );
}
