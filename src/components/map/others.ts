// Watches what other sessions changed while the Map tab is open.

import { createEffect, createMemo, createSignal, on, onCleanup, untrack, type Accessor } from "solid-js";
import { createOthers, othersKey, type Changed } from "../../lib/mapothers";
import { inTauri } from "../../lib/platform";
import { reviewApi } from "../../lib/reviewapi";
import type { AppState } from "../../state";

/** Reads changes together. */
const WAIT_MS = 1200;

export function followSessions(app: AppState): Accessor<Changed> {
  const s = app.sessions;
  const [work, setWork] = createSignal<Changed>({ mine: null, others: [] });
  const items = (id: string) => s.chat(id)?.thread().items;
  const running = (id: string) => !!s.chat(id)?.thread().running;
  const read = createOthers({ list: s.list, currentId: s.currentId, running, items, changes: reviewApi.changes });
  /** Running sessions and their progress. Streaming text does not count. */
  const busy = createMemo(() => s.list().flatMap((m) => (running(m.id) ? [`${m.id} ${items(m.id)!.length}`] : [])).join());
  const moves = createMemo(() => `${busy()} ${othersKey(s.list(), s.currentId(), (id) => untrack(() => running(id)))}`);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let asked = 0;
  async function load() {
    const me = ++asked;
    const w = await read();
    if (me === asked) setWork(w);
  }
  createEffect(
    on(moves, (_, was) => {
      if (!inTauri()) return;
      timer ??= setTimeout(
        () => {
          timer = undefined;
          void load();
        },
        was === undefined ? 0 : WAIT_MS,
      );
    }),
  );
  onCleanup(() => {
    asked++;
    clearTimeout(timer);
  });
  return work;
}
