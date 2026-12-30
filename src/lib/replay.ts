// Recorded events for states the scripted model cannot show. Dev builds only.

import type { AgentEvent } from "../../sidecar/protocol.ts";

export const STATUS_REPLAY: AgentEvent[] = [
  { t: "status", kind: "map" },
  { t: "step", id: "r-map", kind: "map", target: "2 files" },
  { t: "step_end", id: "r-map", ok: true, meta: "about 40 tokens", detail: { kind: "text", text: "src/login.rs (120 lines): Signing in, with a limit on tries\n  used by: src/routes.rs\nsrc/routes.rs (88 lines): The route table\n  uses: src/login.rs" } },
  { t: "status", kind: "setup", target: "worktree nova/add-rate-limiting" },
  { t: "step", id: "r-setup", kind: "setup", target: "cargo fetch" },
  { t: "step_end", id: "r-setup", ok: true, meta: "done", detail: { kind: "text", text: "Replay: a recorded environment setup step." } },
  { t: "status", kind: "skill", target: "rust-testing" },
  { t: "step", id: "r-skill", kind: "skill", target: "rust-testing" },
  { t: "step_end", id: "r-skill", ok: true, meta: "project skill", detail: { kind: "text", text: "Replay: a recorded skill load." } },
  { t: "status", kind: "agent", target: "Explore · find every login call" },
  { t: "step", id: "r-agent", kind: "agent", target: "Explore · find every login call" },
  { t: "sub", parent: "r-agent", line: { id: "r-sub-1", k: "text", text: "Looking for every call to `login`." } },
  { t: "sub", parent: "r-agent", line: { id: "r-sub-2", k: "step", kind: "grep", target: "login\\(", state: "run", meta: "" } },
  { t: "sub", parent: "r-agent", line: { id: "r-sub-2", k: "step", kind: "grep", target: "login\\(", state: "ok", meta: "3 matches" } },
  { t: "sub", parent: "r-agent", line: { id: "r-sub-3", k: "text", text: "Found 3 callers: the route table, the session refresh path and a test helper." } },
  { t: "status", kind: "agentread", target: "Explore" },
  { t: "step_end", id: "r-agent", ok: true, meta: "3 callers", detail: { kind: "text", text: "Replay: found 3 callers in the route table, the session refresh path and a test helper." } },
  { t: "status", kind: "browse", target: "localhost:3000/login" },
  { t: "step", id: "r-browse", kind: "browse", target: "localhost:3000/login" },
  { t: "step_end", id: "r-browse", ok: true, meta: "done", detail: { kind: "text", text: "Replay: a recorded browser step." } },
  { t: "status", kind: "pick", target: "" },
  { t: "status", kind: "reply" },
  { t: "text", id: "r-text", delta: "Replay finished: every status state was shown once." },
  { t: "text_end", id: "r-text", narration: false },
  { t: "done", reason: "end" },
];
