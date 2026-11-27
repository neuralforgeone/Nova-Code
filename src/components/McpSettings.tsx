// Settings › MCP: stdio and HTTP servers, for every project or only the open
// one, plus a project's own .nova/mcp.json (which needs trust before any of
// its servers starts, and asks again when it changes). Each server has an
// enable switch, a status (connected with its tools, or the error), and per
// tool an on switch and an approval (ask or auto). Secret variables and
// headers go to the OS keychain, never to settings.

import { For, Show, createSignal, onMount, type JSX } from "solid-js";
import type { McpToolCfg } from "../../sidecar/protocol.ts";
import { envApi } from "../lib/agentapi";
import { folderName } from "../lib/paths";
import { trustText } from "../lib/power";
import { newCfgId, repoServerId, type McpCfg, type RepoMcp } from "../lib/powercfg";
import { toast } from "../lib/toast";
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

function ServerForm(props: { app: AppState; server?: McpCfg; onDone: () => void }): JSX.Element {
  const app = props.app;
  const s = props.server;
  const [name, setName] = createSignal(s?.name ?? "");
  const [type, setType] = createSignal<"stdio" | "http">(s?.type ?? "stdio");
  const [line, setLine] = createSignal(s ? joinCommand(s.command, s.args) : "");
  const [url, setUrl] = createSignal(s?.url ?? "");
  const [env, setEnv] = createSignal(Object.entries(s?.env ?? {}).map(([k, v]) => `${k}=${v}`).join("\n"));
  const [secretNames, setSecretNames] = createSignal<string[]>(s?.secrets ?? []);
  const [secretNew, setSecretNew] = createSignal("");
  const [scope, setScope] = createSignal<"all" | "project">(s?.project ? "project" : "all");
  const project = () => app.projectRoot();

  const save = async () => {
    const p = app.power.power();
    if (!name().trim()) return toast("Give the server a name");
    const words = splitCommand(line());
    if (type() === "stdio" && !words.length) return toast("Add the command that starts the server");
    if (type() === "http" && !/^https?:\/\/\S+$/i.test(url().trim())) return toast("Add the server's http(s) URL");
    const id = s?.id ?? newCfgId(name(), p.mcp);
    // New secret values go straight to the keychain; only their names are kept.
    const fresh = vars(secretNew());
    const bad = Object.keys(fresh).find((k) => !/^[A-Za-z_][\w-]{0,127}$/.test(k));
    if (bad) return toast(`${bad} is not a valid variable or header name`);
    try {
      for (const [k, v] of Object.entries(fresh)) await envApi.secretSet(`mcp-${id}`, k, v);
    } catch (e) {
      return toast(`Could not store the secret: ${e instanceof Error ? e.message : e}`);
    }
    const cfg: McpCfg = {
      id,
      name: name().trim(),
      type: type(),
      command: words[0] ?? "",
      args: words.slice(1),
      url: url().trim(),
      env: vars(env()),
      secrets: [...new Set([...secretNames(), ...Object.keys(fresh)])],
      enabled: s?.enabled ?? true,
      tools: s?.tools ?? {},
      project: scope() === "project" ? project() : null,
    };
    app.power.setPower({ mcp: s ? p.mcp.map((x) => (x.id === s.id ? cfg : x)) : [...p.mcp, cfg] });
    toast(s ? "Server saved" : "Server added. Check it to see its tools");
    props.onDone();
    void app.power.probe(cfg.id, app.power.specOf(cfg), project() ?? ".");
  };

  return (
    <div class="envf pform">
      <span>name</span>
      <input class="sin" aria-label="server name" value={name()} onInput={(e) => setName(e.currentTarget.value)} placeholder="echo" />
      <span>type</span>
      <div class="seg" role="group" aria-label="server type">
        <button aria-pressed={type() === "stdio"} onClick={() => setType("stdio")}>
          stdio
        </button>
        <button aria-pressed={type() === "http"} onClick={() => setType("http")}>
          HTTP
        </button>
      </div>
      <Show when={type() === "stdio"} fallback={<><span>URL</span><input class="sin" aria-label="server URL" value={url()} onInput={(e) => setUrl(e.currentTarget.value)} placeholder="http://127.0.0.1:4319/mcp" /></>}>
        <span>command</span>
        <input class="sin" aria-label="server command" value={line()} onInput={(e) => setLine(e.currentTarget.value)} placeholder="node test-fixtures/mcp-echo/server.mjs" />
      </Show>
      <span>{type() === "stdio" ? "variables" : "headers"}</span>
      <textarea class="sin" rows={2} aria-label="plain variables" value={env()} onInput={(e) => setEnv(e.currentTarget.value)} placeholder="NAME=value, one per line (not secret)" />
      <span>secrets</span>
      <div>
        <For each={secretNames()}>
          {(n) => (
            <div class="rtool">
              <code>{n}</code> stored in the keychain
              <button
                class="btn"
                onClick={async () => {
                  if (s) await envApi.secretDelete(`mcp-${s.id}`, n).catch(() => {});
                  setSecretNames(secretNames().filter((x) => x !== n));
                }}
              >
                remove
              </button>
            </div>
          )}
        </For>
        <textarea class="sin" rows={2} aria-label="new secret values" value={secretNew()} onInput={(e) => setSecretNew(e.currentTarget.value)} placeholder="TOKEN=value, one per line: stored in the OS keychain, never in settings" />
      </div>
      <span>for</span>
      <div class="seg" role="group" aria-label="server scope">
        <button aria-pressed={scope() === "all"} onClick={() => setScope("all")}>
          all projects
        </button>
        <button aria-pressed={scope() === "project"} disabled={!project()} onClick={() => setScope("project")}>
          {project() ? folderName(project()!) : "this project"}
        </button>
      </div>
      <span />
      <div class="acts">
        <button class="btn pri" onClick={() => void save()}>
          {s ? "save" : "add server"}
        </button>
        <button class="btn" onClick={props.onDone}>
          cancel
        </button>
      </div>
    </div>
  );
}

function Tools(props: { app: AppState; id: string; tools: Record<string, McpToolCfg>; set: (t: Record<string, McpToolCfg>) => void }): JSX.Element {
  const st = () => props.app.power.status()[props.id];
  const cfg = (n: string): McpToolCfg => props.tools[n] ?? { on: true, approval: "ask" };
  const put = (n: string, c: Partial<McpToolCfg>) => props.set({ ...props.tools, [n]: { ...cfg(n), ...c } });
  return (
    <div class="ptools">
      <Show when={st()?.state === "connected"} fallback={<span class="pst">Check the server to list its tools.</span>}>
        <For each={(st() as { tools: { name: string; description: string }[] }).tools} fallback={<span class="pst">This server has no tools.</span>}>
          {(t) => (
            <div class="ptool">
              <span>
                {t.name}
                <small>{t.description}</small>
              </span>
              <div class="seg" role="group" aria-label={`approval for ${t.name}`}>
                <button aria-pressed={cfg(t.name).approval === "ask"} onClick={() => put(t.name, { approval: "ask" })}>
                  ask
                </button>
                <button aria-pressed={cfg(t.name).approval === "auto"} onClick={() => put(t.name, { approval: "auto" })}>
                  auto
                </button>
              </div>
              <button class="tg" role="switch" aria-checked={cfg(t.name).on} aria-label={`enable tool ${t.name}`} onClick={() => put(t.name, { on: !cfg(t.name).on })} />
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
    <Show when={st()} fallback={<span class="pst">not checked</span>}>
      <span class="pst" classList={{ ok: st()!.state === "connected", bad: st()!.state === "error", wait: st()!.state === "checking" }}>
        {st()!.state === "checking" ? "checking…" : st()!.state === "connected" ? `connected · ${(st() as { tools: unknown[] }).tools.length} tools` : "error"}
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
  onMount(() => {
    if (project()) void app.power.loadRepo(project()!);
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
      <p class="sub">MCP servers give the agent more tools. Anthropic models get them through the agent engine; other models through NovaCode's own MCP client. Each tool call follows the tool's approval; a switched-off tool is refused.</p>
      <Show when={repo()}>
        <div class="ptrust" role="group" aria-label="project MCP servers">
          <b>{folderName(project()!)}/.nova/mcp.json</b> {trusted() ? "is trusted." : "is not trusted. None of its servers starts until you trust it."}
          <Show when={repo()!.error}>
            <div class="perr">{repo()!.error}</div>
          </Show>
          <pre>{trustText("mcp", repo()!)}</pre>
          <div class="acts">
            <Show
              when={trusted()}
              fallback={
                <button class="btn pri" onClick={() => (app.power.trust(project()!, "mcp", true), toast("Trusted. Its servers start with the next message"))}>
                  trust these commands
                </button>
              }
            >
              <button class="btn" onClick={() => (app.power.trust(project()!, "mcp", false), toast("No longer trusted"))}>
                stop trusting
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
                    {m.type === "http" ? m.url : joinCommand(m.command, m.args)} · {m.project ? folderName(m.project) : "all projects"}
                    {m.secrets.length ? ` · ${m.secrets.length} secret${m.secrets.length === 1 ? "" : "s"} in the keychain` : ""}
                  </small>
                </span>
                <span>
                  <Status app={app} id={m.id} />
                </span>
                <span class="racts">
                  <button class="btn" onClick={() => void app.power.probe(m.id, app.power.specOf(m), root())}>
                    check
                  </button>
                  <button class="btn" aria-expanded={open() === m.id} onClick={() => setOpen(open() === m.id ? null : m.id)}>
                    tools
                  </button>
                  <button class="btn" onClick={() => setForm(form() === m.id ? null : m.id)}>
                    edit
                  </button>
                  <button
                    class="btn danger"
                    onClick={async () => {
                      for (const n of m.secrets) await envApi.secretDelete(`mcp-${m.id}`, n).catch(() => {});
                      app.power.setPower({ mcp: p().mcp.filter((x) => x.id !== m.id) });
                      toast("Server removed (its secrets too)");
                    }}
                  >
                    delete
                  </button>
                  <button class="tg" role="switch" aria-checked={m.enabled} aria-label={`enable ${m.name}`} onClick={() => app.power.setPower({ mcp: p().mcp.map((x) => (x.id === m.id ? { ...x, enabled: !x.enabled } : x)) })} />
                </span>
                <Show when={app.power.status()[m.id]?.state === "error"}>
                  <div class="perr">{(app.power.status()[m.id] as { error: string }).error}</div>
                </Show>
                <Show when={open() === m.id}>
                  <Tools app={app} id={m.id} tools={m.tools} set={(t) => setTools(m.id, t)} />
                </Show>
              </div>
              <Show when={form() === m.id}>
                <ServerForm app={app} server={m} onDone={() => setForm(null)} />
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
                <span>{trusted() ? <Status app={app} id={id} /> : <span class="pst wait">needs trust</span>}</span>
                <span class="racts">
                  <button class="btn" disabled={!trusted()} title={trusted() ? "" : "trust .nova/mcp.json first"} onClick={() => void app.power.probe(id, app.power.repoSpec(r), root())}>
                    check
                  </button>
                  <button class="btn" disabled={!trusted()} aria-expanded={open() === id} onClick={() => setOpen(open() === id ? null : id)}>
                    tools
                  </button>
                  <button class="tg" role="switch" aria-checked={repoState(r).enabled} aria-label={`enable ${r.name}`} onClick={() => setRepo(r, { enabled: !repoState(r).enabled })} />
                </span>
                <Show when={app.power.status()[id]?.state === "error"}>
                  <div class="perr">{(app.power.status()[id] as { error: string }).error}</div>
                </Show>
                <Show when={open() === id}>
                  <Tools app={app} id={id} tools={repoState(r).tools} set={(t) => setRepo(r, { tools: t })} />
                </Show>
              </div>
            );
          }}
        </For>
        <Show when={!mine().length && !repo()?.servers.length}>
          <div class="noresult">No MCP servers yet. Add one below, or put a .nova/mcp.json in the project.</div>
        </Show>
      </div>
      <Show when={form() === "new"} fallback={<div class="acts" style={{ "margin-top": "10px" }}><button class="btn" onClick={() => setForm("new")}>add server</button></div>}>
        <ServerForm app={app} onDone={() => setForm(null)} />
      </Show>
    </>
  );
}
