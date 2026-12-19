// Fails when a tracked source file holds a NUL byte or is not valid UTF-8: git then
// treats it as binary and hides its diff. Run from the repository root.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const TEXT = /\.(rs|ts|tsx|css|md|json|mjs|html)$/;
const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
  .split("\0")
  .filter((f) => TEXT.test(f));

const decoder = new TextDecoder("utf-8", { fatal: true });
const bad = [];
for (const file of files) {
  const bytes = readFileSync(file);
  if (bytes.includes(0)) bad.push(`${file}: contains a NUL byte`);
  else {
    try {
      decoder.decode(bytes);
    } catch {
      bad.push(`${file}: is not valid UTF-8`);
    }
  }
}

if (bad.length) {
  console.error(`check:text failed for ${bad.length} file(s):\n${bad.join("\n")}`);
  process.exit(1);
}
console.log(`check:text: ${files.length} text files, all valid`);
