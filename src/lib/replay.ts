// A recorded event sequence for the status states the scripted model cannot
// reach through the native loop (subagent, reading its output, browser,
// setting up, skill). Developer builds replay it from the palette; it never
// touches the sidecar or any file.

import type { AgentEvent } from "../../sidecar/protocol.ts";

export const STATUS_REPLAY: AgentEvent[] = [
  { t: "status", kind: "setup", target: "worktree nova/add-rate-limiting" },
  { t: "step", id: "r-setup", kind: "setup", target: "cargo fetch" },
  { t: "step_end", id: "r-setup", ok: true, meta: "done", detail: { kind: "text", text: "Replay: environment steps arrive with environments in M3." } },
  { t: "status", kind: "skill", target: "rust-testing" },
  { t: "step", id: "r-skill", kind: "skill", target: "rust-testing" },
  { t: "step_end", id: "r-skill", ok: true, meta: "project skill", detail: { kind: "text", text: "Replay: skills arrive with the skills catalog in M6." } },
  { t: "status", kind: "agent", target: "Explore · find every login call" },
  { t: "step", id: "r-agent", kind: "agent", target: "Explore · find every login call" },
  { t: "status", kind: "agentread", target: "Explore" },
  { t: "step_end", id: "r-agent", ok: true, meta: "3 callers", detail: { kind: "text", text: "Replay: found 3 callers in the route table, the session refresh path and a test helper." } },
  { t: "status", kind: "browse", target: "localhost:3000/login" },
  { t: "step", id: "r-browse", kind: "browse", target: "localhost:3000/login" },
  { t: "step_end", id: "r-browse", ok: true, meta: "done", detail: { kind: "text", text: "Replay: the browser arrives in M5." } },
  { t: "status", kind: "pick", target: "" },
  { t: "status", kind: "reply" },
  { t: "text", id: "r-text", delta: "Replay finished: every status state was shown once." },
  { t: "text_end", id: "r-text", narration: false },
  { t: "done", reason: "end" },
];
