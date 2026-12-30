// Asks the sidecar for the map and takes the answers.

import type { AgentCommand, AgentEvent, Envelope, MapData } from "../../sidecar/protocol.ts";
import { t } from "./i18n";

export interface MapApi {
  load(project: string, root: string): Promise<MapData>;
  /** Takes an answer. True when it was for the map. */
  onEvent(e: Envelope<AgentEvent>): boolean;
}

type MapAnswer = Extract<AgentEvent, { t: "map" }>;

export function createMapApi(send: (cmd: Envelope<AgentCommand>) => Promise<void>, waitMs = 30_000): MapApi {
  const asks = new Map<string, (e: MapAnswer) => void>();
  let seq = 0;
  return {
    async load(project, root) {
      const id = `map${++seq}`;
      const answer = new Promise<MapAnswer>((r) => {
        asks.set(id, r);
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<null>((r) => {
        timer = setTimeout(() => r(null), waitMs);
      });
      try {
        await send({ sid: "map", c: "map", id, project, root });
        const e = await Promise.race([answer, timeout]);
        if (!e) throw new Error(t("The project map did not answer within {n} s.", { n: waitMs / 1000 }));
        if (!e.data) throw new Error(e.error);
        return e.data;
      } catch (e) {
        throw e instanceof Error ? e : new Error(String(e));
      } finally {
        clearTimeout(timer);
        asks.delete(id);
      }
    },
    onEvent(e) {
      if (e.sid !== "map") return false;
      if (e.t === "map") asks.get(e.id)?.(e);
      return true;
    },
  };
}
