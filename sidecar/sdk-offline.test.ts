// The SDK path offline: retries show in the status line, and the turn ends with
// a clear error after the second connection failure instead of minutes later.

import { describe, expect, it } from "vitest";
import type { AgentEvent } from "./protocol.ts";
import { SdkEngine } from "./sdk.ts";
import { SdkMapper } from "./sdkmap.ts";

const retry = (attempt: number, error_status: number | null) => ({ type: "system", subtype: "api_retry", attempt, max_retries: 10, retry_delay_ms: 2_400, error_status, error: "unknown", uuid: "u", session_id: "s" });

function run(messages: unknown[]) {
  const events: AgentEvent[] = [];
  const eng = new SdkEngine({ provider: { id: "a", kind: "anthropic" }, model: "m", window: 1000, effort: "high", approvals: "ask", root: ".", compactAt: 0.85 } as never, (e) => events.push(e));
  let interrupted = 0;
  const q = Object.assign(
    (async function* () {
      for (const m of messages) yield m;
    })(),
    { interrupt: async () => void interrupted++ },
  );
  const e = eng as unknown as { turn: unknown; pump(q: unknown): Promise<void>; turnFailed: boolean };
  e.turn = { done: () => {}, ctl: new AbortController() };
  return { events, done: e.pump(q), interrupted: () => interrupted, failed: () => e.turnFailed };
}

describe("Anthropic offline", () => {
  it("shows each retry in the status line", () => {
    const m = new SdkMapper({ root: ".", window: 1000 } as never);
    expect(m.map(retry(1, 529) as never)).toEqual([{ t: "status", kind: "think", target: "HTTP 529, trying again in 2 s (1 of 10)" }]);
  });

  it("ends the turn after the second connection failure", async () => {
    const r = run([retry(1, null), retry(2, null), retry(3, null), { type: "result", subtype: "error_during_execution", is_error: true, errors: ["Request was aborted."] }]);
    await r.done;
    expect(r.interrupted()).toBe(1);
    expect(r.failed()).toBe(true);
    const errors = r.events.filter((e) => e.t === "error");
    expect(errors).toEqual([{ t: "error", kind: "offline", message: expect.stringContaining("Could not reach Anthropic") }]);
  });

  it("keeps retrying HTTP errors such as overloaded", async () => {
    const r = run([retry(1, 529), retry(2, 529), retry(3, 529)]);
    await r.done;
    expect(r.interrupted()).toBe(0);
    expect(r.events.filter((e) => e.t === "status")).toHaveLength(3);
  });
});
