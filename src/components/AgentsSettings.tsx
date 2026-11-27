// Settings › Agents: the roles the composer's "Agent ▾" picks. Each role has a
// system prompt addition, default model, effort and approvals, the tools it
// may use and whether it can start subagents. Built-in roles can be edited,
// custom ones added. "This project" saves an override for the open project.
// Plan and Review limits are enforced by NovaCode, not only by the prompt.

import { For, Show, createSignal, type JSX } from "solid-js";
import { APPROVALS, EFFORTS, type Approvals, type Effort, type RoleTools } from "../../sidecar/protocol.ts";
import type { ModelRef } from "../lib/agentcfg";
import { LOCKED, effectiveRole, newCfgId, type RoleCfg, type RoleOverride } from "../lib/powercfg";
import { folderName } from "../lib/paths";
import { toast } from "../lib/toast";
import type { AppState } from "../state";

export function modelOptions(app: AppState): { ref: ModelRef; label: string }[] {
  return app.settings().agent.providers.flatMap((p) => p.models.filter((m) => m.on).map((m) => ({ ref: { provider: p.id, id: m.id }, label: `${p.name} · ${m.name}` })));
}
const refKey = (r: ModelRef | null | undefined) => (r ? `${r.provider}|${r.id}` : "");

function toolsText(r: RoleCfg): string {
  const t = r.tools;
  const can = [t.read && "read", t.edit && "edit", t.shell && "shell", t.browser && "browser", t.mcp === "all" ? "all MCP" : t.mcp.length ? `MCP: ${t.mcp.join(", ")}` : ""].filter(Boolean);
  return `${can.join(", ") || "no tools"}${r.subagents ? " · subagents" : ""}${r.comments ? " · comments" : ""}`;
}

function RoleForm(props: { app: AppState; role: RoleCfg; project: string | null; onDone: () => void }): JSX.Element {
  const app = props.app;
  const p = () => app.power.power();
  const r = props.role;
  const ov = (): RoleOverride => (props.project ? (p().roleProjects[props.project]?.[r.id] ?? {}) : {});
  const base = props.project ? effectiveRole(p(), r.id, props.project) : r;
  const [name, setName] = createSignal(r.name);
  const [desc, setDesc] = createSignal(r.desc);
  const [prompt, setPrompt] = createSignal(props.project ? (ov().prompt ?? "") : r.prompt);
  const [model, setModel] = createSignal(refKey(base.model));
  const [effort, setEffort] = createSignal<string>(base.effort ?? "");
  const [appr, setAppr] = createSignal<string>(base.approvals ?? "");
  const [tools, setTools] = createSignal<RoleTools>({ ...base.tools });
  const [sub, setSub] = createSignal(base.subagents);
  const [comments, setComments] = createSignal(base.comments);
  const lock = LOCKED[r.id];
  const servers = () => [...p().mcp.map((m) => ({ id: m.id, name: m.name }))];
  const models = modelOptions(app);
  const pick = (k: string) => models.find((m) => refKey(m.ref) === k)?.ref ?? null;
  const tg = (k: keyof Omit<RoleTools, "mcp">) => (
    <label class="rtool">
      <button class="tg" role="switch" aria-checked={tools()[k]} aria-label={`${r.name} may use ${k}`} disabled={!!lock && (k === "edit" || k === "shell")} onClick={() => setTools({ ...tools(), [k]: !tools()[k] })} />
      {k}
    </label>
  );

  const save = () => {
    const cur = p();
    if (props.project) {
      const o: RoleOverride = { prompt: prompt().trim() || undefined, model: pick(model()), effort: (effort() || null) as Effort | null, approvals: (appr() || null) as Approvals | null, tools: tools(), subagents: sub() };
      app.power.setPower({ roleProjects: { ...cur.roleProjects, [props.project]: { ...(cur.roleProjects[props.project] ?? {}), [r.id]: o } } });
      toast(`${r.name} saved for ${folderName(props.project)}`);
    } else {
      if (!name().trim()) return toast("A role needs a name");
      const next: RoleCfg = { ...r, name: name().trim(), desc: desc().trim(), prompt: prompt(), model: pick(model()), effort: (effort() || null) as Effort | null, approvals: (appr() || null) as Approvals | null, tools: tools(), subagents: sub(), comments: comments() };
      app.power.setPower({ roles: cur.roles.map((x) => (x.id === r.id ? next : x)) });
      toast(`${next.name} saved`);
    }
    props.onDone();
  };

  return (
    <div class="agf envf">
      <Show when={!props.project}>
        <span>name</span>
        <input class="sin" value={name()} aria-label="role name" onInput={(e) => setName(e.currentTarget.value)} disabled={r.builtin} />
        <span>description</span>
        <input class="sin" value={desc()} aria-label="role description" onInput={(e) => setDesc(e.currentTarget.value)} />
      </Show>
      <span>{props.project ? "prompt addition for this project" : "system prompt addition"}</span>
      <textarea class="sin" rows={4} aria-label="system prompt addition" value={prompt()} onInput={(e) => setPrompt(e.currentTarget.value)} placeholder={props.project ? "Added after the role's own prompt in this project" : "What this role should do and how"} />
      <span>default model</span>
      <select class="sin" aria-label="default model" value={model()} onChange={(e) => setModel(e.currentTarget.value)}>
        <option value="">the session's model</option>
        <For each={models}>{(m) => <option value={refKey(m.ref)}>{m.label}</option>}</For>
      </select>
      <span>effort</span>
      <select class="sin" aria-label="default effort" value={effort()} onChange={(e) => setEffort(e.currentTarget.value)}>
        <option value="">the app's effort</option>
        <For each={[...EFFORTS]}>{(x) => <option value={x}>{x}</option>}</For>
      </select>
      <span>approvals</span>
      <select class="sin" aria-label="default approvals" value={appr()} onChange={(e) => setAppr(e.currentTarget.value)}>
        <option value="">the app's approvals</option>
        <For each={[...APPROVALS]}>{(x) => <option value={x}>{x}</option>}</For>
      </select>
      <span>allowed tools</span>
      <div class="rtools">
        {tg("read")}
        {tg("edit")}
        {tg("shell")}
        {tg("browser")}
        <Show when={lock}>
          <div class="d lockd">{lock}</div>
        </Show>
      </div>
      <span>MCP servers</span>
      <div class="rtools">
        <label class="rtool">
          <input type="radio" name={`mcp-${r.id}`} checked={tools().mcp === "all"} onChange={() => setTools({ ...tools(), mcp: "all" })} /> all enabled
        </label>
        <label class="rtool">
          <input type="radio" name={`mcp-${r.id}`} checked={tools().mcp !== "all"} onChange={() => setTools({ ...tools(), mcp: [] })} /> only these
        </label>
        <Show when={tools().mcp !== "all"}>
          <For each={servers()} fallback={<span class="d">no servers yet (Settings › MCP)</span>}>
            {(s) => (
              <label class="rtool">
                <input
                  type="checkbox"
                  checked={(tools().mcp as string[]).includes(s.id)}
                  onChange={(e) => {
                    const cur = tools().mcp as string[];
                    setTools({ ...tools(), mcp: e.currentTarget.checked ? [...cur, s.id] : cur.filter((x) => x !== s.id) });
                  }}
                />
                {s.name}
              </label>
            )}
          </For>
        </Show>
      </div>
      <span>subagents</span>
      <div class="rtools">
        <label class="rtool">
          <button class="tg" role="switch" aria-checked={sub()} aria-label={`${r.name} may start subagents`} onClick={() => setSub(!sub())} />
          may start subagents <span class="d">(Anthropic models; NovaCode's own loop has none)</span>
        </label>
        <Show when={!props.project && !r.builtin}>
          <label class="rtool">
            <button class="tg" role="switch" aria-checked={comments()} aria-label={`${r.name} comments on the diff`} onClick={() => setComments(!comments())} />
            comments on the diff
          </label>
        </Show>
      </div>
      <span />
      <div class="acts">
        <button class="btn pri" onClick={save}>
          save
        </button>
        <button class="btn" onClick={props.onDone}>
          cancel
        </button>
        <Show when={props.project && p().roleProjects[props.project!]?.[r.id]}>
          <button
            class="btn"
            onClick={() => {
              const cur = p();
              const o = { ...(cur.roleProjects[props.project!] ?? {}) };
              delete o[r.id];
              app.power.setPower({ roleProjects: { ...cur.roleProjects, [props.project!]: o } });
              toast("Back to the role's own settings in this project");
              props.onDone();
            }}
          >
            reset for this project
          </button>
        </Show>
      </div>
    </div>
  );
}

export function AgentsSettings(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const p = () => app.power.power();
  const [scope, setScope] = createSignal<"all" | "project">("all");
  const [open, setOpen] = createSignal<string | null>(null);
  const project = () => (scope() === "project" ? app.projectRoot() : null);
  const shown = (r: RoleCfg) => (project() ? effectiveRole(p(), r.id, project()!) : r);
  const defaults = (r: RoleCfg) => `model ${r.model ? app.modelName(r.model) : "default"} · effort ${r.effort ?? "default"} · ${r.approvals ?? "default"} approvals`;

  const add = () => {
    const cur = p();
    const build = cur.roles.find((r) => r.id === "build")!;
    const id = newCfgId("custom", cur.roles);
    const role: RoleCfg = { ...build, id, name: "New role", desc: "", prompt: "", builtin: false, tools: { ...build.tools }, comments: false };
    app.power.setPower({ roles: [...cur.roles, role] });
    setScope("all");
    setOpen(id);
  };

  return (
    <>
      <h2>Agents</h2>
      <p class="sub">Roles for the composer's Agent menu. Plan and Review limits are enforced in NovaCode's approval layer: a refused call shows in the thread, whatever the approval mode.</p>
      <div class="sr2">
        <div>
          <div class="l">Default role</div>
          <div class="d">New sessions start in this role. Switch any time from Agent ▾ in the composer.</div>
        </div>
        <select class="sin" aria-label="default role" value={p().defaultRole} onChange={(e) => app.power.setPower({ defaultRole: e.currentTarget.value })}>
          <For each={p().roles}>{(r) => <option value={r.id}>{r.name}</option>}</For>
        </select>
      </div>
      <div class="sr2">
        <div>
          <div class="l">Settings for</div>
          <div class="d">{scope() === "project" ? `Overrides saved for ${folderName(app.projectRoot() ?? "")} only.` : "Every project, unless a project overrides a role."}</div>
        </div>
        <div class="seg" role="group" aria-label="scope">
          <button aria-pressed={scope() === "all"} onClick={() => (setScope("all"), setOpen(null))}>
            all projects
          </button>
          <button aria-pressed={scope() === "project"} disabled={!app.projectRoot()} title={app.projectRoot() ? "" : "open a folder first"} onClick={() => (setScope("project"), setOpen(null))}>
            this project
          </button>
        </div>
      </div>
      <div class="tbl">
        <For each={p().roles}>
          {(r) => (
            <>
              <div class="tr2 rolerow">
                <span class="a1">
                  {shown(r).name}
                  {p().defaultRole === r.id ? <span class="tag2">default</span> : null}
                  {project() && p().roleProjects[project()!]?.[r.id] ? <span class="tag2">this project</span> : null}
                  <small>{r.desc || "custom role"}</small>
                </span>
                <span class="rmeta">
                  {defaults(shown(r))}
                  <br />
                  {toolsText(shown(r))}
                </span>
                <span class="racts">
                  <button class="btn" aria-expanded={open() === r.id} onClick={() => setOpen(open() === r.id ? null : r.id)}>
                    edit
                  </button>
                  <Show when={!project()}>
                    <button
                      class="btn"
                      onClick={() => {
                        const cur = p();
                        const id = newCfgId(`${r.id}-copy`, cur.roles);
                        app.power.setPower({ roles: [...cur.roles, { ...r, id, name: `${r.name} copy`, builtin: false, tools: { ...r.tools } }] });
                        toast(`${r.name} duplicated`);
                      }}
                    >
                      duplicate
                    </button>
                  </Show>
                  <Show when={!r.builtin && !project()}>
                    <button
                      class="btn danger"
                      onClick={() => {
                        const cur = p();
                        app.power.setPower({ roles: cur.roles.filter((x) => x.id !== r.id), defaultRole: cur.defaultRole === r.id ? "build" : cur.defaultRole });
                        toast("Role deleted");
                      }}
                    >
                      delete
                    </button>
                  </Show>
                </span>
              </div>
              <Show when={open() === r.id}>
                <RoleForm app={app} role={r} project={project()} onDone={() => setOpen(null)} />
              </Show>
            </>
          )}
        </For>
      </div>
      <div class="acts" style={{ "margin-top": "10px" }}>
        <button class="btn" onClick={add}>
          add role
        </button>
      </div>
    </>
  );
}
