// Settings › Memory: the switches, and the memories themselves (global and
// for the open project) to read, edit and delete. Memories live in the app
// data folder, never in the repo, and never hold secrets.

import { For, Show, createResource, createSignal, type JSX } from "solid-js";
import { MEMORY_TYPES, findSecret, format, parse, shortTitle, slugName, type Memory, type MemoryType } from "../../sidecar/memfmt.ts";
import { envApi } from "../lib/agentapi";
import { folderName as basename } from "../lib/paths";
import { inTauri } from "../lib/platform";
import { toast } from "../lib/toast";
import type { AppState } from "../state";

function MemoryCard(props: { m: Memory; project: string | null; onChange: () => void }): JSX.Element {
  const [edit, setEdit] = createSignal(false);
  const [armed, setArmed] = createSignal(false);
  const [name, setName] = createSignal(props.m.name);
  const [desc, setDesc] = createSignal(props.m.description);
  const [type, setType] = createSignal<MemoryType>(props.m.type);
  const [body, setBody] = createSignal(props.m.body);
  const [msg, setMsg] = createSignal("");
  const proj = () => (props.m.scope === "project" ? props.project : null);

  const save = async () => {
    const secret = findSecret(`${name()}\n${desc()}\n${body()}`);
    if (secret) return setMsg(`Not saved: it looks like it contains ${secret}. Memories never hold secrets.`);
    if (!name().trim()) return setMsg("A memory needs a name");
    const file = `${slugName(name())}.md`;
    try {
      await envApi.memoryWrite(proj(), file, format({ name: name(), description: desc(), type: type(), body: body() }));
      if (file !== props.m.file) await envApi.memoryDelete(proj(), props.m.file);
      setEdit(false);
      props.onChange();
    } catch (e) {
      setMsg(String(e instanceof Error ? e.message : e));
    }
  };

  return (
    <div class="memc">
      <Show
        when={edit()}
        fallback={
          <>
            <div class="memh">
              <b title={props.m.name}>{shortTitle(props.m.name, props.m.body)}</b>
              <span class="envtype">{props.m.type}</span>
              <span class="sp" />
              <button class="btn" onClick={() => setEdit(true)}>
                edit
              </button>
              <button
                class="btn danger"
                classList={{ arm: armed() }}
                onClick={async () => {
                  if (!armed()) {
                    setArmed(true);
                    setTimeout(() => setArmed(false), 3000);
                    return;
                  }
                  await envApi.memoryDelete(proj(), props.m.file).catch(() => {});
                  toast("Memory deleted");
                  props.onChange();
                }}
              >
                {armed() ? "click again to delete" : "delete"}
              </button>
            </div>
            <div class="memb">{props.m.body || props.m.description}</div>
          </>
        }
      >
        <div class="envf memf">
          <span>name</span>
          <input class="sin" value={name()} onInput={(e) => setName(e.currentTarget.value)} />
          <span>type</span>
          <div class="seg">
            <For each={[...MEMORY_TYPES]}>
              {(t) => (
                <button aria-pressed={type() === t} onClick={() => setType(t)}>
                  {t}
                </button>
              )}
            </For>
          </div>
          <span>description</span>
          <input class="sin" value={desc()} onInput={(e) => setDesc(e.currentTarget.value)} />
          <span>memory</span>
          <textarea value={body()} onInput={(e) => setBody(e.currentTarget.value)} />
          <div class="row3">
            <span class="stt err">{msg()}</span>
            <span style={{ display: "flex", gap: "6px" }}>
              <button class="btn" onClick={() => setEdit(false)}>
                cancel
              </button>
              <button class="btn pri" onClick={() => void save()}>
                save
              </button>
            </span>
          </div>
        </div>
      </Show>
    </div>
  );
}

export function MemorySettings(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const mem = () => app.settings().agent.memory;
  const project = () => app.projectRoot();
  const load = async (): Promise<{ project: Memory[]; global: Memory[] }> => {
    if (!inTauri()) return { project: [], global: [] };
    const read = async (p: string | null, scope: "project" | "global") =>
      (await envApi.memoryList(p).catch(() => [])).map((f) => parse(f.file, f.text, scope)).filter((m): m is Memory => !!m);
    return { project: project() ? await read(project(), "project") : [], global: await read(null, "global") };
  };
  const [list, { refetch }] = createResource(() => project() ?? "", load);
  const projState = () => (project() ? (mem().projects[project()!] ?? "inherit") : "inherit");

  return (
    <>
      <h2>Memory</h2>
      <p class="sub">
        What the agent remembers between sessions: who you are, how you like to work, and facts about a project that are not in the code. Stored on this computer in NovaCode's
        data folder, never in the repo. Anything that looks like a key, token or password is refused.
      </p>
      <div class="sr2">
        <div>
          <div class="l">Use memory</div>
          <div class="d">Sessions load the memory index when they start. Off: no session reads or saves memories.</div>
        </div>
        <button class="tg" role="switch" aria-checked={mem().enabled} aria-label="use memory" onClick={() => app.actions.setMemory({ ...mem(), enabled: !mem().enabled })} />
      </div>
      <div class="sr2">
        <div>
          <div class="l">Let the agent save new memories</div>
          <div class="d">Off: memory is read-only. You can still edit entries here.</div>
        </div>
        <button class="tg" role="switch" aria-checked={mem().write} aria-label="let the agent save new memories" disabled={!mem().enabled} onClick={() => app.actions.setMemory({ ...mem(), write: !mem().write })} />
      </div>
      <Show when={project()}>
        <div class="sr2">
          <div>
            <div class="l">This project ({basename(project()!)})</div>
            <div class="d">Overrides the master switch for {basename(project()!)}. A session can also turn memory off for itself from the + menu.</div>
          </div>
          <div class="seg" role="group" aria-label="memory in this project">
            <For each={["inherit", "on", "off"] as const}>
              {(v) => (
                <button
                  aria-pressed={projState() === v}
                  onClick={() => {
                    const projects = { ...mem().projects };
                    if (v === "inherit") delete projects[project()!];
                    else projects[project()!] = v;
                    app.actions.setMemory({ ...mem(), projects });
                  }}
                >
                  {v}
                </button>
              )}
            </For>
          </div>
        </div>
      </Show>
      <Show when={project()}>
        <h3 class="memgh">Project memories · {basename(project()!)}</h3>
        <For each={list()?.project ?? []} fallback={<div class="noresult">No memories for this project yet. The agent saves them when you tell it something worth keeping, or use /remember.</div>}>
          {(m) => <MemoryCard m={m} project={project()} onChange={() => void refetch()} />}
        </For>
      </Show>
      <h3 class="memgh">Global memories</h3>
      <For each={list()?.global ?? []} fallback={<div class="noresult">No global memories yet.</div>}>
        {(m) => <MemoryCard m={m} project={null} onChange={() => void refetch()} />}
      </For>
    </>
  );
}
