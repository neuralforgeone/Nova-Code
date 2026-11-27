// A fresh git copy of the nova-api fixture for sidecar tests.

import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const FIXTURE = path.resolve(__dirname, "../test-fixtures/nova-api");
let dirs: string[] = [];

export function freshFixture(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "nova-api-"));
  cpSync(FIXTURE, dir, { recursive: true, filter: (s) => !/[\\/]target([\\/]|$)/.test(s) });
  const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, stdio: "ignore" });
  git("init", "-q");
  git("add", "-A");
  git("-c", "user.name=NovaCode test", "-c", "user.email=test@novacode.invalid", "commit", "-qm", "fixture");
  dirs.push(dir);
  return dir;
}

/** Removes every copy made since the last call (use in afterEach). */
export function cleanFixtures() {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
}
