// The live status line above the composer (DESIGN.md "Live agent status").
// A per-state glyph animation, a shimmering verb, the target decoding in,
// elapsed seconds, a token counter and "esc to stop". Hidden when idle.

import { Show, createEffect, createMemo, on, type JSX } from "solid-js";
import { isWaiting, type StatusKind } from "../../../sidecar/protocol.ts";
import { createTicker, decode, reducedMotion } from "../../lib/motion";
import type { Status } from "../../lib/thread";
import { fmtNumber, lang, t } from "../../lib/i18n";

export const GLY = {
  think: "⠁⠂⠄⡀⢀⠠⠐⠈",
  read: "▏▎▍▌▋▊▉▊▋▌▍▎",
  search: "◜◝◞◟",
  write: "▁▂▃▄▅▆▇▆▅▄▃▂",
  run: "◐◓◑◒",
  agent: "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏",
  setup: "⣾⣽⣻⢿⡿⣟⣯⣷",
  browse: "◴◷◶◵",
  wait: "●",
} as const;

/** Glyph and verb per state; the verb is English, the i18n key (show it with verbOf). */
export const VERB: Record<StatusKind, [keyof typeof GLY, string]> = {
  think: ["think", "Thinking"],
  read: ["read", "Reading"],
  search: ["search", "Searching"],
  write: ["write", "Writing"],
  edit: ["write", "Editing"],
  run: ["run", "Running"],
  skill: ["read", "Loading skill"],
  agent: ["agent", "Waiting for subagent"],
  agentread: ["read", "Reading output from"],
  browse: ["browse", "Using the browser on"],
  map: ["read", "Reading the project map"],
  setup: ["setup", "Setting up"],
  reply: ["write", "Writing the reply"],
  ask: ["wait", "Waiting for your answer"],
  approve: ["wait", "Waiting for your approval"],
  pick: ["wait", "Waiting for you to pick a run"],
  multi: ["agent", "Running in parallel on"],
  hold: ["wait", ""],
};

const shortT = (s: string) => (s.length > 52 ? "…" + s.slice(-50) : s);

/** The verb a state shows, in the UI language. */
export const verbOf = (k: StatusKind) => (VERB[k][1] ? t(VERB[k][1]) : "");

export function fmtTokens(n: number) {
  return n < 1000 ? t("{n} tokens", { n }) : t("{n}k tokens", { n: fmtNumber(n / 1000, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) });
}
export function fmtSecs(s: number) {
  return s >= 60 ? t("{m}m {s}s", { m: Math.floor(s / 60), s: s % 60 }) : t("{s}s", { s });
}

export function StatusLine(props: { status: Status | null; tokens: number; mine: boolean; /** Replaces the time, tokens and esc hint (the compare view). */ meta?: string }): JSX.Element {
  let verb!: HTMLSpanElement;
  let target!: HTMLSpanElement;
  const g = createMemo(() => (props.status ? VERB[props.status.kind][0] : "think"));
  // 110 ms frames, only while the line shows and moves.
  const frame = createTicker(110, () => !!props.status && g() !== "wait");
  // The clock needs a second tick even when the glyph is still (waiting states).
  const slow = createTicker(1000, () => !!props.status && g() === "wait");
  const glyph = () => {
    const f = GLY[g()];
    return reducedMotion() ? f[0] : f[frame() % f.length];
  };
  const secs = () => {
    void frame();
    void slow();
    return props.status ? Math.max(0, Math.floor((performance.now() - props.status.since) / 1000)) : 0;
  };
  createEffect(
    on(
      () => props.status && [props.status.kind, props.status.target, lang()],
      (v, prev) => {
        if (!v || !props.status || !verb) return;
        // A hold names its own wait ("Waiting for you to hand back the browser").
        const text = props.status.kind === "hold" ? t(props.status.target) : verbOf(props.status.kind);
        // Waiting states say it all; the card above shows what is asked.
        const tg = isWaiting(props.status.kind) ? "" : shortT(props.status.target);
        // A language switch redraws both.
        // A hold's text is its target, so a new target redraws it too ("2 runs wait…").
        if (!prev || prev[0] !== v[0] || prev[2] !== v[2] || (v[0] === "hold" && prev[1] !== v[1])) decode(verb, text, 200);
        if (!prev || prev[1] !== v[1] || prev[0] !== v[0] || prev[2] !== v[2]) decode(target, tg, 240);
      },
    ),
  );
  // The one announced status: it changes with the kind, never with the animation frames.
  const announced = createMemo(() => (props.status ? (props.status.kind === "hold" ? t(props.status.target) : verbOf(props.status.kind)) : ""));
  return (
    <>
    <span class="sr" role="status">{announced()}</span>
    <Show when={props.status}>
      {(st) => (
        <div class="agwrap">
        <div class="agstat" data-g={isWaiting(st().kind) ? "wait" : g()}>
          <span class="agi" aria-hidden="true">
            {glyph()}
          </span>
          {/* Text is written by decode(), not by Solid, so the two never fight. */}
          <span class="agv" ref={verb} />
          <span class="agt" ref={target} />
          <span class="sp" />
          <span class="agm">
            {props.meta ?? `${fmtSecs(secs())}${props.tokens ? ` · ${fmtTokens(props.tokens)}` : ""}`}
            <Show when={!props.meta && props.mine}>
              <span class="agesc"> · {t("esc to stop")}</span>
            </Show>
          </span>
        </div>
        </div>
      )}
    </Show>
    </>
  );
}
