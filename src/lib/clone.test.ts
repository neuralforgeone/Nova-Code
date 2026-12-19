import { describe, expect, it } from "vitest";
import { cloneParent, cloneTarget, joinPath } from "./clone";

describe("cloneTarget", () => {
  it("owner/name is a GitHub repository", () => {
    expect(cloneTarget("owner/name")).toEqual({ url: "https://github.com/owner/name.git", name: "name" });
    expect(cloneTarget("  owner/name.git ")).toEqual({ url: "https://github.com/owner/name.git", name: "name" });
    expect(cloneTarget("nova-team/nova_api.rs")).toEqual({ url: "https://github.com/nova-team/nova_api.rs.git", name: "nova_api.rs" });
  });

  it("accepts https URLs with or without .git", () => {
    expect(cloneTarget("https://github.com/owner/name")).toEqual({ url: "https://github.com/owner/name", name: "name" });
    expect(cloneTarget("https://github.com/owner/name.git/")).toEqual({ url: "https://github.com/owner/name.git/", name: "name" });
    expect(cloneTarget("https://gitlab.example.com/group/sub/app.git")).toEqual({ url: "https://gitlab.example.com/group/sub/app.git", name: "app" });
  });

  it("accepts ssh git@host:owner/name", () => {
    expect(cloneTarget("git@github.com:owner/name.git")).toEqual({ url: "git@github.com:owner/name.git", name: "name" });
    expect(cloneTarget("git@github.com:owner/name")).toEqual({ url: "git@github.com:owner/name", name: "name" });
  });

  it("refuses everything else", () => {
    for (const bad of [
      "",
      "   ",
      "owner/",
      "/name",
      "../x",
      "owner/..",
      "a/b/c",
      "owner/name with space",
      "http://github.com/owner/name",
      "https://user:token@github.com/owner/name",
      "https://token@github.com/owner/name",
      "https://github.com/owner/name?x=1",
      "https://github.com/owner",
      "https://github.com/owner/.git",
      "git@github.com:owner",
      "git@github.com:a/b/c",
      "C:\\repos\\project.git",
      "file:///C:/repos/project.git",
      "--upload-pack=x",
    ])
      expect(cloneTarget(bad), bad).toBeNull();
  });
});

describe("joinPath", () => {
  it("uses the folder's own separator", () => {
    expect(joinPath("C:\\Users\\me\\Documents\\GitHub\\", "app")).toBe("C:\\Users\\me\\Documents\\GitHub\\app");
    expect(joinPath("/home/me/", "app")).toBe("/home/me/app");
  });
});

describe("cloneParent", () => {
  it("is the folder of the last project", () => {
    expect(cloneParent({ lastProject: "C:\\work\\nova-api\\", githubDir: "C:\\Users\\me\\Documents\\GitHub", home: "C:\\Users\\me" })).toBe("C:\\work");
    expect(cloneParent({ lastProject: "/src/app" })).toBe("/src");
  });

  it("falls back to Documents\\GitHub, then home", () => {
    expect(cloneParent({ githubDir: "C:\\Users\\me\\Documents\\GitHub", home: "C:\\Users\\me" })).toBe("C:\\Users\\me\\Documents\\GitHub");
    expect(cloneParent({ githubDir: null, home: "C:\\Users\\me" })).toBe("C:\\Users\\me");
    expect(cloneParent({})).toBe("");
  });
});
