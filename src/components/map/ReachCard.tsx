// Card that shows what a change can break, and the tests for it.

import { Show, type JSX } from "solid-js";
import { t, tn } from "../../lib/i18n";
import type { GeoFile } from "../../lib/mapgeo";
import { breaksOf } from "../../lib/mapreach";
import { basename } from "../../lib/paths";

export function ReachCard(props: {
  files: readonly GeoFile[];
  usedBy: number[][];
  i: number;
  /** Tests that use it directly. */
  tests: number;
  /** Narrow map: the card takes the full width. */
  dock: boolean;
  onBack: () => void;
  onTests: () => void;
  onClose: () => void;
  ref: (el: HTMLDivElement) => void;
}): JSX.Element {
  const path = () => props.files[props.i]?.path ?? "";
  const breaks = () => breaksOf(props.files, props.usedBy, props.i);
  return (
    <div class="mapcard pin" classList={{ dock: props.dock }} ref={props.ref}>
      <div class="t">
        <b data-tip={path()}>{basename(path())}</b>
        <span>{tn(breaks(), "can break {n} file", "can break {n} files")}</span>
        <button class="x" aria-label={t("close")} onClick={() => props.onClose()}>
          ×
        </button>
      </div>
      <p class="s">
        {t("1 uses this file, 2 uses one of those, and so on.")} {props.tests ? t("T is a test that uses it directly.") : t("No test file uses it directly.")}
      </p>
      <div class="bb">
        <button class="btn" onClick={() => props.onBack()}>
          {t("back")}
        </button>
        <Show when={props.tests}>
          <button class="btn" onClick={() => props.onTests()}>
            {t("run its tests")}
          </button>
        </Show>
      </div>
    </div>
  );
}
