// Session titles from a model: one short line, cleaned of the wrapping models add.
import { describe, expect, it } from "vitest";
import { cleanTitle, draftPrompt, finishDraft, scriptedDraft } from "./draftfmt.ts";

describe("session titles", () => {
  it("keeps one short line without quotes, labels, fences or a final period", () => {
    expect(cleanTitle('"Rate limit the login route."')).toBe("Rate limit the login route");
    expect(cleanTitle("Title: Fix the flaky upload test\nBecause…")).toBe("Fix the flaky upload test");
    expect(cleanTitle("```\nAdd dark mode\n```")).toBe("Add dark mode");
    expect(cleanTitle("## Speed up the build")).toBe("Speed up the build");
    expect(cleanTitle("- **Speed up** the `build`")).toBe("Speed up the build");
    expect(cleanTitle("Rename a_b_c to x*y")).toBe("Rename a_b_c to x*y");
    expect(cleanTitle("x".repeat(80))).toHaveLength(60);
    expect(finishDraft("title", "**Speed up the build**", { diff: "" })).toBe("Speed up the build");
  });

  it("asks for a few words from the conversation; the scripted model leaves the first-message title", () => {
    expect(draftPrompt("title", { diff: "", thread: "user: make the tests faster" }).user).toContain("user: make the tests faster");
    expect(scriptedDraft("title", { diff: "", thread: "user: make the tests faster\nassistant: done" })).toBe("");
  });
});
