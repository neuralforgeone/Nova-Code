// Settings › Agents: the roles the composer's "Agent ▾" picks. Built-in roles can be
// edited, custom ones added; "This project" saves an override for the open project.
// Plan and Review limits are enforced by NovaCode, not only by the prompt.

import { For, Show, createSignal, type JSX } from "solid-js";
import { APPROVALS, EFFORTS, type Approvals, type Effort, type RoleTools } from "../../sidecar/protocol.ts";
import { offered, type ModelRef } from "../lib/agentcfg";
import { LOCKED, effectiveRole, newCfgId, roleProjectsWithout, type RoleCfg, type RoleOverride } from "../lib/powercfg";
import { folderName } from "../lib/paths";
import { toast } from "../lib/toast";
import { t } from "../lib/i18n";
import type { AppState } from "../state";
import { providerModel } from "../lib/labels";
import { Select } from "./Select";

export function modelOptions(app: AppState): { ref: ModelRef; label: string }[] {
  return app.settings().agent.providers.flatMap((p) => p.models.filter(offered).map((m) => ({ ref: { provider: p.id, id: m.id }, label: providerModel(p.name, m.name) })));
}
const refKey = (r: ModelRef | null | undefined) => (r ? `${r.provider}|${r.id}` : "");

/** A built-in role's name and line in the UI language; a user's own role as typed. */
export const roleName = (r: RoleCfg) => (r.builtin ? t(r.name) : r.name);
export const roleDesc = (r: RoleCfg) => (r.desc ? t(r.desc) : "");

function toolsText(r: RoleCfg): string {
  const tl = r.tools;
  const can = [
    tl.read && t("read"),
    tl.edit && t("edit"),
    tl.shell && t("shell"),
    tl.browser && t("browser"),
    tl.mcp === "all" ? t("all MCP") : tl.mcp.length ? t("MCP: {servers}", { servers: tl.mcp.join(", ") }) : "",
  ].filter(Boolean);
  return `${can.join(", ") || t("no tools")}${r.subagents ? ` · ${t("subagents")}` : ""}${r.comments ? ` · ${t("comments")}` : ""}`;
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
      <button class="tg" role="switch" aria-checked={tools()[k]} aria-label={t("{role} may use {tool}", { role: roleName(r), tool: t(k) })} disabled={!!lock && (k === "edit" || k === "shell")} onClick={() => setTools({ ...tools(), [k]: !tools()[k] })} />
      {t(k)}
    </label>
  );

  const save = () => {
    const cur = p();
    if (props.project) {
      const o: RoleOverride = { prompt: prompt().trim() || undefined, model: pick(model()), effort: (effort() || null) as Effort | null, approvals: (appr() || null) as Approvals | null, tools: tools(), subagents: sub() };
      app.power.setPower({ roleProjects: { ...cur.roleProjects, [props.project]: { ...(cur.roleProjects[props.project] ?? {}), [r.id]: o } } });
      toast(t("{role} saved for {project}", { role: roleName(r), project: folderName(props.project) }));
    } else {
      if (!name().trim()) return toast(t("A role needs a name"));
      const next: RoleCfg = { ...r, name: name().trim(), desc: desc().trim(), prompt: prompt(), model: pick(model()), effort: (effort() || null) as Effort | null, approvals: (appr() || null) as Approvals | null, tools: tools(), subagents: sub(), comments: comments() };
      app.power.setPower({ roles: cur.roles.map((x) => (x.id === r.id ? next : x)) });
      toast(t("{role} saved", { role: roleName(next) }));
    }
    props.onDone();
  };

  return (
    <div class="agf envf">
      <Show when={!props.project}>
        <span>{t("name")}</span>
        <input class="sin" value={r.builtin ? t(name()) : name()} aria-label={t("role name")} onInput={(e) => setName(e.currentTarget.value)} disabled={r.builtin} />
        <span>{t("description")}</span>
        <input class="sin" value={desc()} aria-label={t("role description")} onInput={(e) => setDesc(e.currentTarget.value)} />
      </Show>
      <span>{props.project ? t("prompt addition for this project") : t("system prompt addition")}</span>
      <textarea class="sin" rows={4} aria-label={t("system prompt addition")} value={prompt()} onInput={(e) => setPrompt(e.currentTarget.value)} placeholder={props.project ? t("Added after the role's own prompt in this project") : t("What this role should do and how")} />
      <span>{t("default model")}</span>
      <Select aria-label={t("default model")} value={model()} onChange={setModel} options={[{ value: "", label: t("the session's model") }, ...models.map((m) => ({ value: refKey(m.ref), label: m.label }))]} />
      <span>{t("effort")}</span>
      <Select aria-label={t("default effort")} value={effort()} onChange={setEffort} options={[{ value: "", label: t("the app's effort") }, ...EFFORTS.map((x) => ({ value: x, label: t(x) }))]} />
      <span>{t("approvals")}</span>
      <Select aria-label={t("default approvals")} value={appr()} onChange={setAppr} options={[{ value: "", label: t("the app's approvals") }, ...APPROVALS.map((x) => ({ value: x, label: t(x) }))]} />
      <span>{t("allowed tools")}</span>
      <div class="rtools">
        {tg("read")}
        {tg("edit")}
        {tg("shell")}
        {tg("browser")}
        <Show when={lock}>
          <div class="d lockd">{t(lock!)}</div>
        </Show>
      </div>
      <span>{t("MCP servers")}</span>
      <div class="rtools">
        <label class="rtool">
          <input type="radio" name={`mcp-${r.id}`} checked={tools().mcp === "all"} onChange={() => setTools({ ...tools(), mcp: "all" })} /> {t("all enabled")}
        </label>
        <label class="rtool">
          <input type="radio" name={`mcp-${r.id}`} checked={tools().mcp !== "all"} onChange={() => setTools({ ...tools(), mcp: [] })} /> {t("only these")}
        </label>
        <Show when={tools().mcp !== "all"}>
          <For each={servers()} fallback={<span class="d">{t("no servers yet (Settings › MCP)")}</span>}>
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
      <span>{t("subagents")}</span>
      <div class="rtools">
        <label class="rtool">
          <button class="tg" role="switch" aria-checked={sub()} aria-label={t("{role} may start subagents", { role: roleName(r) })} onClick={() => setSub(!sub())} />
          {t("may start subagents")} <span class="d">{t("(Anthropic models; NovaCode's own loop has none)")}</span>
        </label>
        <Show when={!props.project && !r.builtin}>
          <label class="rtool">
            <button class="tg" role="switch" aria-checked={comments()} aria-label={t("{role} comments on the diff", { role: roleName(r) })} onClick={() => setComments(!comments())} />
            {t("comments on the diff")}
          </label>
        </Show>
      </div>
      <span />
      <div class="acts">
        <button class="btn pri" onClick={save}>
          {t("save")}
        </button>
        <button class="btn" onClick={props.onDone}>
          {t("cancel")}
        </button>
        <Show when={props.project && p().roleProjects[props.project!]?.[r.id]}>
          <button
            class="btn"
            onClick={() => {
              const cur = p();
              const o = { ...(cur.roleProjects[props.project!] ?? {}) };
              delete o[r.id];
              app.power.setPower({ roleProjects: { ...cur.roleProjects, [props.project!]: o } });
              toast(t("Back to the role's own settings in this project"));
              props.onDone();
            }}
          >
            {t("reset for this project")}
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
  const defaults = (r: RoleCfg) =>
    t("model {model} · effort {effort} · {approvals} approvals", {
      model: r.model ? app.modelName(r.model) : t("default"),
      effort: t(r.effort ?? "default"),
      approvals: t(r.approvals ?? "default"),
    });

  const add = () => {
    const cur = p();
    const build = cur.roles.find((r) => r.id === "build")!;
    const id = newCfgId("custom", cur.roles);
    const role: RoleCfg = { ...build, id, name: t("New role"), desc: "", prompt: "", builtin: false, tools: { ...build.tools }, comments: false };
    app.power.setPower({ roles: [...cur.roles, role] });
    setScope("all");
    setOpen(id);
  };

  return (
    <>
      <h2>{t("Agents")}</h2>
      <p class="sub">{t("Roles for the composer's Agent menu. Plan and Review limits are enforced in NovaCode's approval layer: a refused call shows in the thread, whatever the approval mode.")}</p>
      <div class="sr2">
        <div>
          <div class="l">{t("Default role")}</div>
          <div class="d">{t("New sessions start in this role. Switch any time from Agent ▾ in the composer.")}</div>
        </div>
        <Select aria-label={t("default role")} value={p().defaultRole} onChange={(v) => app.power.setPower({ defaultRole: v })} options={p().roles.map((r) => ({ value: r.id, label: roleName(r) }))} />
      </div>
      <div class="sr2">
        <div>
          <div class="l">{t("Settings for")}</div>
          <div class="d">{scope() === "project" ? t("Overrides saved for {project} only.", { project: folderName(app.projectRoot() ?? "") }) : t("Every project, unless a project overrides a role.")}</div>
        </div>
        <div class="seg" role="group" aria-label={t("scope")}>
          <button aria-pressed={scope() === "all"} onClick={() => (setScope("all"), setOpen(null))}>
            {t("all projects")}
          </button>
          <button aria-pressed={scope() === "project"} disabled={!app.projectRoot()} data-tip={app.projectRoot() ? "" : t("open a folder first")} onClick={() => (setScope("project"), setOpen(null))}>
            {t("this project")}
          </button>
        </div>
      </div>
      <div class="tbl">
        <For each={p().roles}>
          {(r) => (
            <>
              <div class="tr2 rolerow">
                <span class="a1">
                  {roleName(shown(r))}
                  {p().defaultRole === r.id ? <span class="tag2">{t("default")}</span> : null}
                  {project() && p().roleProjects[project()!]?.[r.id] ? <span class="tag2">{t("this project")}</span> : null}
                  <small>{roleDesc(r) || t("custom role")}</small>
                </span>
                <span class="rmeta">
                  {defaults(shown(r))}
                  <br />
                  {toolsText(shown(r))}
                </span>
                <span class="racts">
                  <button class="btn" aria-expanded={open() === r.id} onClick={() => setOpen(open() === r.id ? null : r.id)}>
                    {t("edit")}
                  </button>
                  <Show when={!project()}>
                    <button
                      class="btn"
                      onClick={() => {
                        const cur = p();
                        const id = newCfgId(`${r.id}-copy`, cur.roles);
                        app.power.setPower({ roles: [...cur.roles, { ...r, id, name: t("{role} copy", { role: roleName(r) }), desc: roleDesc(r), builtin: false, tools: { ...r.tools } }] });
                        toast(t("{role} duplicated", { role: roleName(r) }));
                      }}
                    >
                      {t("duplicate")}
                    </button>
                  </Show>
                  <Show when={!r.builtin && !project()}>
                    <button
                      class="btn danger"
                      onClick={() => {
                        const cur = p();
                        app.power.setPower({ roles: cur.roles.filter((x) => x.id !== r.id), roleProjects: roleProjectsWithout(cur.roleProjects, r.id), defaultRole: cur.defaultRole === r.id ? "build" : cur.defaultRole });
                        toast(t("Role deleted"));
                      }}
                    >
                      {t("delete")}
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
          {t("add role")}
        </button>
      </div>
    </>
  );
}
