// Approval policy, shared by both agent paths.
//
//   ask        every edit and every command asks
//   auto edits edits apply, commands ask
//   full auto  nothing asks
//
// "always for this session" remembers a command (exact text) or all edits,
// until the chat is cleared.

import type { Approvals, Decision } from "./protocol.ts";

export type ToolClass = "read" | "edit" | "command" | "question" | "other";

export class Policy {
  mode: Approvals;
  private editsAllowed = false;
  private commands = new Set<string>();

  constructor(mode: Approvals) {
    this.mode = mode;
  }

  /** True when this call needs the user's approval first. */
  needsApproval(cls: ToolClass, command?: string): boolean {
    if (cls === "read" || cls === "question" || this.mode === "full auto") return false;
    if (cls === "edit") return this.mode === "ask" && !this.editsAllowed;
    if (cls === "command") return !this.commands.has(norm(command ?? ""));
    // Anything we do not know (an SDK tool outside our set) asks unless full auto.
    return true;
  }

  /** Records an "always" answer. */
  remember(decision: Decision, cls: ToolClass, command?: string) {
    if (decision !== "always") return;
    if (cls === "edit") this.editsAllowed = true;
    if (cls === "command" && command) this.commands.add(norm(command));
  }

  reset() {
    this.editsAllowed = false;
    this.commands.clear();
  }
}

const norm = (c: string) => c.trim().replace(/\s+/g, " ");
