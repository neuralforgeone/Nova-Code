// The line in an empty session: where the agent works and what it may do without asking.

import type { Approvals } from "../../sidecar/protocol.ts";
import { t } from "./i18n";
import { roleLabel, type RoleCfg } from "./powercfg";

export interface StartLineInput {
  worktree: boolean;
  approvals: Approvals;
  /** The session's model is a Claude model. */
  claude: boolean;
  outsideFolder: boolean;
  role: RoleCfg;
}

const WHAT: Record<Approvals, string> = {
  ask: "asks before every edit and command",
  "auto edits": "edits files without asking, asks before commands",
  "full auto": "edits and runs commands without asking",
};
const OUTSIDE = "edits and runs commands without asking and may touch files outside the project";

export function startLine(s: StartLineInput): string {
  const parts = [s.worktree ? t("Works in its own worktree") : t("Works in the project folder")];
  if (!s.role.tools.edit) parts.push(t("only reads"));
  else if (s.approvals === "full auto" && s.outsideFolder && s.claude) parts.push(t(OUTSIDE));
  else parts.push(t(WHAT[s.approvals]));
  if (s.role.id !== "build") parts.push(t("role: {name}", { name: roleLabel(s.role) }));
  return parts.join(" · ");
}
