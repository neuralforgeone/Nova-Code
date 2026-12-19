import { describe, expect, it } from "vitest";
import { DEFAULT_AGENT, type AgentSettings } from "./agentcfg";
import { carryProject } from "./projectmove";

const MODEL = { provider: "anthropic", id: "claude-opus-5-5" };
const ALLOW = { edits: true, commands: ["npm test"] };

function agent(o: Partial<AgentSettings> = {}): AgentSettings {
  return { ...DEFAULT_AGENT, projectModels: {}, projectAllow: {}, ...o };
}

describe("carryProject", () => {
  it("moves a missing project's model and allow choices to the new path", () => {
    const a = agent({ projectModels: { "C:/old": MODEL }, projectAllow: { "C:/old": ALLOW } });
    const r = carryProject(a, { "C:/old": "fp" }, "C:/new", "fp", new Set(["C:/old"]));
    expect(r.agent.projectModels).toEqual({ "C:/new": MODEL });
    expect(r.agent.projectAllow).toEqual({ "C:/new": ALLOW });
    expect(r.prints).toEqual({ "C:/new": "fp" });
  });

  it("keeps what the new path already has", () => {
    const own = { provider: "openai", id: "gpt" };
    const a = agent({ projectModels: { "C:/old": MODEL, "C:/new": own } });
    const r = carryProject(a, { "C:/old": "fp" }, "C:/new", "fp", new Set(["C:/old"]));
    expect(r.agent.projectModels).toEqual({ "C:/old": MODEL, "C:/new": own });
  });

  it("does nothing while the old folder still exists", () => {
    const a = agent({ projectAllow: { "C:/old": ALLOW } });
    const r = carryProject(a, { "C:/old": "fp" }, "C:/new", "fp", new Set());
    expect(r.agent.projectAllow).toEqual({ "C:/old": ALLOW });
    expect(r.prints).toEqual({ "C:/old": "fp", "C:/new": "fp" });
  });

  it("does nothing for another repo or without a fingerprint", () => {
    const a = agent({ projectAllow: { "C:/old": ALLOW } });
    expect(carryProject(a, { "C:/old": "fp" }, "C:/new", "other", new Set(["C:/old"])).agent.projectAllow).toEqual({ "C:/old": ALLOW });
    expect(carryProject(a, { "C:/old": "fp" }, "C:/new", null, new Set(["C:/old"])).agent.projectAllow).toEqual({ "C:/old": ALLOW });
  });
});
