// Copy buttons on code blocks (rendered Markdown) and on step-card output. They copy the raw
// text as it is, show "copied" for a moment, and work while a reply still streams: rendered
// blocks are handled by one delegated click on their container.

import { t } from "./i18n";

const SHOWN_MS = 1200;
/** Buttons showing "copied" now: their own label, and the timer that puts it back. */
const shown = new WeakMap<HTMLElement, { label: string | null; timer: ReturnType<typeof setTimeout> }>();

/** Writes `text` to the clipboard; the button says "copied" (or "failed") for a moment. */
export async function copyFrom(btn: HTMLElement, text: string): Promise<boolean> {
  let ok = true;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    ok = false;
  }
  // The accessible name says it too: the aria-label, not the text, is what a screen reader reads.
  // A second click while it still says "copied" keeps the first label and restarts the timer.
  const prev = shown.get(btn);
  if (prev) clearTimeout(prev.timer);
  const label = prev ? prev.label : btn.getAttribute("aria-label");
  btn.textContent = ok ? t("copied") : t("failed");
  btn.setAttribute("aria-label", ok ? t("Copied") : t("Could not copy"));
  btn.classList.add("done");
  const timer = setTimeout(() => {
    shown.delete(btn);
    btn.textContent = t("copy");
    if (label !== null) btn.setAttribute("aria-label", label);
    btn.classList.remove("done");
  }, SHOWN_MS);
  shown.set(btn, { label, timer });
  return ok;
}

/** The code of the rendered block a copy button sits in, exactly as written (no label, no added newline). */
export const blockCode = (btn: HTMLElement) => btn.closest(".mdcode")?.querySelector("pre > code")?.textContent ?? "";

/** A container's click handler for the copy buttons of the code blocks rendered inside it; true when it was one. */
export function onCopyClick(e: MouseEvent): boolean {
  const b = (e.target as HTMLElement).closest?.("button[data-copy]") as HTMLElement | null;
  if (!b) return false;
  e.stopPropagation();
  void copyFrom(b, blockCode(b));
  return true;
}
