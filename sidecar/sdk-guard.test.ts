// The project-folder guard for file tools: Glob's pattern can name files outside the folder too.

import path from "node:path";
import { describe, expect, it } from "vitest";
import { guardPath } from "./sdk.ts";

const root = path.resolve("guard-root");

describe("the folder guard for Glob", () => {
  it("refuses an absolute pattern outside the project", () => {
    expect(guardPath(root, "Glob", { pattern: path.resolve("elsewhere", "**", "*.env") })).not.toBeNull();
  });

  it("refuses a pattern that climbs out of the project with ..", () => {
    expect(guardPath(root, "Glob", { pattern: "../../**/*.env" })).not.toBeNull();
    expect(guardPath(root, "Glob", { pattern: "src/../../**/*.env" })).not.toBeNull();
  });

  it("refuses a .. hidden in a brace alternative or after a colon, and a drive-relative pattern", () => {
    expect(guardPath(root, "Glob", { pattern: "{../x,src}/*.env" })).not.toBeNull();
    expect(guardPath(root, "Glob", { pattern: "{src,../x}/*.env" })).not.toBeNull();
    expect(guardPath(root, "Glob", { pattern: "C:../x/*.env" })).not.toBeNull();
    expect(guardPath(root, "Glob", { pattern: "C:*.env" })).not.toBeNull();
  });

  it("allows an ordinary pattern and an absolute one inside the project", () => {
    expect(guardPath(root, "Glob", { pattern: "src/**/*.ts" })).toBeNull();
    expect(guardPath(root, "Glob", { pattern: path.join(root, "src", "*.ts") })).toBeNull();
    expect(guardPath(root, "Glob", { pattern: "src/../lib/*.ts" })).toBeNull();
  });

  it("still checks the folder path", () => {
    expect(guardPath(root, "Glob", { path: path.resolve("elsewhere"), pattern: "*.ts" })).not.toBeNull();
  });
});
