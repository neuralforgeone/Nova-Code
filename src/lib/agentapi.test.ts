import { describe, expect, it } from "vitest";
import { branchSlug } from "./agentapi";

describe("branchSlug", () => {
  it("drops filler words and keeps up to five", () => {
    expect(branchSlug("In the habit tracker, the color swatches next to the list")).toBe("habit-tracker-color-swatches-next");
    expect(branchSlug("Add rate limiting to login, please!")).toBe("rate-limiting-login");
  });

  it("keeps a verb that is the only word", () => {
    expect(branchSlug("Add")).toBe("add");
    expect(branchSlug("the a an")).toBe("the-a-an");
  });

  it("falls back to session for no words", () => {
    expect(branchSlug("   ???  ")).toBe("session");
  });

  it("stays within 40 characters", () => {
    expect(branchSlug("word ".repeat(30)).length).toBeLessThanOrEqual(40);
  });
});
