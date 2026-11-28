// Mounts the app's one tooltip (src/lib/tooltip.ts) on this page. Rendered once
// at the root of each window; call sites only write data-tip="…".

import { onCleanup, onMount, type JSX } from "solid-js";
import { mountTooltips } from "../lib/tooltip";
import "../styles/tooltip.css";

export function Tooltips(): JSX.Element {
  onMount(() => onCleanup(mountTooltips()));
  return null;
}
