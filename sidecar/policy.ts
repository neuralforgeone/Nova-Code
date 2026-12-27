// Approval policy, shared by both agent paths. Both engines call `limit` (role
// limits) for every tool call first, then `blocked` (never-allowed commands),
// then approvals. Dropping tools from the model's list is only a second line.

import { allowedBy, deniedBy, opensDesktopApp, wholeDiskScan, type CommandLists } from "./cmdlist.ts";
import type { Approvals, Decision, McpToolCfg, ProjectAllow, RoleSpec } from "./protocol.ts";

export type ToolClass = "read" | "edit" | "command" | "question" | "browser" | "mcp" | "subagent" | "skill" | "comment" | "other";

/** Why this role refuses a class of call, or null. */
function roleLimit(r: RoleSpec, cls: ToolClass): string | null {
  const who = `The ${r.name} role`;
  if (cls === "edit" && !r.tools.edit) return `${who} cannot edit files. Describe the change instead; the user can switch to Build to make it.`;
  if (cls === "command" && !r.tools.shell) return `${who} cannot run commands.`;
  if (cls === "read" && !r.tools.read) return `${who} cannot read files.`;
  if (cls === "browser" && !r.tools.browser) return `${who} cannot use the browser.`;
  if (cls === "subagent" && !r.subagents) return `${who} cannot start subagents.`;
  if (cls === "comment" && !r.comments) return `${who} cannot comment on the diff.`;
  return null;
}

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
  private lists: CommandLists;

  constructor(mode: Approvals, allow?: ProjectAllow, role?: RoleSpec, commands?: CommandLists) {
    this.mode = mode;
    this.role = role;
    this.lists = { allow: commands?.allow ?? [], deny: commands?.deny ?? [] };
    if (allow) {
      this.projectEdits = !!allow.edits;
      for (const c of allow.commands ?? []) this.projectCommands.add(norm(c));
    }
  }

  /** Registers an MCP tool the engine offers (its switches and approval). */
  addMcpTool(full: string, server: string, cfg: McpToolCfg) {
    this.mcpTools.set(full, { server, cfg });
  }

  /** The role the user switched to while the engine runs; its limits come on top of the running one's. */
  private next: RoleSpec | undefined;
  switchRole(r: RoleSpec) {
    this.next = r;
  }
  private roles = () => [this.role, this.next].filter((r): r is RoleSpec => !!r);

  /** May the role use MCP server `server` at all? */
  roleAllowsServer(server: string): boolean {
    return this.roles().every((r) => r.tools.mcp === "all" || r.tools.mcp.includes(server));
  }

  /** The role that refuses this class of call, if one does. */
  refusing(cls: ToolClass): RoleSpec | undefined {
    return this.roles().find((r) => roleLimit(r, cls));
  }

  /**
   * Why the role (or a switched-off MCP tool) refuses this call, or null.
   * Checked before approvals; nothing the user picked in a card overrides it.
   */
  limit(cls: ToolClass, tool?: string): string | null {
    if (cls === "mcp") {
      const t = tool ? this.mcpTools.get(tool) : undefined;
      if (!t) return "This MCP tool is not enabled in Settings › MCP.";
      if (!t.cfg.on) return "This MCP tool is switched off in Settings › MCP.";
      const no = this.roles().find((r) => r.tools.mcp !== "all" && !r.tools.mcp.includes(t.server));
      return no ? `The ${no.name} role cannot use the ${t.server} MCP server.` : null;
    }
    for (const r of this.roles()) {
      const why = roleLimit(r, cls);
      if (why) return why;
    }
    return null;
  }

  /**
   * Why Settings › Agent "Never allowed commands" refuses this command, or
   * null. Checked after `limit`, before hooks and approvals; no approval
   * mode or "always" answer gets past it.
   */
  blocked(command: string): string | null {
    const scan = wholeDiskScan(command);
    if (scan) return `Searching the whole disk (\`${scan}\`) is very slow and can freeze the user's PC, so NovaCode stopped it. Search the project folder or a specific folder instead, or ask the user where the files are.`;
    const opens = opensDesktopApp(command);
    if (opens) return `Opening \`${opens}\` would start an app on the user's desktop, so NovaCode stopped it. Run commands headless and read their output instead; ask the user if they want something opened.`;
    const hit = deniedBy(command, this.lists.deny);
    return hit ? `\`${hit}\` is never allowed (Settings › Agent › Never allowed commands), so NovaCode denied it. Do not run it or a variant of it; do the task another way or ask the user.` : null;
  }

  /**
   * True when this call needs the user's approval first (after `limit` let it
   * through). "ask": every edit and command asks; "auto edits": edits apply,
   * commands ask; "full auto": nothing asks. An always-allowed command never asks.
   */
  needsApproval(cls: ToolClass, command?: string): boolean {
    if (cls === "read" || cls === "question" || cls === "skill" || cls === "comment" || cls === "subagent" || this.mode === "full auto") return false;
    if (cls === "edit") return this.mode === "ask" && !this.editsAllowed && !this.projectEdits;
    if (cls === "command") {
      const c = norm(command ?? "");
      return !this.commands.has(c) && !this.projectCommands.has(c) && !allowedBy(command ?? "", this.lists.allow);
    }
    if (cls === "mcp") {
      const t = command ? this.mcpTools.get(command) : undefined;
      return t?.cfg.approval !== "auto" && !this.mcpAllowed.has(command ?? "");
    }
    // Browser calls are gated by site permissions and take over in the UI.
    if (cls === "browser") return false;
    // Anything else (an SDK tool outside NovaCode's set) asks unless full auto.
    return true;
  }

  /**
   * Records an "always" answer: a command (exact text) or all edits, until the
   * chat is cleared. "Always in this project" answers are also stored by the UI
   * per project, so new sessions start with them. True when that list changed.
   */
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
