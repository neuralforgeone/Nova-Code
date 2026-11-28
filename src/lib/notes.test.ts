import { afterEach, describe, expect, it } from "vitest";
import { TR_APP } from "../i18n/tr-app";
import { TR_CHAT } from "../i18n/tr-chat";
import { TR_MORE } from "../i18n/tr-more";
import { TR_STORED } from "../i18n/tr-stored";
import { TR_SETTINGS } from "../i18n/tr-settings";
import { TR_WORK } from "../i18n/tr-work";
import { setLang } from "./i18n";
import { GOAL_LIMIT_NOTE, GOAL_MET_MANY, GOAL_MET_ONE, GOAL_TURN, HELP_TAIL, NO_LEFT, en, goalLabel, threadNote } from "./notes";

afterEach(() => setLang("en"));

const KEPT = "**Kept r2 · Opus 5.5** on `nova/fix-r2`. 1 other run was discarded with its branch.";
const KEPT2 = "**Kept r1 · Opus 5.5** on `nova/fix-r1`. 2 other runs were discarded with their branches.\n\nSome cleanup failed:\n- r3: fatal: 'C:/wt/r3' contains modified or untracked files, use --force to delete it";

describe("thread notes", () => {
  it("are stored in English and show as stored in English", () => {
    expect(threadNote(KEPT)).toBe(KEPT);
    expect(threadNote(en(GOAL_MET_ONE, { n: 1, goal: "tests pass" }))).toBe("**Goal met** after 1 turn: tests pass");
    expect(goalLabel(en(GOAL_TURN, { turn: 2, limit: 10 }))).toBe("goal · turn 2 of 10 · continuing");
  });

  it("show in Turkish: kept run, cleanup errors, goal lines, skipped repo files, help", () => {
    setLang("tr");
    expect(threadNote(KEPT)).toBe("`nova/fix-r2` üzerinde **r2 · Opus 5.5 tutuldu**. Diğer 1 çalışma branch'iyle birlikte atıldı.");
    expect(threadNote(KEPT2)).toBe(
      "`nova/fix-r1` üzerinde **r1 · Opus 5.5 tutuldu**. Diğer 2 çalışma branch'leriyle birlikte atıldı.\n\nTemizliğin bir kısmı başarısız oldu:\n- r3: Worktree'de commit'lenmemiş değişiklikler var, bu yüzden kaldırılmadı: C:/wt/r3",
    );
    expect(threadNote(en(GOAL_MET_MANY, { n: 3, goal: "tests pass" }))).toBe("**Hedefe ulaşıldı**, 3 turda: tests pass");
    expect(threadNote(en(GOAL_LIMIT_NOTE, { limit: 10, left: NO_LEFT }))).toContain("Agent neyin kaldığını söylemedi.");
    expect(threadNote(en(GOAL_LIMIT_NOTE, { limit: 10, left: NO_LEFT }))).not.toContain("turn limit");
    expect(goalLabel(en(GOAL_TURN, { turn: 2, limit: 10 }))).toBe("hedef · tur 2/10 · devam ediyor");
    expect(threadNote("Skipped this project's .nova/mcp.json: it is not trusted yet. Trust it in Settings › MCP.")).toMatch(/^Bu projenin \.nova\/mcp\.json/);
    expect(threadNote("Stopped. Finished steps are kept; nothing after the last finished step was changed.")).toMatch(/^Durduruldu\./);
    const help = threadNote(`**Commands**\n- \`/compact\` summarize older turns to free context\n- \`/fork\` copy this session and continue separately (not in 1.0)\n\n${HELP_TAIL}`);
    expect(help).toMatch(/^\*\*Komutlar\*\*\n- `\/compact` /);
    expect(help).toContain("(1.0'da yok)");
    expect(help).not.toContain("Type **@**");
  });

  it("leave model text and notes saved in Turkish unchanged", () => {
    setLang("tr");
    expect(threadNote("**Hedefe ulaşıldı**, 3 turda: x")).toBe("**Hedefe ulaşıldı**, 3 turda: x");
    expect(threadNote("anything else")).toBe("anything else");
  });
});

describe("tr-stored", () => {
  it("adds keys without overriding any other dictionary's", () => {
    const others = { ...TR_APP, ...TR_CHAT, ...TR_SETTINGS, ...TR_WORK, ...TR_MORE };
    const clash = Object.keys(TR_STORED).filter((k) => k in others);
    expect(clash).toEqual([]);
  });
});
