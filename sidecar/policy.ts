// Approval policy, shared by both agent paths.
//
//   ask        every edit and every command asks
//   auto edits edits apply, commands ask
//   full auto  nothing asks
//
// "always for this session" remembers a command (exact text) or all edits
// until the chat is cleared. "always in this project" does the same and is
// stored by the UI per project, so new sessions in the project start with it.
//
// Role limits come first (Settings › Agents). Plan cannot edit, Review is
// read-only: `limit` refuses those calls whatever the approval mode, and no
// "always" answer gets past it. Both engines call `limit` for every tool
// call before anything else; dropping the tools from the model's list is
// only a second line.

import type { Approvals, Decision, McpToolCfg, ProjectAllow, RoleSpec } from "./protocol.ts";

export type ToolClass = "read" | "edit" | "command" | "question" | "browser" | "mcp" | "subagent" | "skill" | "comment" | "other";

export class Policy {
  mode: Approvals;
  private editsAllowed = false;
  private commands = new Set<string>();
  private projectEdits = false;
  private projectCommands = new Set<string>();
  private mcpAllowed = new Set<string>();
  readonly role: RoleSpec | undefined;
  /** MCP tools by their full name (mcp__server__tool): server id and settings. */
  private mcpTools = new Map<string, { server: string; cfg: McpToolCfg }>();

  constructor(mode: Approvals, allow?: ProjectAllow, role?: RoleSpec) {
    this.mode = mode;
    this.role = role;
    if (allow) {
      this.projectEdits = !!allow.edits;
      for (const c of allow.commands ?? []) this.projectCommands.add(norm(c));
    }
  }

  /** Registers an MCP tool the engine offers (its switches and approval). */
  addMcpTool(full: string, server: string, cfg: McpToolCfg) {
    this.mcpTools.set(full, { server, cfg });
  }

  /** May the role use MCP server `server` at all? */
  roleAllowsServer(server: string): boolean {
    const m = this.role?.tools.mcp ?? "all";
    return m === "all" || m.includes(server);
  }

  /**
   * Why the role (or a switched-off MCP tool) refuses this call, or null.
   * Checked before approvals; nothing the user picked in a card overrides it.
   */
  limit(cls: ToolClass, tool?: string): string | null {
    const r = this.role;
    const who = r ? `The ${r.name} role` : "";
    if (cls === "mcp") {
      const t = tool ? this.mcpTools.get(tool) : undefined;
      if (!t) return "This MCP tool is not enabled in Settings › MCP.";
      if (!t.cfg.on) return "This MCP tool is switched off in Settings › MCP.";
      if (!this.roleAllowsServer(t.server)) return `${who} cannot use the ${t.server} MCP server.`;
      return null;
    }
    if (!r) return null;
    if (cls === "edit" && !r.tools.edit) return `${who} cannot edit files. Describe the change instead; the user can switch to Build to make it.`;
    if (cls === "command" && !r.tools.shell) return `${who} cannot run commands.`;
    if (cls === "read" && !r.tools.read) return `${who} cannot read files.`;
    if (cls === "browser" && !r.tools.browser) return `${who} cannot use the browser.`;
    if (cls === "subagent" && !r.subagents) return `${who} cannot start subagents.`;
    if (cls === "comment" && !r.comments) return `${who} cannot comment on the diff.`;
    return null;
  }

  /** True when this call needs the user's approval first (after `limit` let it through). */
  needsApproval(cls: ToolClass, command?: string): boolean {
    if (cls === "read" || cls === "question" || cls === "skill" || cls === "comment" || cls === "subagent" || this.mode === "full auto") return false;
    if (cls === "edit") return this.mode === "ask" && !this.editsAllowed && !this.projectEdits;
    if (cls === "command") {
      const c = norm(command ?? "");
      return !this.commands.has(c) && !this.projectCommands.has(c);
    }
    if (cls === "mcp") {
      const t = command ? this.mcpTools.get(command) : undefined;
      return t?.cfg.approval !== "auto" && !this.mcpAllowed.has(command ?? "");
    }
    // Browser calls are gated by site permissions and take over in the UI.
    if (cls === "browser") return false;
    // Anything we do not know (an SDK tool outside our set) asks unless full auto.
    return true;
  }

  /** Records an "always" answer. True when the project list changed (the UI saves it). */
  remember(decision: Decision, cls: ToolClass, command?: string): boolean {
    if (decision !== "always" && decision !== "project") return false;
    if (cls === "mcp" && command) {
      this.mcpAllowed.add(command);
      return false;
    }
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
    this.mcpAllowed.clear();
  }
}

export const norm = (c: string) => c.trim().replace(/\s+/g, " ");
