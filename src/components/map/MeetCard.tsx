// Card for a place where two sessions changed the same or linked files.

import { For, Show, type JSX } from "solid-js";
import { t } from "../../lib/i18n";
import type { GeoFile } from "../../lib/mapgeo";
import type { Meeting } from "../../lib/mapothers";
import { basename } from "../../lib/paths";

/** First three file names, then how many are left. */
export const pathList = (paths: readonly string[]): string => [...paths.slice(0, 3), ...(paths.length > 3 ? [t("and {n} more", { n: paths.length - 3 })] : [])].join(", ");

export function MeetCard(props: {
  files: readonly GeoFile[];
  m: Meeting;
  /** Number of this meeting. */
  i: number;
  n: number;
  /** Narrow map: the card takes the full width. */
  dock: boolean;
  /** Hovered file name in the card, or -1. */
  onAim: (i: number) => void;
  onGo: (i: number) => void;
  onNext: () => void;
  onTell: () => void;
  onOther: () => void;
  onClose: () => void;
  ref: (el: HTMLDivElement) => void;
}): JSX.Element {
  const path = (i: number) => props.files[i]?.path ?? "";
  const words = (): string => {
    const { how, mine, theirs, other } = props.m;
    const what = { title: other.title, a: basename(path(mine)), b: pathList(theirs.map((j) => basename(path(j)))) };
    if (how === "same") return t("This session and “{title}” both changed {a}.", what);
    return how === "uses" ? t("This session changed {a}. It uses {b}, which “{title}” changed.", what) : t("This session changed {a}. “{title}” changed {b}, which uses it.", what);
  };
  const file = (j: number): JSX.Element => (
    <button data-tip={path(j)} onPointerEnter={() => props.onAim(j)} onPointerLeave={() => props.onAim(-1)} onClick={() => props.onGo(j)}>
      {basename(path(j))}
    </button>
  );
  return (
    <div class="mapcard pin" classList={{ dock: props.dock }} ref={props.ref}>
      <div class="t">
        <b>{t("Two sessions meet here")}</b>
        <Show when={props.n > 1}>
          <span>{t("{i} of {n}", { i: props.i + 1, n: props.n })}</span>
        </Show>
        <button class="x" aria-label={t("close")} onClick={() => props.onClose()}>
          ×
        </button>
      </div>
      <p class="s">{words()}</p>
      <Show when={props.m.how !== "same"}>
        <p class="s">{t("Git merges different files without a conflict. The code can still break.")}</p>
        <div class="tree">
          <div class="row">
            <span class="g" aria-hidden="true">
              ├
            </span>
            <span class="k">{t("here")}</span>
            <span class="v">{file(props.m.mine)}</span>
          </div>
          <div class="row">
            <span class="g" aria-hidden="true">
              └
            </span>
            <span class="k">{props.m.other.letter}</span>
            <span class="v">
              <For each={props.m.theirs.slice(0, 6)}>
                {(j, k) => (
                  <>
                    {k() ? ", " : ""}
                    {file(j)}
                  </>
                )}
              </For>
              <Show when={props.m.theirs.length > 6}>
                {", "}
                {t("and {n} more", { n: props.m.theirs.length - 6 })}
              </Show>
            </span>
          </div>
        </div>
      </Show>
      <div class="bb">
        <button class="btn" onClick={() => props.onTell()}>
          {t("tell the agent")}
        </button>
        <button class="btn" onClick={() => props.onOther()}>
          {t("open the other session")}
        </button>
        <Show when={props.n > 1}>
          <button class="btn" onClick={() => props.onNext()}>
            {t("next one")}
          </button>
        </Show>
      </div>
    </div>
  );
}
