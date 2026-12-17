// Fills src-tauri/resources (git-ignored) for `pnpm release`: the bundled sidecar, the Agent
// SDK with this OS's engine, a copy of the running Node (nothing is downloaded) and the
// sample project. Run it on each OS you build for.

import { cpSync, existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const res = path.join(root, "src-tauri", "resources");
const SDK = "@anthropic-ai/claude-agent-sdk";
const plat = `${SDK}-${process.platform}-${process.arch}`;

rmSync(res, { recursive: true, force: true });
mkdirSync(res, { recursive: true });

// 1. The sidecar as one ES module. The Agent SDK stays a separate package (it
//    starts its own engine binary, found next to it in node_modules).
await build({
  root,
  logLevel: "warn",
  configFile: false,
  build: {
    ssr: path.join(root, "sidecar", "main.ts"),
    outDir: path.join(res, "sidecar"),
    emptyOutDir: false,
    target: "node22",
    minify: false,
    sourcemap: false,
    rollupOptions: { external: [SDK, /^node:/], output: { format: "es", entryFileNames: "main.mjs" } },
  },
  ssr: { noExternal: true, external: [SDK], target: "node" },
});
writeFileSync(path.join(res, "sidecar", "package.json"), JSON.stringify({ type: "module", private: true }, null, 2));

// 2. The SDK and this OS's engine, copied as real files (pnpm links them).
const nm = path.join(res, "sidecar", "node_modules");
for (const pkg of [SDK, plat]) {
  let src = path.join(root, "node_modules", pkg);
  if (!existsSync(src)) {
    // pnpm keeps optional platform packages in its store, next to the SDK.
    src = path.join(realpathSync(path.join(root, "node_modules", SDK)), "..", "..", pkg);
  }
  if (!existsSync(src)) {
    console.error(`missing ${pkg}: Anthropic models would not run in this build`);
    process.exit(1);
  }
  // Without pnpm's `.bin` shims: nothing runs them, and they hold this machine's paths.
  cpSync(realpathSync(src), path.join(nm, pkg), { recursive: true, dereference: true, filter: (p) => !/[\\/]node_modules[\\/]\.bin([\\/]|$)/.test(p) });
}

// 3. Node: the runtime running this script.
const nodeName = process.platform === "win32" ? "node.exe" : "node";
mkdirSync(path.join(res, "node"), { recursive: true });
cpSync(process.execPath, path.join(res, "node", nodeName));

// 4. The sample project, without build output.
cpSync(path.join(root, "test-fixtures", "nova-api"), path.join(res, "sample", "nova-api"), {
  recursive: true,
  filter: (p) => !/[\\/](target|node_modules|\.git)([\\/]|$)/.test(path.relative(root, p)),
});

console.log(`release resources ready in ${path.relative(root, res)}`);
