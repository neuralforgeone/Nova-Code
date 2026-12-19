import { describe, expect, it } from "vitest";
import type { AgentEvent } from "./protocol.ts";
import { SdkEngine } from "./sdk.ts";

type Ask = (tool: string, input: Record<string, unknown>, o: { signal: AbortSignal; toolUseID: string }) => Promise<{ behavior: string; updatedInput?: { answers?: Record<string, string> } }>;

function ask(multiSelect: boolean) {
  const events: AgentEvent[] = [];
  const eng = new SdkEngine({ provider: { id: "a", kind: "anthropic" }, model: "m", window: 1000, effort: "high", approvals: "ask", root: ".", compactAt: 0.85 } as never, (e) => events.push(e));
  const options = [{ label: "Tests" }, { label: "Lint" }, { label: "Types" }];
  const done = (eng as unknown as { canUseTool: Ask }).canUseTool("AskUserQuestion", { questions: [{ question: "Which checks?", header: "Checks", options, multiSelect }] }, { signal: new AbortController().signal, toolUseID: "t1" });
  const q = events.find((e) => e.t === "question") as Extract<AgentEvent, { t: "question" }>;
  return { eng, q, done };
}

describe("questions on the SDK engine", () => {
  it("marks a multi-select question, and hands the picked options back to the model", async () => {
    const { eng, q, done } = ask(true);
    expect(q.multi).toBe(true);
    eng.answer(q.id, "Tests, Types");
    expect(await done).toMatchObject({ behavior: "allow", updatedInput: { answers: { "Which checks?": "Tests, Types" } } });
  });

  it("keeps a label with a comma as one pick", async () => {
    const { eng, q, done } = ask(true);
    eng.answer(q.id, { picks: ["Tests, unit", "Types"], text: "" });
    expect(await done).toMatchObject({ updatedInput: { answers: { "Which checks?": `"Tests, unit", Types` } } });
  });

  it("sends the ticked options with the user's own answer", async () => {
    const { eng, q, done } = ask(true);
    eng.answer(q.id, { picks: ["Lint"], text: "and the e2e suite" });
    expect(await done).toMatchObject({ updatedInput: { answers: { "Which checks?": "Lint, and the e2e suite" } } });
  });

  it("leaves a single-choice question unmarked", async () => {
    const { eng, q, done } = ask(false);
    expect(q.multi).toBeUndefined();
    eng.answer(q.id, "Lint");
    expect(await done).toMatchObject({ updatedInput: { answers: { "Which checks?": "Lint" } } });
  });
});
