// Muse's stdout is read as text whatever way it is cut into chunks: a multi-byte character
// split across two chunks arrives whole.

import { describe, expect, it } from "vitest";
import { MspClient } from "./muse.ts";

describe("Muse stdout", () => {
  it("a multi-byte character split across two chunks is read whole", async () => {
    const line = Buffer.from(JSON.stringify({ jsonrpc: "2.0", method: "item/delta", params: { itemId: "i1", delta: "é😀" } }) + "\n", "utf8");
    const cut = line.indexOf(Buffer.from("é")) + 1;
    const script = `const b = Buffer.from(${JSON.stringify(line.toString("base64"))}, "base64"); process.stdout.write(b.subarray(0, ${cut})); setTimeout(() => process.stdout.write(b.subarray(${cut})), 30);`;
    const c = new MspClient(process.execPath, ["-e", script], ".");
    const deltas: unknown[] = [];
    c.onMessage = (_m, p) => deltas.push(p.delta);
    await new Promise((r) => setTimeout(r, 300));
    expect(deltas).toEqual(["é😀"]);
  });
});
