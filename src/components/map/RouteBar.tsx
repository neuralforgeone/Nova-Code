// The agent's route as a row of signs under the map.

import { Index, Show, createEffect, type JSX } from "solid-js";
import type { Stop } from "../../lib/maproute";
import { t, tn } from "../../lib/i18n";
import { createTicker, reducedMotion } from "../../lib/motion";
import { stepLabel } from "../../lib/stepmeta";
import { GLY } from "../chat/StatusLine";

/** Sign for a kind of stop. */
const SIGN: Record<string, string> = { read: "o", grep: "/", glob: "/", edit: "o", write: "o", run: "$" };
/** Moving sign while the agent works. */
const MOVES: Record<string, string> = { read: GLY.read, grep: GLY.search, glob: GLY.search, edit: GLY.write, write: GLY.write, run: GLY.run };

/** Colour class for a stop. */
const shade = (s: Stop): string => (s.kind === "read" ? "rtread" : s.kind === "edit" || s.kind === "write" ? "rtchange" : s.kind === "run" ? "rtrun" : "rtsearch");

/** Text for a stop, like the chat's row. */
function tipOf(s: Stop): string {
  let out = `${t(s.kind)} ${stepLabel(s.kind, s.target)}`;
  if (s.times > 1) out += ` ×${s.times}`;
  if (s.lines[0]) out += ` +${s.lines[0]}`;
  if (s.lines[1]) out += ` −${s.lines[1]}`;
  return out;
}

export function RouteBar(props: {
  stops: Stop[];
  /** Current stop of the replay, or null. */
  at: number | null;
  /** The agent works on this route now. */
  live: boolean;
  /** Text on the right instead of the route's. "" for none. */
  note: string;
  /** Starts or ends the replay. Hidden while the agent works. */
  onPlay?: () => void;
  onPick: (i: number) => void;
}): JSX.Element {
  let strip!: HTMLDivElement;
  const refs: HTMLButtonElement[] = [];
  // Only runs while the agent works.
  const frame = createTicker(110, () => props.live && !reducedMotion());

  // Keeps the current stop in view. Only the row scrolls.
  createEffect(() => {
    const list = props.stops;
    const el = refs[props.at ?? list.length - 1];
    if (!el) return;
    const left = el.offsetLeft;
    const right = left + el.offsetWidth;
    if (left < strip.scrollLeft) strip.scrollLeft = left;
    else if (right > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = right - strip.clientWidth;
  });

  const sign = (s: Stop, i: number): string => {
    if (props.live && i === props.stops.length - 1) {
      const f = MOVES[s.kind];
      return reducedMotion() ? f[0] : f[frame() % f.length];
    }
    return SIGN[s.kind];
  };

  /** The stop described on the right. */
  const current = (): Stop | undefined => props.stops[props.at ?? (props.live ? props.stops.length - 1 : -1)];

  const counts = (): string => {
    const steps = props.stops.reduce((n, s) => n + s.times, 0);
    const ok = props.stops.filter((s): s is Stop & { path: string } => s.path !== null && s.state === "ok");
    const opened = new Set(ok.map((s) => s.path)).size;
    const changed = new Set(ok.filter((s) => s.kind === "edit" || s.kind === "write").map((s) => s.path)).size;
    return [tn(steps, "{n} step", "{n} steps"), opened ? tn(opened, "{n} file opened", "{n} files opened") : "", changed ? t("{n} changed", { n: changed }) : ""].filter(Boolean).join(", ");
  };

  const words = (): string => {
    if (props.note) return props.note;
    const cur = current();
    if (cur) return tipOf(cur);
    return props.stops.length ? counts() : t("The agent's route shows here.");
  };

  return (
    <div class="rtbar" role="group" aria-label={t("the agent's route")}>
      <Show when={props.stops.length > 0 && props.onPlay}>
        <button
          type="button"
          class="rtplay"
          aria-label={props.at !== null ? t("stop the replay") : t("replay the route")}
          data-tip={props.at !== null ? t("stop the replay") : t("replay the route")}
          onClick={() => props.onPlay?.()}
        >
          {props.at !== null ? "■" : "▸"}
        </button>
      </Show>
      <div class="rtstrip" ref={strip}>
        {/* Rows by index, so older stops stay as they are. */}
        <Index each={props.stops}>
          {(s, i) => (
            <>
              <Show when={i > 0}>
                <span class="rtdash" aria-hidden="true">─</span>
              </Show>
              <button
                type="button"
                tabIndex={-1}
                class={`rtstop ${shade(s())}`}
                classList={{ rtfail: s().state === "fail", rtlater: props.at !== null && i > props.at, rtnow: props.at === i }}
                ref={(el) => (refs[i] = el)}
                data-tip={tipOf(s())}
                aria-label={tipOf(s())}
                onClick={() => props.onPick(i)}
              >
                <span class="rtsign" aria-hidden="true">
                  {sign(s(), i)}
                </span>
              </button>
            </>
          )}
        </Index>
      </div>
      <span class="rtnote">{words()}</span>
    </div>
  );
}
