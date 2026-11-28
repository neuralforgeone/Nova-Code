#!/usr/bin/env node
// Windows code signing: Tauri calls this for each file (signCommand in tauri.release.conf.json).
// Settings come only from the environment (NOVA_WIN_SIGN and friends, see docs/RELEASE.md).
// Without NOVA_WIN_SIGN the file stays unsigned and the build says so.

import { spawnSync } from "node:child_process";

const file = process.argv[2];
if (!file) {
  console.error("sign-windows: no file given");
  process.exit(2);
}
const mode = process.env.NOVA_WIN_SIGN ?? "";
if (!mode) {
  console.warn(`sign-windows: NOVA_WIN_SIGN is not set; ${file} stays unsigned`);
  process.exit(0);
}

let r;
if (mode === "signtool") {
  const thumb = process.env.NOVA_WIN_CERT_THUMBPRINT;
  if (!thumb) {
    console.error("sign-windows: NOVA_WIN_CERT_THUMBPRINT is required with NOVA_WIN_SIGN=signtool");
    process.exit(1);
  }
  const ts = process.env.NOVA_WIN_TIMESTAMP_URL ?? "http://timestamp.digicert.com";
  r = spawnSync("signtool", ["sign", "/fd", "SHA256", "/sha1", thumb, "/tr", ts, "/td", "SHA256", file], { stdio: "inherit" });
} else if (mode === "command") {
  const cmd = process.env.NOVA_WIN_SIGN_COMMAND;
  if (!cmd || !cmd.includes("{file}")) {
    console.error("sign-windows: NOVA_WIN_SIGN_COMMAND must contain {file}");
    process.exit(1);
  }
  r = spawnSync(cmd.replaceAll("{file}", `"${file}"`), { stdio: "inherit", shell: true });
} else {
  console.error(`sign-windows: unknown NOVA_WIN_SIGN=${mode} (use signtool or command)`);
  process.exit(1);
}
process.exit(r.status ?? 1);
