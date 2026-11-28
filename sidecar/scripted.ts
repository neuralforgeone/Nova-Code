// The scripted demo model stands in for a real model, so the whole pipeline runs
// without an API key. The native loop runs its tool calls for real (reads, edits,
// `cargo test`). Its script fits test-fixtures/nova-api and "add rate limiting to login".

import { estTokens } from "./engine.ts";
import type { ChatModel, Chunk, ModelRequest, Msg, ToolCall } from "./native.ts";

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((res) => {
    if (ms <= 0 || signal.aborted) return res();
    const t = setTimeout(res, ms);
    signal.addEventListener("abort", () => (clearTimeout(t), res()), { once: true });
  });

const LIMITER = (max: number) => `//! Fixed-window rate limiting for sign-in attempts, per client IP.

use std::collections::HashMap;
use std::net::IpAddr;
use std::time::{Duration, Instant};

/// Allows \`max\` attempts per \`window\` for each client IP.
pub struct Limiter {
    max: u32,
    window: Duration,
    hits: HashMap<IpAddr, (Instant, u32)>,
}

impl Limiter {
    pub fn new(max: u32, window: Duration) -> Self {
        Limiter { max, window, hits: HashMap::new() }
    }

    /// The limit sign-in uses: ${max} attempts per minute.
    pub fn for_login() -> Self {
        Limiter::new(${max}, Duration::from_secs(60))
    }

    /// Counts an attempt. Returns how long to wait when \`ip\` is over the limit.
    pub fn check(&mut self, ip: IpAddr) -> Result<(), Duration> {
        self.check_at(ip, Instant::now())
    }

    pub fn check_at(&mut self, ip: IpAddr, now: Instant) -> Result<(), Duration> {
        let entry = self.hits.entry(ip).or_insert((now, 0));
        if now.duration_since(entry.0) >= self.window {
            *entry = (now, 0);
        }
        if entry.1 >= self.max {
            return Err(self.window - now.duration_since(entry.0));
        }
        entry.1 += 1;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::Ipv4Addr;

    #[test]
    fn the_window_resets() {
        let ip = IpAddr::V4(Ipv4Addr::LOCALHOST);
        let mut l = Limiter::new(2, Duration::from_secs(60));
        let t0 = Instant::now();
        assert!(l.check_at(ip, t0).is_ok());
        assert!(l.check_at(ip, t0).is_ok());
        assert!(l.check_at(ip, t0).is_err());
        assert!(l.check_at(ip, t0 + Duration::from_secs(61)).is_ok());
    }
}
`;

const LOGIN_TEST_ADD = (max: number) => `

#[test]
fn attempt_after_the_limit_is_too_many() {
    let mut app = app();
    for _ in 0..${max} {
        let r = login(&mut app, ip(7), &form("ada@example.com", "wrong"));
        assert_eq!(r.status(), 401);
    }
    let r = login(&mut app, ip(7), &form("ada@example.com", "correct horse"));
    assert_eq!(r.status(), 429);
    assert!(matches!(r, Response::TooMany { retry_after_secs } if retry_after_secs > 0));
}

#[test]
fn other_ips_are_not_limited() {
    let mut app = app();
    for _ in 0..${max} {
        login(&mut app, ip(8), &form("ada@example.com", "wrong"));
    }
    let r = login(&mut app, ip(9), &form("ada@example.com", "correct horse"));
    assert_eq!(r.status(), 200);
}
`;

interface Turn {
  thinking?: string;
  text: string;
  calls?: Omit<ToolCall, "id">[];
}

/** The rate-limit script, step by step. `ctx` comes from earlier tool results. */
function rateLimitStep(step: number, ctx: { max: number; lastResult: string; testFile: string }): Turn | null {
  const { max } = ctx;
  switch (step) {
    case 0:
      return {
        thinking:
          "Read the login handler and the route table, ask how strict the limit should be, add a small limiter module, wire it into login, add tests, then run cargo test.",
        text: "Reading the login handler first.",
        calls: [{ name: "read_file", args: { path: "src/login.rs" } }],
      };
    case 1:
      return { text: "Checking where login is called from.", calls: [{ name: "grep", args: { pattern: "fn login|login\\(", glob: "*.rs" } }] };
    case 2:
      return {
        text: "",
        calls: [
          {
            name: "ask_user",
            args: {
              question: "How many sign-in attempts should one IP get per minute?",
              options: [
                { label: "5 per minute", description: "common default for sign-in", recommended: true },
                { label: "10 per minute", description: "gentler on shared office IPs" },
              ],
            },
          },
        ],
      };
    case 3:
      return { text: `Adding a small limiter module: ${max} attempts per minute per IP.`, calls: [{ name: "write_file", args: { path: "src/limiter.rs", content: LIMITER(max) } }] };
    case 4:
      return {
        text: "Now wiring it into the app state.",
        calls: [
          {
            name: "edit_file",
            args: {
              path: "src/lib.rs",
              old_string: "pub mod login;\npub mod routes;\npub mod users;\n\nuse users::Users;\n\n/// Shared state for every request.\npub struct App {\n    pub users: Users,\n}\n\nimpl App {\n    pub fn new(users: Users) -> Self {\n        App { users }\n    }\n}",
              new_string:
                "pub mod limiter;\npub mod login;\npub mod routes;\npub mod users;\n\nuse limiter::Limiter;\nuse users::Users;\n\n/// Shared state for every request.\npub struct App {\n    pub users: Users,\n    /// Sign-in attempts per client IP.\n    pub limiter: Limiter,\n}\n\nimpl App {\n    pub fn new(users: Users) -> Self {\n        App { users, limiter: Limiter::for_login() }\n    }\n}",
            },
          },
        ],
      };
    case 5:
      return {
        text: "And into the login route, so a limited IP gets 429 with the wait time.",
        calls: [
          {
            name: "edit_file",
            args: {
              path: "src/login.rs",
              old_string:
                "    /// 401: wrong email or password.\n    Unauthorized,\n}\n\nimpl Response {\n    pub fn status(&self) -> u16 {\n        match self {\n            Response::Ok { .. } => 200,\n            Response::Unauthorized => 401,\n        }\n    }\n}\n\n/// POST /login: signs a user in with email and password.\n///\n/// `_ip` is the client address; nothing uses it yet.\npub fn login(app: &mut App, _ip: IpAddr, form: &LoginForm) -> Response {\n    match",
              new_string:
                "    /// 401: wrong email or password.\n    Unauthorized,\n    /// 429: too many attempts from this IP; retry after the given seconds.\n    TooMany { retry_after_secs: u64 },\n}\n\nimpl Response {\n    pub fn status(&self) -> u16 {\n        match self {\n            Response::Ok { .. } => 200,\n            Response::Unauthorized => 401,\n            Response::TooMany { .. } => 429,\n        }\n    }\n}\n\n/// POST /login: signs a user in with email and password.\n///\n/// Each client IP gets a fixed number of attempts per minute (see\n/// `Limiter`); over the limit it gets `TooMany` with the wait time.\npub fn login(app: &mut App, ip: IpAddr, form: &LoginForm) -> Response {\n    if let Err(wait) = app.limiter.check(ip) {\n        return Response::TooMany { retry_after_secs: wait.as_secs().max(1) };\n    }\n    match",
            },
          },
        ],
      };
    case 6:
      return { text: "Reading the existing tests before adding to them.", calls: [{ name: "read_file", args: { path: "tests/login_test.rs" } }] };
    case 7:
      return {
        text: "Adding tests for the limit.",
        calls: [
          {
            name: "edit_file",
            args: {
              path: "tests/login_test.rs",
              old_string: ctx.testFile.trimEnd().split("\n").slice(-6).join("\n"),
              new_string: ctx.testFile.trimEnd().split("\n").slice(-6).join("\n") + LOGIN_TEST_ADD(max).replace(/\n$/, ""),
            },
          },
        ],
      };
    case 8:
      return { text: "Running the test suite.", calls: [{ name: "run_command", args: { command: "cargo test" } }] };
    case 9: {
      const r = ctx.lastResult;
      if (/denied/i.test(r))
        return { text: "I skipped the test run. The limiter is in `src/limiter.rs` and wired into `login`; run `cargo test` when you are ready." };
      const m = r.match(/(\d+) passed; (\d+) failed/g) ?? [];
      const passed = m.reduce((s, x) => s + +x.split(" ")[0], 0);
      if (/exit code: 0/.test(r))
        return {
          text: `Added rate limiting to login. Each IP gets ${max} attempts per minute; the next one gets \`429\` with \`retry_after_secs\`.\n\n- \`src/limiter.rs\`: a fixed-window \`Limiter\` per IP, with a unit test for the window reset.\n- \`src/lib.rs\`: the limiter lives in \`App\`.\n- \`src/login.rs\`: \`login\` checks it first and returns the new \`TooMany\` response.\n- \`tests/login_test.rs\`: two tests for the limit and for other IPs.\n\nAll ${passed} tests pass.`,
        };
      return { text: `The tests did not pass. The output is in the step above; tell me if I should look into it.` };
    }
    default:
      return null;
  }
}

/** The test user from the fixture (src/users.rs tests and web/server.mjs). */
export const FIXTURE_USER = { email: "ada@example.com", password: "correct horse" };

/**
 * "Check the login page": start the dev server, open /login, read it, sign in
 * with the fixture's test user, check the result and post a screenshot.
 */
function loginCheckStep(step: number, messages: Msg[]): Turn | null {
  const tools = messages.filter((m) => m.role === "tool") as { name: string; content: string }[];
  const last = (name: string) => [...tools].reverse().find((m) => m.name === name)?.content ?? "";
  const ref = (label: RegExp) => {
    for (const line of last("browser_snapshot").split("\n")) if (label.test(line)) return /\[ref=(e\d+)\]/.exec(line)?.[1] ?? null;
    return null;
  };
  // The user stopped the browser: no more browser calls this run.
  const turnTools = tools.slice(tools.length - Math.max(0, step));
  if (step > 0 && turnTools.some((m) => /stopped the browser/.test(m.content))) {
    return { text: "You stopped the browser, so I left the check where it was. Tell me when to carry on, or check the page yourself in the Browser tab." };
  }
  switch (step) {
    case 0:
      return { text: "Starting the dev server to check the sign-in page in the browser.", calls: [{ name: "dev_server_start", args: {} }] };
    case 1: {
      const base = /https?:\/\/[^\s"<>()]+/.exec(last("dev_server_start"))?.[0]?.replace(/[.,;:]+$/, "").replace(/\/+$/, "");
      if (!base) return { text: "The dev server did not report an address, so I cannot open the page. Check the Dev server tab." };
      return { text: "Opening the sign-in page.", calls: [{ name: "browser_navigate", args: { url: `${base}/login` } }] };
    }
    case 2:
      return { text: "Reading the page to find the form.", calls: [{ name: "browser_snapshot", args: {} }] };
    case 3: {
      const email = ref(/textbox[^\n]*"Email"/i);
      if (!email) return { text: "I could not find an email field on the page; the snapshot is above." };
      return { text: "Signing in with the fixture's test user.", calls: [{ name: "browser_type", args: { ref: email, text: FIXTURE_USER.email } }] };
    }
    case 4: {
      const pw = ref(/textbox[^\n]*"Password"/i);
      if (!pw) return { text: "I could not find a password field on the page." };
      return { text: "", calls: [{ name: "browser_type", args: { ref: pw, text: FIXTURE_USER.password, submit: true } }] };
    }
    case 5:
      return { text: "Waiting for the result.", calls: [{ name: "browser_wait_for", args: { text: "Signed in", timeout_ms: 5000 } }] };
    case 6: {
      const ok = !/^Error/.test(last("browser_wait_for"));
      return {
        text: "Taking a screenshot for the record.",
        calls: [{ name: "browser_screenshot", args: { caption: ok ? `Sign-in works: ${FIXTURE_USER.email} reaches the Signed in page.` : "Sign-in did not reach the Signed in page." } }],
      };
    }
    case 7: {
      const ok = !/^Error/.test(last("browser_wait_for"));
      return {
        text: ok
          ? `Checked the sign-in page in the browser: the form at /login accepts ${FIXTURE_USER.email} and shows "Signed in". The screenshot is above.`
          : "The sign-in page did not sign in the test user. The screenshot shows what the page showed; the Dev server tab has the server's log.",
      };
    }
    default:
      return null;
  }
}

/**
 * The scripted fix for "use a named const for the 60 s window". `read` is the
 * file as this turn read it: when the const is already there, nothing changes.
 */
function constFixStep(step: number, file: string, read: string): Turn | null {
  if (step >= 1 && read.includes("const LOGIN_WINDOW")) {
    return step === 1 ? { text: `The window in ${file} is already the named const \`LOGIN_WINDOW\` (from the fix for the lint check), so this is addressed. Commit and push if you have not yet.` } : null;
  }
  switch (step) {
    case 0:
      return { text: `Reading ${file} where the check points.`, calls: [{ name: "read_file", args: { path: file } }] };
    case 1:
      return {
        text: "Naming the window as a const, so the limit reads clearly and lint passes.",
        calls: [
          {
            name: "edit_file",
            args: {
              path: file,
              old_string: "use std::time::{Duration, Instant};\n",
              new_string: "use std::time::{Duration, Instant};\n\n/// How long sign-in attempts from one IP are counted before the count resets.\nconst LOGIN_WINDOW: Duration = Duration::from_secs(60);\n",
            },
          },
        ],
      };
    case 2:
      return { text: "", calls: [{ name: "edit_file", args: { path: file, old_string: ", Duration::from_secs(60))\n    }", new_string: ", LOGIN_WINDOW)\n    }" } }] };
    case 3:
      return { text: "Running the tests again.", calls: [{ name: "run_command", args: { command: "cargo test" } }] };
    case 4:
      return { text: `The 60-second window is now \`LOGIN_WINDOW\` in ${file}, and the tests pass. Commit and push to run the checks again.` };
    default:
      return null;
  }
}

/**
 * Power-feature scripts: Review comments, skills, MCP tools, and a role that
 * may not edit. Returns undefined when none applies.
 */
function powerStep(step: number, lastUser: string, messages: Msg[], tools: readonly { name: string }[]): Turn | null | undefined {
  const has = (n: string) => tools.some((t) => t.name === n);
  const lastResult = step > 0 ? ([...messages].reverse().find((m) => m.role === "tool")?.content ?? "") : "";
  // Review: one comment per magic number on an added line of the attached diff.
  if (has("comment_on_diff") && /\breview\b/i.test(lastUser)) {
    if (step === 0) {
      const found = diffLines(lastUser).filter((l) => /from_secs\(60\)|\b(5|10|3)\b.*attempts/.test(l.text)).slice(0, 2);
      if (!found.length) return { text: "I read the changes and found nothing to comment on. Verdict: looks good." };
      return {
        text: "Reading the changes and leaving comments where something needs a fix.",
        calls: found.map((f) => ({ name: "comment_on_diff", args: { path: f.path, line: f.line, body: /from_secs/.test(f.text) ? "The window is a bare `60`. Name it (`const WINDOW: Duration = Duration::from_secs(60);`) so the limit and its window read together." : "The limit is a literal here. Keep it in one named constant so the tests and the code cannot drift apart." } })),
      };
    }
    return { text: "Verdict: the change works, with the comments above to address before merging." };
  }
  // Skills: a message that names an enabled skill loads it first.
  if (has("load_skill")) {
    const listed = [...(messages[0]?.content ?? "").matchAll(/^- ([\w.-]+): /gm)].map((m) => m[1]);
    const name = listed.find((n) => lastUser.toLowerCase().includes(n.toLowerCase()));
    if (name) {
      if (step === 0) return { text: `Loading the ${name} skill first.`, calls: [{ name: "load_skill", args: { name, reason: `the task asks for ${name}` } }] };
      const first = lastResult.split("\n").find((l) => l.trim() && !l.startsWith("#") && !l.startsWith("(folder")) ?? "";
      return { text: `I followed the ${name} skill. Its first instruction: "${first.trim()}".` };
    }
  }
  // MCP: "use the echo tool", "check the token", "add 2 and 3".
  const mcp = tools.filter((t) => t.name.startsWith("mcp__")).map((t) => t.name);
  if (mcp.length && /\b(mcp|echo|token|add \d)/i.test(lastUser)) {
    if (step === 0) {
      const pick = /token/i.test(lastUser) ? mcp.find((n) => n.endsWith("__token_check")) : /add \d/i.test(lastUser) ? mcp.find((n) => n.endsWith("__add")) : mcp.find((n) => n.endsWith("__echo"));
      if (!pick) return { text: "None of the connected MCP tools fits that." };
      const nums = [...lastUser.matchAll(/\d+/g)].map((m) => +m[0]);
      const args = pick.endsWith("__add") ? { a: nums[0] ?? 2, b: nums[1] ?? 3 } : pick.endsWith("__echo") ? { text: /say (.+)$/i.exec(lastUser)?.[1]?.trim() ?? "hello from NovaCode" } : {};
      return { text: "Asking the MCP server.", calls: [{ name: pick, args }] };
    }
    return { text: `The MCP tool answered: ${lastResult.split("\n")[0]}` };
  }
  return undefined;
}

/** Added lines of a unified diff with their new-file line numbers. */
function diffLines(text: string): { path: string; line: number; text: string }[] {
  const out: { path: string; line: number; text: string }[] = [];
  let path = "";
  let n = 0;
  for (const l of text.split("\n")) {
    const f = /^\+\+\+ (?:b\/)?(.+)$/.exec(l);
    if (f) {
      path = f[1].trim();
      continue;
    }
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(l);
    if (h) {
      n = +h[1];
      continue;
    }
    if (!path || !n) continue;
    if (l.startsWith("+")) out.push({ path, line: n++, text: l.slice(1) });
    else if (!l.startsWith("-")) n++;
  }
  return out;
}

/** Variant models give the same task different answers, for multi-run. */
const VARIANT_MAX: Record<string, number> = { "scripted-strict": 3, "scripted-lenient": 10 };

/** Index of the assistant message being produced in the current user turn. */
function stepOf(messages: Msg[]): number {
  let n = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "user") break;
    if (m.role === "assistant") n++;
  }
  return n;
}

export interface ScriptedOptions {
  /** Milliseconds per streamed word; 0 in tests. */
  pace?: number;
}

export class ScriptedModel implements ChatModel {
  private pace: number;
  private seq = 0;
  constructor(o: ScriptedOptions = {}) {
    this.pace = o.pace ?? 35;
  }

  async *stream(req: ModelRequest): AsyncIterable<Chunk> {
    const { messages, signal } = req;
    const lastUser = [...messages].reverse().find((m) => m.role === "user")?.content ?? "";
    const input = 9000 + estTokens(JSON.stringify(messages));
    let out = 0;
    const words = async function* (s: string, kind: "text" | "thinking", pace: number) {
      for (const w of s.split(/(?<=\s)/)) {
        await sleep(pace, signal);
        if (signal.aborted) return;
        out += estTokens(w);
        yield { type: kind, delta: w } as Chunk;
      }
    };

    // Compaction requests carry no tools.
    if (!req.tools.length) {
      yield* words("The user asked for rate limiting on login. Done so far: see the files and test results in the summary above.", "text", this.pace / 4);
      yield { type: "usage", input, output: out };
      return;
    }

    await sleep(this.pace * 12, signal);
    const step = stepOf(messages);
    let turn: Turn | null | undefined;
    const refused = step > 0 && /^Refused by NovaCode/.test([...messages].reverse().find((m) => m.role === "tool")?.content ?? "");
    const fusion = /^Fuse these runs/i.test(lastUser);
    const pics = ([...messages].reverse().find((m) => m.role === "user") as { images?: { name: string; mime: string }[] } | undefined)?.images ?? [];
    if (refused) {
      // A role that may not edit or run commands: the plan, in words.
      turn = { text: "I cannot make that change in this role, so here is the plan instead:\n\n1. Add `src/limiter.rs` with a fixed-window limiter per IP.\n2. Keep it in `App` and check it first in `login`, returning `429` with the wait time.\n3. Add tests for the limit and for other IPs, then run `cargo test`.\n\nSwitch to Build to make the change." };
    } else if (step === 0 && pics.length) {
      // Images: the demo model cannot look at them, but says what reached it.
      const list = pics.map((p) => `- ${p.name} (${p.mime})`).join("\n");
      turn = { text: `I got ${pics.length === 1 ? "one image" : `${pics.length} images`} with your message:\n\n${list}\n\nThis is the scripted demo model, so it cannot see what is in them. Connect a provider with a vision model in Settings › Providers to have them read.` };
    } else if (!fusion && (turn = powerStep(step, lastUser, messages, req.tools)) !== undefined) {
      /* a power-feature script */
    } else if (/\b(check|test|verify|try)\b.*\b(login|sign-?in) page/i.test(lastUser) && req.tools.some((t) => t.name === "browser_navigate")) {
      turn = loginCheckStep(step, messages);
    } else if (/^\s*open (https?:\/\/\S+)/i.test(lastUser) && req.tools.some((t) => t.name === "browser_navigate")) {
      // "open <url> in the browser": open it and say what is there.
      const target = /^\s*open (https?:\/\/\S+)/i.exec(lastUser)![1];
      const res = [...messages].reverse().find((m) => m.role === "tool")?.content ?? "";
      turn =
        step === 0
          ? { text: `Opening ${target}.`, calls: [{ name: "browser_navigate", args: { url: target } }] }
          : step === 1 && !/^Error/.test(res)
            ? { text: "Reading it.", calls: [{ name: "browser_snapshot", args: {} }] }
            : { text: /^Error/.test(res) ? `I could not open ${target}: ${res.replace(/^Error:\s*/, "").split("\n")[0]}` : `${target} is open in the Browser tab.` };
    } else if (!fusion && /magic number|named const|const for the 60|Duration::from_secs\(60\)/i.test(lastUser)) {
      // A failing lint check or a review comment sent back from the pull request.
      const file = /([\w./-]+\.rs)/.exec(lastUser)?.[1] ?? "src/limiter.rs";
      const read = step >= 1 ? ([...messages].reverse().find((m) => m.role === "tool" && m.name === "read_file")?.content ?? "") : "";
      turn = constFixStep(step, file, read);
    } else if (/rate.?limit/i.test(lastUser) || fusion) {
      const answer = messages.find((m) => m.role === "tool" && m.name === "ask_user")?.content ?? "";
      // Variants and fusion skip the question: their limit is set.
      const preset = fusion ? fusedMax(lastUser) : VARIANT_MAX[req.model];
      const max = preset ?? (/\b10\b/.test(answer) ? 10 : 5);
      const lastResult = [...messages].reverse().find((m) => m.role === "tool")?.content ?? "";
      const readTest = [...messages].reverse().find((m) => m.role === "tool" && m.name === "read_file" && m.content.includes("fn form("));
      const testFile = readTest ? readTest.content.split("\n").map((l) => l.replace(/^\s*\d+\t/, "")).join("\n") : "";
      turn = rateLimitStep(preset !== undefined && step >= 2 ? step + 1 : step, { max, lastResult, testFile });
      if (fusion && turn && !turn.calls?.length && /exit code: 0/.test(lastResult))
        turn = { text: `Fused the runs into one change.\n\n**Why:** the runs differ only in the limit (${[...new Set(limitsIn(lastUser))].join(", ")} attempts per minute). I kept the shared limiter, wiring and tests, and took ${max} per minute: the middle value, strict enough for sign-in and gentle on shared office IPs. All tests pass.` };
      // A denied edit ends the script politely.
      if (/^Denied by the user/.test(lastResult) && step > 0) turn = { text: "Understood, I left that change out. Tell me how you would like the limit to work instead." };
    } else if (/^\s*remember\b/i.test(lastUser) && req.tools.some((t) => t.name === "memory_save")) {
      const fact = lastUser.replace(/^\s*remember( that)?\s*/i, "").trim() || lastUser;
      turn =
        step === 0
          ? { text: "Saving that for future sessions.", calls: [{ name: "memory_save", args: { scope: "project", type: "feedback", name: fact.split(" ").slice(0, 6).join(" "), description: fact, body: fact } }] }
          : { text: "Saved. I will keep that in mind in future sessions of this project." };
    } else if (step === 0) {
      turn = { text: "Looking at the project first.", calls: [{ name: "glob", args: { pattern: "**/*" } }] };
    } else {
      turn = {
        text: "This is the scripted demo model, so it only knows one task. Ask it to **add rate limiting to login** in the `nova-api` fixture to see the full flow, or connect a real provider in Settings › Providers.",
      };
    }
    if (!turn) turn = { text: "Done." };
    // Session goals: the last reply of a turn says whether the goal is met.
    if (!turn.calls?.length && /GOAL: met/.test(lastUser)) {
      const met = /tests pass|Fused the runs|followed the|MCP tool answered|plan instead/i.test(turn.text);
      turn = { ...turn, text: `${turn.text}\n\nGOAL: ${met ? "met" : "not met: the scripted demo model only knows its one demo task, so the rest of the goal is still open"}` };
    }
    if (turn.thinking) yield* words(turn.thinking, "thinking", this.pace / 3);
    if (turn.text) yield* words(turn.text, "text", this.pace);
    for (const c of turn.calls ?? []) {
      await sleep(this.pace * 4, signal);
      out += estTokens(JSON.stringify(c.args));
      yield { type: "tool_call", call: { ...c, id: `call_${++this.seq}` } };
    }
    yield { type: "usage", input, output: out };
  }
}

/** The limits named in a fusion prompt's diffs ("N attempts per minute"). */
function limitsIn(text: string): number[] {
  return [...text.matchAll(/(\d+) attempts per minute/g)].map((m) => +m[1]);
}
function fusedMax(text: string): number {
  const v = [...new Set(limitsIn(text))].sort((a, b) => a - b);
  return v.length ? v[Math.floor((v.length - 1) / 2)] : 5;
}

export const SCRIPTED_MODELS = [
  { id: "scripted-demo", name: "Scripted demo", window: 200_000 },
  { id: "scripted-strict", name: "Scripted strict (3 per minute)", window: 200_000 },
  { id: "scripted-lenient", name: "Scripted lenient (10 per minute)", window: 200_000 },
];
