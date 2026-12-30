// Tests the project map in a session, with a local model server.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectMap } from "./map.ts";
import { MemoryStore } from "./memory.ts";
import type { AgentCommand, AgentEvent, Attachment, StartOptions } from "./protocol.ts";
import { Session } from "./session.ts";

const MAP = '<file path="NovaCode project map">';
let server: Server;
let baseUrl = "";
/** The messages of each request. */
const seen: { role: string; content: string }[][] = [];
/** The tools of the latest request. */
let tools: string[] = [];
let fail = false;

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = JSON.parse(raw) as { messages: { role: string; content: string }[]; tools?: { function: { name: string } }[] };
      seen.push(body.messages);
      tools = (body.tools ?? []).map((t) => t.function.name);
      if (fail) return void res.writeHead(401).end("invalid api key");
      res.setHeader("content-type", "text/event-stream");
      res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: "ok" } }] })}\n\ndata: [DONE]\n\n`);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const a = server.address();
  baseUrl = `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}/v1`;
});
afterAll(() => server.close());

let dir = "";
let root = "";
let out: AgentEvent[] = [];
let s: Session;

const write = (p: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
  writeFileSync(path.join(root, p), text);
};

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "nova-mapsession-"));
  root = path.join(dir, "project");
  mkdirSync(root);
  process.env.NOVA_DATA_DIR = path.join(dir, "data", "agent");
  write("src/basket.ts", '// The shopping basket: adding and removing items.\nimport { priceOf } from "./price";\nexport function addToBasket() {}\n');
  write("src/price.ts", "// What an item costs, with tax.\nexport function priceOf() {}\n");
  write("src/login.ts", "// Signing in with a password.\nexport function signIn() {}\n");
  execFileSync("git", ["init", "-q"], { cwd: root });
  seen.length = 0;
  fail = false;
  out = [];
  s = new Session("s", (_sid, e) => out.push(e));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  s.close();
  delete process.env.NOVA_DATA_DIR;
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const start = (o: Partial<StartOptions> = {}) =>
  s.handle({ c: "start", provider: { id: "local", kind: "openai", baseUrl }, model: "m", window: 100_000, effort: "high", approvals: "ask", root, compactAt: 0.85, map: { project: root }, ...o });
const send = (text: string, o: { attachments?: Attachment[]; about?: string } = {}) => s.handle({ c: "send", text, attachments: [], ...o } as AgentCommand);
/** The latest message the model got. */
const last = () => seen.at(-1)!.at(-1)!.content;
const rows = () => out.flatMap((e) => (e.t === "step" && e.kind === "map" ? [e] : []));
const ends = () => out.flatMap((e) => (e.t === "done" ? [e.reason] : []));

describe("the project map with a message", () => {
  it("goes in front of the message and shows as a step with the exact text", async () => {
    await start();
    await send("the basket shows the wrong price and tax");
    expect(last().startsWith(`${MAP}\n`)).toBe(true);
    expect(last().endsWith("</file>\n\nthe basket shows the wrong price and tax")).toBe(true);
    expect(last()).toContain("src/basket.ts (3 lines): The shopping basket: adding and removing items");
    expect(last()).toContain("src/price.ts");
    expect(last()).not.toContain("src/login.ts");
    const [row] = rows();
    expect(row).toMatchObject({ target: "2 files" });
    const end = out.find((e) => e.t === "step_end" && e.id === row.id);
    expect(end).toMatchObject({ ok: true, meta: expect.stringMatching(/^about \d+ tokens$/), detail: { kind: "text" } });
    const text = (end as Extract<AgentEvent, { t: "step_end" }>).detail as { text: string };
    expect(last()).toBe(`${MAP}\n${text.text}\n</file>\n\nthe basket shows the wrong price and tax`);
    expect(ends()).toEqual(["end"]);
  });

  it("comes with the project_map tool, and both go with the switch", async () => {
    await start();
    await send("hello there");
    expect(tools).toContain("project_map");
    await start({ map: null });
    await send("hello there");
    expect(tools).not.toContain("project_map");
  });

  it("brings a file once, and again when it changed", async () => {
    await start();
    await send("fix the basket");
    await send("fix the basket");
    expect(last()).toBe("fix the basket");
    expect(rows()).toHaveLength(1);
    write("src/basket.ts", "// The shopping basket, with a limit.\nexport function addToBasket() {}\n");
    await send("fix the basket");
    expect(last()).toContain("The shopping basket, with a limit");
    expect(last()).not.toContain("src/price.ts (");
  });

  it("names a file by path once, and can still show it in full later", async () => {
    for (const n of ["one", "two", "three", "four", "five"]) write(`src/basket-${n}.ts`, "// The basket, the basket: basket.\nexport function basket() {}\n");
    write("src/total.ts", "// Adds up.\nexport const total = basket;\n");
    write("src/coupon.ts", "// Coupons.\nexport const coupon = basket;\n");
    for (let i = 0; i < 100; i++) write(`src/misc/m${i}.ts`, "export const q = 1;\n");
    await start();
    await send("the basket");
    expect(last()).toMatch(/\n\nMore files that may fit, best first: .*src\/coupon\.ts/);
    expect(last()).toContain("src/total.ts");
    await send("what is the coupon in coupon.ts and the basket");
    expect(last()).toContain("src/coupon.ts (2 lines): Coupons");
    expect(last()).not.toContain("More files");
  });

  it.each([
    ["a new start", () => start()],
    ["/clear", () => s.handle({ c: "clear" })],
    ["a compaction", () => s.handle({ c: "compact" })],
  ])("may bring a file again after %s", async (_what, reset) => {
    await start();
    await send("fix the basket");
    await reset();
    await send("fix the basket");
    expect(last()).toContain(MAP);
  });

  it("may bring a file again after a turn that failed: the model may never have seen it", async () => {
    await start();
    fail = true;
    await send("fix the basket");
    expect(ends()).toEqual(["error"]);
    fail = false;
    await send("fix the basket");
    expect(last()).toContain(MAP);
  });

  it("leaves out a file the user attached, now and in the next message", async () => {
    await start();
    await send("fix the basket", { attachments: [{ path: "src/basket.ts", text: "export {}" }] });
    expect(last()).not.toContain("src/basket.ts (");
    expect(last().indexOf(MAP)).toBeLessThan(last().indexOf('<file path="src/basket.ts">'));
    await send("fix the basket");
    expect(last()).toBe("fix the basket");
  });

  it("looks for the rest of the message when a file is attached with @", async () => {
    await start();
    await send("@src/login.ts and now fix the basket", { attachments: [{ path: "src/login.ts", text: "export {}" }] });
    expect(last()).toContain("src/basket.ts (");
    expect(last()).not.toContain("src/login.ts (");
  });

  it("looks for the user's words, not for what NovaCode adds to them", async () => {
    await start();
    await send("fix the basket\n\n---\nSession goal: sign in works", { about: "fix the basket" });
    expect(last()).toContain("src/basket.ts (");
    expect(last()).not.toContain("src/login.ts (");
    await send("sign in with the password", { about: "" });
    expect(last()).toBe("sign in with the password");
  });

  it("says nothing when no file fits", async () => {
    await start();
    await send("hello there");
    expect(last()).toBe("hello there");
    expect(rows()).toEqual([]);
  });

  it.each([
    ["the switch is off", { map: null }],
    ["the files are on another computer", { env: { id: "e", name: "box", type: "ssh", vars: {}, secrets: [], ssh: { host: "box", folder: "/x" }, firstRun: false } }],
    ["the model is the demo", { provider: { id: "scripted", kind: "scripted" }, model: "scripted-demo" }],
  ] as [string, Partial<StartOptions>][])("stays out when %s", async (_what, o) => {
    const at = vi.spyOn(ProjectMap.prototype, "at");
    process.env.NOVA_SCRIPT_PACE = "0";
    await start(o);
    const sent = send("fix the basket");
    await s.handle({ c: "interrupt" });
    await sent;
    delete process.env.NOVA_SCRIPT_PACE;
    expect(at).not.toHaveBeenCalled();
    expect(rows()).toEqual([]);
  });
});

describe("notes about files with a message", () => {
  const NOTE = "- Basket limit (project, about src/basket.ts): At most 50 items.";
  const memory = () => ({ memory: { project: root, read: true, write: true } });
  beforeEach(() => new MemoryStore(path.join(dir, "data"), root).save("project", { name: "Basket limit", description: "limit", type: "project", body: "At most 50 items.", files: ["src/basket.ts"] }));

  it("come after the files, in the same block and the same row", async () => {
    await start(memory());
    await send("the basket shows the wrong price and tax");
    expect(last()).toContain(`\n\nNotes about these files, saved by the user or in earlier sessions:\n${NOTE}\n</file>\n\nthe basket`);
    expect(rows().map((r) => r.target)).toEqual(["2 files, 1 note"]);
  });

  it("come once, and again after /clear", async () => {
    await start(memory());
    await send("fix the basket");
    write("src/basket.ts", "// The shopping basket, with a limit.\nexport function addToBasket() {}\n");
    await send("fix the basket");
    // The changed file is sent again, its note is not.
    expect(last()).toContain("with a limit");
    expect(last()).not.toContain("Notes about");
    await s.handle({ c: "clear" });
    await send("fix the basket");
    expect(last()).toContain(NOTE);
  });

  it("come with an attached file too, also when no file fits the message", async () => {
    await start(memory());
    await send("hello there", { attachments: [{ path: "src/basket.ts", text: "export {}" }] });
    expect(last().startsWith(`${MAP}\nNotes about these files`)).toBe(true);
    expect(rows().map((r) => r.target)).toEqual(["1 note"]);
  });

  it("stay away when memory is off for the session", async () => {
    await start({ memory: null });
    await send("fix the basket");
    expect(last()).toContain("src/basket.ts (");
    expect(last()).not.toContain("Notes about");
  });

  it("do not cost the message its map when the memories cannot be read", async () => {
    vi.spyOn(MemoryStore.prototype, "list").mockRejectedValue(new Error("no access"));
    await start(memory());
    await send("fix the basket");
    expect(last()).toContain("src/basket.ts (");
    expect(ends()).toEqual(["end"]);
  });
});

describe("a map that takes long or fails", () => {
  it("sends nothing when the user stops meanwhile, and the next message works", async () => {
    vi.spyOn(ProjectMap.prototype, "at").mockReturnValueOnce(new Promise(() => {}));
    await start();
    const sent = send("fix the basket");
    await new Promise((r) => setTimeout(r, 20));
    await s.handle({ c: "interrupt" });
    await sent;
    expect(ends()).toEqual(["interrupted"]);
    expect(seen).toHaveLength(0);
    await send("fix the basket");
    expect(last()).toContain(MAP);
  });

  it("does not send into an engine that was replaced meanwhile", async () => {
    vi.spyOn(ProjectMap.prototype, "at").mockReturnValueOnce(new Promise(() => {}));
    await start();
    const sent = send("fix the basket");
    await new Promise((r) => setTimeout(r, 20));
    await start();
    await sent;
    expect(seen).toHaveLength(0);
    expect(ends()).toEqual(["interrupted"]);
  });

  it("lets the message go without it after 8 seconds, and says what it is doing before that", async () => {
    vi.spyOn(ProjectMap.prototype, "at").mockReturnValueOnce(new Promise(() => {}));
    await start();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const sent = send("fix the basket");
    await vi.advanceTimersByTimeAsync(400);
    expect(out).toContainEqual({ t: "status", kind: "map" });
    expect(seen).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(8000);
    vi.useRealTimers();
    await sent;
    expect(last()).toBe("fix the basket");
    expect(out).toContainEqual({ t: "log", level: "warn", message: expect.stringContaining("project map") });
    expect(ends()).toEqual(["end"]);
  });

  it("lets the message go without it when the project cannot be read", async () => {
    vi.spyOn(ProjectMap.prototype, "at").mockRejectedValueOnce(new Error("disk on fire"));
    await start();
    await send("fix the basket");
    expect(last()).toBe("fix the basket");
    expect(out).toContainEqual({ t: "log", level: "warn", message: expect.stringContaining("disk on fire") });
    expect(ends()).toEqual(["end"]);
  });
});
