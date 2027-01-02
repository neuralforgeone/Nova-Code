// The mini chat window is its own webview, so it shares nothing in memory
// with the main window. The main window sends it a snapshot of the sessions
// (throttled), and it sends back what the user does (send, approve, answer).

import { createEffect, createRoot, on } from "solid-js";
import type { Answer, Decision, StatusKind } from "../../sidecar/protocol.ts";
import { lang, type Lang } from "./i18n";
import type { Sessions } from "./sessions";
import type { Item } from "./thread";

export interface MiniSession {
  id: string;
  title: string;
  project: string;
  state: string;
  meta: string;
  /** `ms` is how long the run has been going, so the mini window's clock agrees. */
  status: { kind: StatusKind; target: string; ms: number } | null;
  tokens: number;
  running: boolean;
  last: string;
  approval: { id: string; title: string } | null;
  question: { id: string; question: string; options: string[]; multi?: boolean } | null;
}

export interface MiniSnapshot {
  sessions: MiniSession[];
  current: string | null;
  /** The main window's UI language: the mini window follows it live (its meta lines come translated). */
  lang: Lang;
}

export type MiniCmd =
  | { type: "hello" }
  | { type: "send"; sid: string; text: string }
  | { type: "approve"; sid: string; id: string; decision: Decision }
  | { type: "answer"; sid: string; id: string; answer: Answer | null }
  | { type: "stop"; sid: string };

export const MINI_STATE = "nova://mini-state";
export const MINI_CMD = "nova://mini-cmd";

// Both look from the end: this runs for every word of every chat.
const lastReply = (items: readonly Item[]): string => {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.k === "text" && !it.narration) return it.text;
  }
  return "";
};
/** From the newest message on: cards wait nowhere else. */
const newestTurn = (items: readonly Item[]): readonly Item[] => {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.k === "user" && !it.steered) return items.slice(i);
  }
  return items;
};

/** What the mini window shows, from the live sessions. */
export function snapshot(s: Sessions): MiniSnapshot {
  const now = performance.now();
  const sessions = s
    .list()
    .filter((m) => !m.archived && !m.runOf)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 30)
    .map((m): MiniSession => {
      const c = s.chat(m.id);
      const t = c?.thread();
      const items = t?.items ?? [];
      const turn = newestTurn(items);
      const ap = turn.find((i) => i.k === "approval") as { id: string; title: string } | undefined;
      const q = turn.find((i) => i.k === "question" && !i.done) as { id: string; question: string; options: { label: string }[]; multi?: boolean } | undefined;
      return {
        id: m.id,
        title: m.title,
        project: m.project,
        state: s.state(m),
        meta: s.metaLine(m),
        status: t?.status ? { kind: t.status.kind, target: t.status.target, ms: Math.max(0, now - t.status.since) } : null,
        tokens: t?.tokens ?? 0,
        running: !!t?.running,
        last: lastReply(items).slice(0, 1200),
        approval: ap ? { id: ap.id, title: ap.title } : null,
        question: q ? { id: q.id, question: q.question, options: q.options.map((o) => o.label), ...(q.multi ? { multi: true } : {}) } : null,
      };
    });
  return { sessions, current: s.currentId(), lang: lang() };
}

/** Main window: keeps the mini window up to date and carries out what it asks. */
export async function startMiniSync(s: Sessions): Promise<() => void> {
  const { emit, listen } = await import("@tauri-apps/api/event");
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = "";
  const push = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const snap = snapshot(s);
      const key = JSON.stringify({ ...snap, sessions: snap.sessions.map((x) => ({ ...x, status: x.status && { ...x.status, ms: 0 } })) });
      if (key === last) return;
      last = key;
      void emit(MINI_STATE, snap);
    }, 200);
  };
  const dispose = createRoot((d) => {
    createEffect(on(() => snapshot(s), push));
    return d;
  });
  const un = await listen<MiniCmd>(MINI_CMD, (e) => {
    const c = e.payload;
    if (c.type === "hello") {
      last = "";
      void emit(MINI_STATE, snapshot(s));
      return;
    }
    const chat = s.chat(c.sid) ?? s.chatFor(c.sid);
    if (c.type === "send") void chat.send(c.text);
    if (c.type === "approve") chat.approve(c.id, c.decision);
    if (c.type === "answer") chat.answer(c.id, c.answer);
    if (c.type === "stop") void chat.interrupt();
  });
  return () => {
    dispose();
    un();
    clearTimeout(timer);
  };
}
