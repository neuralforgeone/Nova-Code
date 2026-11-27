// Approval policy, shared by both agent paths.
//
//   ask        every edit and every command asks
//   auto edits edits apply, commands ask
//   full auto  nothing asks
//
// "always for this session" remembers a command (exact text) or all edits
// until the chat is cleared. "always in this project" does the same and is
// stored by the UI per project, so new sessions in the project start with it.

import type { Approvals, Decision, ProjectAllow } from "./protocol.ts";

export type ToolClass = "read" | "edit" | "command" | "question" | "other";

export class Policy {
  mode: Approvals;
  private editsAllowed = false;
  private commands = new Set<string>();
  private projectEdits = false;
  private projectCommands = new Set<string>();

  constructor(mode: Approvals, allow?: ProjectAllow) {
    this.mode = mode;
    if (allow) {
      this.projectEdits = !!allow.edits;
      for (const c of allow.commands ?? []) this.projectCommands.add(norm(c));
    }
  }

  /** True when this call needs the user's approval first. */
  needsApproval(cls: ToolClass, command?: string): boolean {
    if (cls === "read" || cls === "question" || this.mode === "full auto") return false;
    if (cls === "edit") return this.mode === "ask" && !this.editsAllowed && !this.projectEdits;
    if (cls === "command") {
      const c = norm(command ?? "");
      return !this.commands.has(c) && !this.projectCommands.has(c);
    }
    // Anything we do not know (an SDK tool outside our set) asks unless full auto.
    return true;
  }

  /** Records an "always" answer. True when the project list changed (the UI saves it). */
  remember(decision: Decision, cls: ToolClass, command?: string): boolean {
    if (decision !== "always" && decision !== "project") return false;
    if (cls === "edit") this.editsAllowed = true;
    if (cls === "command" && command) this.commands.add(norm(command));
    if (decision !== "project") return false;
    if (cls === "edit") this.projectEdits = true;
    if (cls === "command" && command) this.projectCommands.add(norm(command));
    return cls === "edit" || (cls === "command" && !!command);
  }

  /** Clears the session's answers; project ones stay. */
  reset() {
    this.editsAllowed = false;
    this.commands.clear();
  }
}

export const norm = (c: string) => c.trim().replace(/\s+/g, " ");
