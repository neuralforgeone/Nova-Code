// Settings › MCP: stdio and HTTP servers, global or for the open project. A project's
// own .nova/mcp.json needs trust before any of its servers starts, and asks again when
// it changes. Secret variables and headers go to the OS keychain, never to settings.

import { For, Show, createSignal, onMount, type JSX } from "solid-js";
import type { McpToolCfg } from "../../sidecar/protocol.ts";
import { envApi } from "../lib/agentapi";
import { browserApi } from "../lib/browserapi";
import { folderName } from "../lib/paths";
import { trustText } from "../lib/power";
import { looksSecret } from "../lib/envcfg";
import { bearerValue, newCfgId, repoServerId, tokenPage, type McpCfg, type RepoMcp } from "../lib/powercfg";
import { toast } from "../lib/toast";
import { t, tn } from "../lib/i18n";
import { errText } from "../lib/errtext";
import type { AppState } from "../state";

/** Splits a command line into words; double quotes keep spaces. */
export function splitCommand(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q = false;
  let any = false;
  for (const ch of line.trim()) {
    if (ch === '"') {
      q = !q;
      any = true;
    } else if (/\s/.test(ch) && !q) {
      if (cur || any) out.push(cur);
      cur = "";
      any = false;
    } else cur += ch;
  }
  if (cur || any) out.push(cur);
  return out;
}
const joinCommand = (cmd: string, args: string[]) => [cmd, ...args].map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(" ");
const vars = (text: string) =>
  Object.fromEntries(
    text
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && l.includes("="))
      .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]),
  );

function ServerForm(props: { app: AppState; server?: McpCfg; have?: Record<string, boolean>; focusToken?: boolean; onDone: () => void }): JSX.Element {
  const app = props.app;
  const s = props.server;
  const [token, setToken] = createSignal("");
  let tokenEl: HTMLInputElement | undefined;
  onMount(() => props.focusToken && tokenEl?.focus());
  const stored = (n: string) => props.have?.[n] !== false;
  const [name, setName] = createSignal(s?.name ?? "");
  const [type, setType] = createSignal<"stdio" | "http">(s?.type ?? "stdio");
  const [line, setLine] = createSignal(s ? joinCommand(s.command, s.args) : "");
  const [url, setUrl] = createSignal(s?.url ?? "");
  const [env, setEnv] = createSignal(Object.entries(s?.env ?? {}).map(([k, v]) => `${k}=${v}`).join("\n"));
  const [secretNames, setSecretNames] = createSignal<string[]>(s?.secrets ?? []);
  const [secretNew, setSecretNew] = createSignal("");
  const [scope, setScope] = createSignal<"all" | "project">(s?.project ? "project" : "all");
  const [everySession, setEverySession] = createSignal(s?.everySession ?? true);
  const project = () => app.projectRoot();

  const save = async () => {
    const p = app.power.power();
    if (!name().trim()) return toast(t("Give the server a name"));
    const words = splitCommand(line());
    if (type() === "stdio" && !words.length) return toast(t("Add the command that starts the server"));
    if (type() === "http" && !/^https?:\/\/\S+$/i.test(url().trim())) return toast(t("Add the server's http(s) URL"));
    const id = s?.id ?? newCfgId(name(), p.mcp);
    // New secret values go straight to the keychain; only their names are kept.
    const fresh = vars(secretNew());
    // A key typed among the plain ones goes there too. ${NAME} only points to one.
    const plain = vars(env());
    for (const [k, v] of Object.entries(plain)) {
      if (!v || v.includes("${") || !(looksSecret(k) || /^authorization$/i.test(k))) continue;
      fresh[k] ??= v;
      delete plain[k];
    }
    if (type() === "http" && token().trim()) fresh.Authorization = bearerValue(token());
    const bad = Object.keys(fresh).find((k) => !/^[A-Za-z_][\w-]{0,127}$/.test(k));
    if (bad) return toast(t("{name} is not a valid variable or header name", { name: bad }));
    try {
      for (const [k, v] of Object.entries(fresh)) await envApi.secretSet(`mcp-${id}`, k, v);
    } catch (e) {
      return toast(t("Could not store the secret: {error}", { error: errText(e) }));
    }
    const cfg: McpCfg = {
      id,
      name: name().trim(),
      type: type(),
      command: words[0] ?? "",
      args: words.slice(1),
      url: url().trim(),
      env: plain,
      secrets: [...new Set([...secretNames(), ...Object.keys(fresh)])],
      enabled: s?.enabled ?? true,
      everySession: everySession(),
      tools: s?.tools ?? {},
      project: scope() === "project" ? project() : null,
    };
    app.power.setPower({ mcp: s ? p.mcp.map((x) => (x.id === s.id ? cfg : x)) : [...p.mcp, cfg] });
    toast(s ? t("Server saved") : t("Server added. Check it to see its tools"));
    props.onDone();
    void app.power.probe(cfg.id, app.power.specOf(cfg), project() ?? ".");
  };

  return (
    <div class="envf pform">
      <span>{t("name")}</span>
      <input class="sin" aria-label={t("server name")} value={name()} onInput={(e) => setName(e.currentTarget.value)} placeholder="echo" />
      <span>{t("type")}</span>
      <div class="seg" role="group" aria-label={t("server type")}>
        <button aria-pressed={type() === "stdio"} onClick={() => setType("stdio")}>
          stdio
        </button>
        <button aria-pressed={type() === "http"} onClick={() => setType("http")}>
          HTTP
        </button>
      </div>
      <Show
        when={type() === "stdio"}
        fallback={
          <>
            <span>URL</span>
            <input class="sin" aria-label={t("server URL")} value={url()} onInput={(e) => setUrl(e.currentTarget.value)} placeholder="http://127.0.0.1:4319/mcp" />
            <span>{t("access token")}</span>
            <div>
              <input
                ref={tokenEl}
                class="sin"
                type="password"
                autocomplete="off"
                aria-label={t("access token")}
                value={token()}
                onInput={(e) => setToken(e.currentTarget.value)}
                placeholder={secretNames().includes("Authorization") && stored("Authorization") ? t("stored; paste a new one to replace it") : t("paste the token only")}
              />
              <small class="pst">
                {t("Sent as Authorization: Bearer <token> and kept in the OS keychain.")}
                <Show when={tokenPage(url())}>
                  {(page) => (
                    <>
                      {" "}
                      {t("Create one at")}{" "}
                      <a href={page()} onClick={(e) => (e.preventDefault(), void browserApi().openExternal(page()).catch((err) => toast(errText(err))))}>
                        {page().replace(/^https:\/\//, "")}
                      </a>
                    </>
                  )}
                </Show>
              </small>
            </div>
          </>
        }
      >
        <span>{t("command and arguments")}</span>
        <input class="sin" aria-label={t("server command")} value={line()} onInput={(e) => setLine(e.currentTarget.value)} placeholder="node test-fixtures/mcp-echo/server.mjs" />
      </Show>
      <span>{type() === "stdio" ? t("variables") : t("headers")}</span>
      <textarea class="sin" rows={2} aria-label={t("plain variables")} value={env()} onInput={(e) => setEnv(e.currentTarget.value)} placeholder={t("NAME=value, one per line (not secret)")} />
      <span>{t("secrets")}</span>
      <div>
        <For each={secretNames()}>
          {(n) => (
            <div class="rtool">
              <code>{n}</code> <span classList={{ pst: true, bad: !stored(n) }}>{stored(n) ? t("stored in the keychain") : t("no value yet")}</span>
              <button
                class="btn"
                onClick={async () => {
                  if (s) await envApi.secretDelete(`mcp-${s.id}`, n).catch(() => {});
                  setSecretNames(secretNames().filter((x) => x !== n));
                }}
              >
                {t("remove")}
              </button>
            </div>
          )}
        </For>
        <textarea class="sin" rows={2} aria-label={t("new secret values")} value={secretNew()} onInput={(e) => setSecretNew(e.currentTarget.value)} placeholder={t("TOKEN=value, one per line: stored in the OS keychain, never in settings")} />
      </div>
      <span>{t("for")}</span>
      <div class="seg" role="group" aria-label={t("server scope")}>
        <button aria-pressed={scope() === "all"} onClick={() => setScope("all")}>
          {t("all projects")}
        </button>
        <button aria-pressed={scope() === "project"} disabled={!project()} onClick={() => setScope("project")}>
          {project() ? folderName(project()!) : t("this project")}
        </button>
      </div>
      <span />
      <div>
        <label class="rtool">
          <input type="checkbox" checked={everySession()} onChange={(e) => setEverySession(e.currentTarget.checked)} /> {t("Start in every session")}
        </label>
        <small class="pst">{t("Off: it starts only in sessions where you turn it on, from + in the chat. Use this for servers that control the desktop.")}</small>
      </div>
      <span />
      <div class="acts">
        <button class="btn pri" onClick={() => void save()}>
          {s ? t("save") : t("add server")}
        </button>
        <button class="btn" onClick={props.onDone}>
          {t("cancel")}
        </button>
      </div>
    </div>
  );
}

function Tools(props: { app: AppState; id: string; tools: Record<string, McpToolCfg>; set: (tools: Record<string, McpToolCfg>) => void }): JSX.Element {
  const st = () => props.app.power.status()[props.id];
  const cfg = (n: string): McpToolCfg => props.tools[n] ?? { on: true, approval: "ask" };
  const put = (n: string, c: Partial<McpToolCfg>) => props.set({ ...props.tools, [n]: { ...cfg(n), ...c } });
  return (
    <div class="ptools">
      <Show when={st()?.state === "connected"} fallback={<span class="pst">{t("Check the server to list its tools.")}</span>}>
        <For each={(st() as { tools: { name: string; description: string }[] }).tools} fallback={<span class="pst">{t("This server has no tools.")}</span>}>
          {(tool) => (
            <div class="ptool">
              <span>
                {tool.name}
                <small>{tool.description}</small>
              </span>
              <div class="seg" role="group" aria-label={t("approval for {tool}", { tool: tool.name })}>
                <button aria-pressed={cfg(tool.name).approval === "ask"} onClick={() => put(tool.name, { approval: "ask" })}>
                  {t("ask")}
                </button>
                <button aria-pressed={cfg(tool.name).approval === "auto"} onClick={() => put(tool.name, { approval: "auto" })}>
                  {t("auto")}
                </button>
              </div>
              <button class="tg" role="switch" aria-checked={cfg(tool.name).on} aria-label={t("enable tool {tool}", { tool: tool.name })} onClick={() => put(tool.name, { on: !cfg(tool.name).on })} />
            </div>
          )}
        </For>
      </Show>
    </div>
  );
}

function Status(props: { app: AppState; id: string }): JSX.Element {
  const st = () => props.app.power.status()[props.id];
  return (
    <Show when={st()} fallback={<span class="pst">{t("not checked")}</span>}>
      <span class="pst" classList={{ ok: st()!.state === "connected", bad: st()!.state === "error", wait: st()!.state === "checking" }}>
        {st()!.state === "checking"
          ? t("checking…")
          : st()!.state === "connected"
            ? tn((st() as { tools: unknown[] }).tools.length, "connected · {n} tool", "connected · {n} tools")
            : t("error")}
      </span>
    </Show>
  );
}

export function McpSettings(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const p = () => app.power.power();
  const project = () => app.projectRoot();
  const [form, setForm] = createSignal<string | null>(null);
  const [open, setOpen] = createSignal<string | null>(null);
  const repo = () => (project() ? app.power.repo()[project()!]?.mcp : null);
  const trusted = () => !!project() && app.power.trusted(project()!, "mcp");
  const mine = () => p().mcp.filter((m) => m.project === null || m.project === project());
  // Which listed secret names really have a value in the keychain, per server.
  const [have, setHave] = createSignal<Record<string, Record<string, boolean>>>({});
  const loadHave = async () => {
    const out: Record<string, Record<string, boolean>> = {};
    for (const m of mine()) if (m.secrets.length) out[m.id] = await envApi.secretHas(`mcp-${m.id}`, m.secrets).catch(() => ({}));
    setHave(out);
  };
  const [tokenFor, setTokenFor] = createSignal<string | null>(null);
  const closeForm = () => (setForm(null), setTokenFor(null), void loadHave());
  const missing = (m: McpCfg) => m.secrets.filter((n) => have()[m.id]?.[n] === false);
  onMount(() => {
    if (project()) void app.power.loadRepo(project()!);
    void loadHave();
  });
  const root = () => project() ?? ".";
  const setTools = (id: string, tools: Record<string, McpToolCfg>) => app.power.setPower({ mcp: p().mcp.map((m) => (m.id === id ? { ...m, tools } : m)) });
  const repoState = (r: RepoMcp) => p().repoMcp[project()!]?.[r.name] ?? { enabled: true, tools: {} };
  const setRepo = (r: RepoMcp, v: Partial<{ enabled: boolean; tools: Record<string, McpToolCfg> }>) => {
    const cur = p().repoMcp;
    const mineP = { ...(cur[project()!] ?? {}) };
    mineP[r.name] = { ...repoState(r), ...v };
    app.power.setPower({ repoMcp: { ...cur, [project()!]: mineP } });
  };

  return (
    <>
      <h2>MCP</h2>
      <p class="sub">
        {t(
          "MCP servers give the agent more tools. Anthropic models get them through the agent engine; other models through NovaCode's own MCP client. Each tool call follows the tool's approval; a switched-off tool is refused.",
        )}
      </p>
      <Show when={repo()}>
        <div class="ptrust" role="group" aria-label={t("project MCP servers")}>
          <b>{folderName(project()!)}/.nova/mcp.json</b> {trusted() ? t("is trusted.") : t("is not trusted. None of its servers starts until you trust it.")}
          <Show when={repo()!.error}>
            <div class="perr">{repo()!.error}</div>
          </Show>
          <pre>{trustText("mcp", repo()!)}</pre>
          <div class="acts">
            <Show
              when={trusted()}
              fallback={
                <button class="btn pri" onClick={() => (app.power.trust(project()!, "mcp", true), toast(t("Trusted. Its servers start with the next message")))}>
                  {t("trust these commands")}
                </button>
              }
            >
              <button class="btn" onClick={() => (app.power.trust(project()!, "mcp", false), toast(t("No longer trusted")))}>
                {t("stop trusting")}
              </button>
            </Show>
          </div>
        </div>
      </Show>
      <div class="tbl">
        <For each={mine()}>
          {(m) => (
            <>
              <div class="tr2 prow">
                <span class="a1">
                  {m.name}
                  <small>
                    {m.type === "http" ? m.url : joinCommand(m.command, m.args)} · {m.project ? folderName(m.project) : t("all projects")}
                    {m.everySession ? "" : ` · ${t("on demand")}`}
                    {m.secrets.length > missing(m).length ? ` · ${tn(m.secrets.length - missing(m).length, "{n} secret in the keychain", "{n} secrets in the keychain")}` : ""}
                    <Show when={missing(m).length}>
                      {" · "}
                      <span class="pst bad">{missing(m).length === 1 ? t("{names} has no value", { names: missing(m)[0] }) : t("{names} have no value", { names: missing(m).join(", ") })}</span>
                    </Show>
                  </small>
                </span>
                <span>
                  <Status app={app} id={m.id} />
                </span>
                <span class="racts">
                  <button class="btn" onClick={() => void app.power.probe(m.id, app.power.specOf(m), root())}>
                    {t("check")}
                  </button>
                  <button class="btn" aria-expanded={open() === m.id} onClick={() => setOpen(open() === m.id ? null : m.id)}>
                    {t("tools")}
                  </button>
                  <button class="btn" onClick={() => (setTokenFor(null), setForm(form() === m.id ? null : m.id))}>
                    {t("edit")}
                  </button>
                  <button
                    class="btn danger"
                    onClick={async () => {
                      for (const n of m.secrets) await envApi.secretDelete(`mcp-${m.id}`, n).catch(() => {});
                      app.power.setPower({ mcp: p().mcp.filter((x) => x.id !== m.id) });
                      toast(t("Server removed (its secrets too)"));
                    }}
                  >
                    {t("delete")}
                  </button>
                  <button class="tg" role="switch" aria-checked={m.enabled} aria-label={t("enable {name}", { name: m.name })} onClick={() => app.power.setPower({ mcp: p().mcp.map((x) => (x.id === m.id ? { ...x, enabled: !x.enabled } : x)) })} />
                </span>
                <Show when={app.power.status()[m.id]?.state === "error"}>
                  <div class="perr">{(app.power.status()[m.id] as { error: string }).error}</div>
                  <div class="acts">
                    <button class="btn" onClick={() => void app.power.probe(m.id, app.power.specOf(m), root())}>
                      {t("reconnect")}
                    </button>
                  </div>
                  <Show when={m.type === "http" && /HTTP 40[13]\b/.test((app.power.status()[m.id] as { error: string }).error) && form() !== m.id}>
                    <div class="acts">
                      <button class="btn pri" onClick={() => (setTokenFor(m.id), setForm(m.id))}>
                        {t("add access token")}
                      </button>
                    </div>
                  </Show>
                </Show>
                <Show when={open() === m.id}>
                  <Tools app={app} id={m.id} tools={m.tools} set={(tl) => setTools(m.id, tl)} />
                </Show>
              </div>
              <Show when={form() === m.id}>
                <ServerForm app={app} server={m} have={have()[m.id]} focusToken={tokenFor() === m.id} onDone={closeForm} />
              </Show>
            </>
          )}
        </For>
        <For each={repo()?.servers ?? []}>
          {(r) => {
            const id = repoServerId(r.name);
            return (
              <div class="tr2 prow">
                <span class="a1">
                  {r.name} <span class="tag2">.nova/mcp.json</span>
                  <small>{r.type === "http" ? r.url : joinCommand(r.command, r.args)}</small>
                </span>
                <span>{trusted() ? <Status app={app} id={id} /> : <span class="pst wait">{t("needs trust")}</span>}</span>
                <span class="racts">
                  <button class="btn" disabled={!trusted()} data-tip={trusted() ? "" : t("trust .nova/mcp.json first")} onClick={() => void app.power.probe(id, app.power.repoSpec(r), root())}>
                    {t("check")}
                  </button>
                  <button class="btn" disabled={!trusted()} aria-expanded={open() === id} onClick={() => setOpen(open() === id ? null : id)}>
                    {t("tools")}
                  </button>
                  <button class="tg" role="switch" aria-checked={repoState(r).enabled} aria-label={t("enable {name}", { name: r.name })} onClick={() => setRepo(r, { enabled: !repoState(r).enabled })} />
                </span>
                <Show when={app.power.status()[id]?.state === "error"}>
                  <div class="perr">{(app.power.status()[id] as { error: string }).error}</div>
                  <div class="acts">
                    <button class="btn" disabled={!trusted()} onClick={() => void app.power.probe(id, app.power.repoSpec(r), root())}>
                      {t("reconnect")}
                    </button>
                  </div>
                </Show>
                <Show when={open() === id}>
                  <Tools app={app} id={id} tools={repoState(r).tools} set={(tl) => setRepo(r, { tools: tl })} />
                </Show>
              </div>
            );
          }}
        </For>
        <Show when={!mine().length && !repo()?.servers.length}>
          <div class="noresult">{t("No MCP servers yet. Add one below, or put a .nova/mcp.json in the project.")}</div>
        </Show>
      </div>
      <p class="sub">{t("Changes reach a session on its next message.")}</p>
      <Show when={form() === "new"} fallback={<div class="acts" style={{ "margin-top": "10px" }}><button class="btn" onClick={() => setForm("new")}>{t("add server")}</button></div>}>
        <ServerForm app={app} onDone={closeForm} />
      </Show>
    </>
  );
}
