// A program that ends before it has read its input is a failed program, not an error of ours.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { realExec } from "./env.ts";
import { MspClient } from "./muse.ts";
import { runTool } from "./tools.ts";

const QUIT = ["-e", "process.exit(3)"];
const MUCH = "x".repeat(8_000_000);

describe("a program that ends early", () => {
  // Errors nobody caught; vitest's own listeners would only fail the run as a whole.
  const loose: unknown[] = [];
  const keep = (e: unknown) => void loose.push(e);
  let others: NodeJS.UncaughtExceptionListener[] = [];
  beforeEach(() => {
    loose.length = 0;
    others = process.listeners("uncaughtException");
    process.removeAllListeners("uncaughtException");
    process.on("uncaughtException", keep);
  });
  afterEach(() => {
    process.removeAllListeners("uncaughtException");
    for (const l of others) process.on("uncaughtException", l);
  });
  const settled = async () => {
    await new Promise((r) => setTimeout(r, 300));
    return loose.map(String);
  };

  it("a command over SSH or in a container", async () => {
    expect((await realExec(process.execPath, QUIT, { input: MUCH })).code).toBe(3);
    expect(await settled()).toEqual([]);
  });

  it("the run tool", async () => {
    const r = await runTool(".", { command: "x" }, new AbortController().signal, process.env, undefined, () => ({ exe: process.execPath, args: QUIT, input: MUCH }));
    expect(r.meta).toContain("3");
    expect(await settled()).toEqual([]);
  });

  it("the Muse app", async () => {
    const c = new MspClient(process.execPath, QUIT, ".");
    await expect(c.request("session/prompt", { text: MUCH })).rejects.toThrow();
    expect(await settled()).toEqual([]);
  });
});
