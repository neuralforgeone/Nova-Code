// `tauri build` for a release, with the build machine's paths taken out of the binary: rustc
// keeps source paths (panic locations) of every crate, under the home folder, the Cargo home
// and the repo. `trim-paths` would do this, but it is not stable Cargo yet.
// Run it through `pnpm release` or `pnpm release:bundle`, which put `tauri` on the PATH.

import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const home = os.homedir();
const cargoHome = process.env.CARGO_HOME || path.join(home, ".cargo");

// rustc applies the last matching prefix, so the most specific comes last.
const remap = [
  [home, "/home"],
  [cargoHome, "/cargo"],
  [root, "/novacode"],
].map(([from, to]) => `--remap-path-prefix=${from}=${to}`);

// CARGO_ENCODED_RUSTFLAGS keeps paths with spaces whole; flags already set are kept.
const given = process.env.CARGO_ENCODED_RUSTFLAGS
  ? process.env.CARGO_ENCODED_RUSTFLAGS.split("\x1f")
  : (process.env.RUSTFLAGS ?? "").split(/\s+/).filter(Boolean);
const env = { ...process.env, CARGO_ENCODED_RUSTFLAGS: [...given, ...remap].join("\x1f") };
delete env.RUSTFLAGS;

// Arguments after `--` go to cargo: `--locked` builds the crates in Cargo.lock, as CI tested them.
const r = spawnSync("tauri", ["build", ...process.argv.slice(2), "--", "--locked"], { cwd: root, env, stdio: "inherit", shell: true });
process.exit(r.status ?? 1);
