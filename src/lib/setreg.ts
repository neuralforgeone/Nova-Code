// One list of settings sections: it draws the settings nav, answers settings
// search and gives the command palette a "Settings: …" entry per section.
// The mockup has 19 sections; `later` marks the ones a later milestone adds
// (docs/POWER.md lists them).

export interface SettingsSection {
  id: string;
  title: string;
  group: "GENERAL" | "AI" | "WORKSPACE" | "AUTOMATION";
  /** Words settings search also matches (what is on the page). */
  keywords: string;
}

export const SECTIONS: readonly SettingsSection[] = [
  { id: "appearance", title: "Appearance", group: "GENERAL", keywords: "look theme accent colors motion panel sizes soft hard paper" },
  { id: "keys", title: "Keyboard shortcuts", group: "GENERAL", keywords: "keybindings hotkeys keys" },
  { id: "providers", title: "Providers", group: "AI", keywords: "models api key anthropic openai ollama lm studio muse endpoint" },
  { id: "agent", title: "Agent", group: "AI", keywords: "approvals effort auto compact context" },
  { id: "agents", title: "Agents", group: "AI", keywords: "roles build plan review explore custom role system prompt allowed tools subagents per project" },
  { id: "skills", title: "Skills", group: "AI", keywords: "skill.md skills catalog import folder enable disable plugins" },
  { id: "mcp", title: "MCP", group: "AI", keywords: "mcp servers stdio http tools model context protocol trust plugins" },
  { id: "hooks", title: "Hooks", group: "AI", keywords: "hooks before tool after tool session start prompt submit stop block command trust" },
  { id: "memory", title: "Memory", group: "AI", keywords: "memories remember project global" },
  { id: "envs", title: "Environments", group: "WORKSPACE", keywords: "worktree local container ssh setup script variables secrets dev server" },
  { id: "browser", title: "Browser", group: "WORKSPACE", keywords: "built-in browser sites permissions cookies localhost" },
  { id: "git", title: "Git & GitHub", group: "WORKSPACE", keywords: "branch prefix github token pull request merge fetch base" },
  { id: "terminal", title: "Terminal", group: "WORKSPACE", keywords: "shell font scrollback" },
  { id: "scheduled", title: "Scheduled tasks", group: "AUTOMATION", keywords: "schedule cron daily weekdays weekly once run now missed" },
];

/** The mockup's 19 sections and where each stands after M6. */
export const MOCKUP_SECTIONS: readonly { id: string; title: string; now: string | null }[] = [
  { id: "general", title: "General", now: null },
  { id: "envs", title: "Environments", now: "envs" },
  { id: "appearance", title: "Appearance", now: "appearance" },
  { id: "models", title: "Models and providers", now: "providers" },
  { id: "agent", title: "Agent", now: "agent" },
  { id: "agents", title: "Agents", now: "agents" },
  { id: "skills", title: "Skills", now: "skills" },
  { id: "git", title: "Git and worktrees", now: "git" },
  { id: "editor", title: "Editor", now: null },
  { id: "keys", title: "Keyboard shortcuts", now: "keys" },
  { id: "plugins", title: "Plugins and MCP", now: "mcp" },
  { id: "scheduled", title: "Scheduled tasks", now: "scheduled" },
  { id: "browser", title: "Browser", now: "browser" },
  { id: "notify", title: "Notifications", now: null },
  { id: "remote", title: "Remote", now: null },
  { id: "network", title: "Network", now: null },
  { id: "usage", title: "Usage", now: null },
  { id: "privacy", title: "Privacy", now: null },
  { id: "about", title: "About", now: null },
];

/** Sections matching a settings search: every word in the title or keywords. */
export function searchSections(q: string): SettingsSection[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [...SECTIONS];
  return SECTIONS.filter((s) => {
    const hay = `${s.title} ${s.keywords}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}
