// Asks the sidecar for the map and takes the answers.

import type { AgentCommand, AgentEvent, Envelope, MapAsk, MapData, MapPick } from "../../sidecar/protocol.ts";
import { t } from "./i18n";

export interface MapApi {
  load(project: string, root: string): Promise<MapData>;
  /** What the map would send with a message. */
  pick(sid: string, ask: MapAsk): Promise<MapPick>;
  /** Takes an answer. True when it was for the map. */
  onEvent(e: Envelope<AgentEvent>): boolean;
}

type MapAnswer = Extract<AgentEvent, { t: "map" }>;
type PickAnswer = Extract<AgentEvent, { t: "map_pick" }>;

export function createMapApi(send: (cmd: Envelope<AgentCommand>) => Promise<void>, waitMs = 30_000): MapApi {
  const asks = new Map<string, (e: MapAnswer | PickAnswer) => void>();
  let seq = 0;
  /** Sends one question and waits for the answer. Fails on a timeout. */
  const ask = async <T extends MapAnswer | PickAnswer>(make: (id: string) => Envelope<AgentCommand>): Promise<T> => {
    const id = `map${++seq}`;
    const answer = new Promise<MapAnswer | PickAnswer>((r) => {
      asks.set(id, r);
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((r) => {
      timer = setTimeout(() => r(null), waitMs);
    });
    try {
      await send(make(id));
      const e = await Promise.race([answer, timeout]);
      if (!e) throw new Error(t("The project map did not answer within {n} s.", { n: waitMs / 1000 }));
      return e as T;
    } catch (e) {
      throw e instanceof Error ? e : new Error(String(e));
    } finally {
      clearTimeout(timer);
      asks.delete(id);
    }
  };
  return {
    async load(project, root) {
      const e = await ask<MapAnswer>((id) => ({ sid: "map", c: "map", id, project, root }));
      if (!e.data) throw new Error(e.error);
      return e.data;
    },
    async pick(sid, a) {
      const e = await ask<PickAnswer>((id) => ({ sid, c: "map_pick", id, ...a }));
      return { files: e.files, more: e.more, notes: e.notes, tokens: e.tokens };
    },
    onEvent(e) {
      if (e.t === "map_pick") {
        asks.get(e.id)?.(e);
        return true;
      }
      if (e.sid !== "map") return false;
      if (e.t === "map") asks.get(e.id)?.(e);
      return true;
    },
  };
}
