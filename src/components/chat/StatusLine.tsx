// The live status line above the composer (DESIGN.md "Live agent status").
// A per-state glyph animation, a shimmering verb, the target decoding in,
// elapsed seconds, a token counter and "esc to stop". Hidden when idle.

import { Show, createEffect, createMemo, on, type JSX } from "solid-js";
import { isWaiting, type StatusKind } from "../../../sidecar/protocol.ts";
import { createTicker, decode, reducedMotion } from "../../lib/motion";
import type { Status } from "../../lib/thread";

const GLY = {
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
  setup: ["setup", "Setting up"],
  reply: ["write", "Writing the reply"],
  ask: ["wait", "Waiting for your answer"],
  approve: ["wait", "Waiting for your approval"],
  pick: ["wait", "Waiting for you to pick a run"],
  multi: ["agent", "Running in parallel on"],
  hold: ["wait", ""],
};

const shortT = (t: string) => (t.length > 52 ? "…" + t.slice(-50) : t);

export function fmtTokens(n: number) {
  return n < 1000 ? `${n} tokens` : `${(n / 1000).toFixed(1)}k tokens`;
}
export function fmtSecs(s: number) {
  return s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;
}

export function StatusLine(props: { status: Status | null; tokens: number; mine: boolean }): JSX.Element {
  let verb!: HTMLSpanElement;
  let target!: HTMLSpanElement;
  const g = createMemo(() => (props.status ? VERB[props.status.kind][0] : "think"));
  // 110 ms frames, like the mockup; only while the line shows and moves.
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
      () => props.status && [props.status.kind, props.status.target],
      (v, prev) => {
        if (!v || !props.status || !verb) return;
        // A hold names its own wait ("Waiting for you to hand back the browser").
        const text = props.status.kind === "hold" ? props.status.target : VERB[props.status.kind][1];
        // Waiting states say it all; the card above shows what is asked.
        const t = isWaiting(props.status.kind) ? "" : shortT(props.status.target);
        if (!prev || prev[0] !== v[0]) decode(verb, text, 200);
        if (!prev || prev[1] !== v[1] || prev[0] !== v[0]) decode(target, t, 240);
      },
    ),
  );
  return (
    <Show when={props.status}>
      {(st) => (
        <div class="agstat" data-g={isWaiting(st().kind) ? "wait" : g()} role="status" aria-live="polite" aria-label={st().kind === "hold" ? st().target : `${VERB[st().kind][1]} ${st().target}`}>
          <span class="agi" aria-hidden="true">
            {glyph()}
          </span>
          {/* Text is written by decode(), not by Solid, so the two never fight. */}
          <span class="agv" ref={verb} />
          <span class="agt" ref={target} />
          <span class="sp" />
          <span class="agm">
            {fmtSecs(secs())}
            {props.tokens ? ` · ${fmtTokens(props.tokens)}` : ""}
            {props.mine ? " · esc to stop" : ""}
          </span>
        </div>
      )}
    </Show>
  );
}
