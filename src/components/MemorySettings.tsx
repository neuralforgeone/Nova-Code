// Settings › Memory: the switches, and the memories themselves (global and
// for the open project) to read, edit and delete. Memories live in the app
// data folder, never in the repo, and never hold secrets.

import { For, Show, createResource, createSignal, type JSX } from "solid-js";
import { MEMORY_TYPES, fileList, findSecret, format, oneLine, parse, shortTitle, slugName, type Memory, type MemoryType } from "../../sidecar/memfmt.ts";
import { envApi } from "../lib/agentapi";
import { folderName as basename } from "../lib/paths";
import { inTauri } from "../lib/platform";
import { toast } from "../lib/toast";
import { t } from "../lib/i18n";
import { errText } from "../lib/errtext";
import type { AppState } from "../state";

function MemoryCard(props: { m: Memory; project: string | null; /** File names in use. */ taken: string[]; onChange: () => void }): JSX.Element {
  const [edit, setEdit] = createSignal(false);
  const [armed, setArmed] = createSignal(false);
  const [name, setName] = createSignal(props.m.name);
  const [desc, setDesc] = createSignal(props.m.description);
  const [type, setType] = createSignal<MemoryType>(props.m.type);
  const [body, setBody] = createSignal(props.m.body);
  const [files, setFiles] = createSignal((props.m.files ?? []).join(", "));
  const [msg, setMsg] = createSignal("");
  const proj = () => (props.m.scope === "project" ? props.project : null);

  const save = async () => {
    const secret = findSecret(`${name()}\n${desc()}\n${body()}\n${files()}`);
    if (secret) return setMsg(t("Not saved: it looks like it contains {what}. Memories never hold secrets.", { what: t(secret) }));
    if (!name().trim()) return setMsg(t("A memory needs a name"));
    const file = oneLine(name()) === props.m.name ? props.m.file : `${slugName(name())}.md`;
    if (file !== props.m.file && props.taken.includes(file)) return setMsg(t("Another memory has this name"));
    // Global memories keep their files. For project memories an empty field removes them.
    const keep = props.m.scope === "project" ? fileList(files()) : (props.m.files ?? []);
    try {
      await envApi.memoryWrite(proj(), file, format({ name: name(), description: desc(), type: type(), body: body(), files: keep }));
      if (file !== props.m.file) await envApi.memoryDelete(proj(), props.m.file);
      setEdit(false);
      props.onChange();
    } catch (e) {
      setMsg(errText(e));
    }
  };

  return (
    <div class="memc">
      <Show
        when={edit()}
        fallback={
          <>
            <div class="memh">
              <b data-tip={props.m.name}>{shortTitle(props.m.name, props.m.body)}</b>
              <span class="envtype">{t(props.m.type)}</span>
              <span class="sp" />
              <button class="btn" onClick={() => setEdit(true)}>
                {t("edit")}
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
                  toast(t("Memory deleted"));
                  props.onChange();
                }}
              >
                {armed() ? t("click again to delete") : t("delete")}
              </button>
            </div>
            <Show when={props.m.files?.length}>
              <div class="memfiles">
                {t("files")} <span class="memfp">{props.m.files!.join(", ")}</span>
              </div>
            </Show>
            <div class="memb">{props.m.body || props.m.description}</div>
          </>
        }
      >
        <div class="envf memf">
          <span>{t("name")}</span>
          <input class="sin" value={name()} onInput={(e) => setName(e.currentTarget.value)} />
          <span>{t("type")}</span>
          <div class="seg">
            <For each={[...MEMORY_TYPES]}>
              {(mt) => (
                <button aria-pressed={type() === mt} onClick={() => setType(mt)}>
                  {t(mt)}
                </button>
              )}
            </For>
          </div>
          <span>{t("description")}</span>
          <input class="sin" value={desc()} onInput={(e) => setDesc(e.currentTarget.value)} />
          <Show when={props.m.scope === "project"}>
            <span>{t("files")}</span>
            <input class="sin" value={files()} placeholder="src/lib/a.ts, src/styles/*" onInput={(e) => setFiles(e.currentTarget.value)} />
          </Show>
          <span>{t("memory")}</span>
          <textarea value={body()} onInput={(e) => setBody(e.currentTarget.value)} />
          <div class="row3">
            <span class="stt err">{msg()}</span>
            <span style={{ display: "flex", gap: "6px" }}>
              <button class="btn" onClick={() => setEdit(false)}>
                {t("cancel")}
              </button>
              <button class="btn pri" onClick={() => void save()}>
                {t("save")}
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
      <h2>{t("Memory")}</h2>
      <p class="sub">
        {t(
          "What the agent remembers between sessions: who you are, how you like to work, and facts about a project that are not in the code. Stored on this computer in NovaCode's data folder, never in the repo. Anything that looks like a key, token or password is refused.",
        )}
      </p>
      <div class="sr2">
        <div>
          <div class="l">{t("Use memory")}</div>
          <div class="d">{t("Sessions load the memory index when they start. Off: no session reads or saves memories.")}</div>
        </div>
        <button class="tg" role="switch" aria-checked={mem().enabled} aria-label={t("use memory")} onClick={() => app.actions.setMemory({ ...mem(), enabled: !mem().enabled })} />
      </div>
      <div class="sr2">
        <div>
          <div class="l">{t("Let the agent save new memories")}</div>
          <div class="d">{t("Off: memory is read-only. You can still edit entries here.")}</div>
        </div>
        <button class="tg" role="switch" aria-checked={mem().write} aria-label={t("let the agent save new memories")} disabled={!mem().enabled} onClick={() => app.actions.setMemory({ ...mem(), write: !mem().write })} />
      </div>
      <Show when={project()}>
        <div class="sr2">
          <div>
            <div class="l">{t("This project ({project})", { project: basename(project()!) })}</div>
            <div class="d">{t("Overrides the master switch for {project}. A session can also turn memory off for itself from the + menu.", { project: basename(project()!) })}</div>
          </div>
          <div class="seg" role="group" aria-label={t("memory in this project")}>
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
                  {t(v)}
                </button>
              )}
            </For>
          </div>
        </div>
      </Show>
      <div class="sr2">
        <div>
          <div class="l">{t("Send the project map with messages")}</div>
          <div class="d">{t("Each message brings short descriptions of the project files that fit it, and the memories about them, so the agent needs less searching to find its way. The map is made on this computer without a model, and nothing is written into the project.")}</div>
          <Show when={project()}>
            <button
              class="mlk"
              onClick={() => {
                app.actions.closeSettings();
                app.map.open();
              }}
            >
              {t("open the map")}
            </button>
          </Show>
        </div>
        <button class="tg" role="switch" aria-checked={app.settings().agent.projectMap} aria-label={t("send the project map with messages")} onClick={() => app.setAgent({ ...app.settings().agent, projectMap: !app.settings().agent.projectMap })} />
      </div>
      <Show when={project()}>
        <h3 class="memgh">{t("Project memories · {project}", { project: basename(project()!) })}</h3>
        <For each={list()?.project ?? []} fallback={<div class="noresult">{t("No memories for this project yet. The agent saves them when you tell it something worth keeping, or use /remember.")}</div>}>
          {(m) => <MemoryCard m={m} project={project()} taken={list()!.project.map((x) => x.file)} onChange={() => void refetch()} />}
        </For>
      </Show>
      <h3 class="memgh">{t("Global memories")}</h3>
      <For each={list()?.global ?? []} fallback={<div class="noresult">{t("No global memories yet.")}</div>}>
        {(m) => <MemoryCard m={m} project={null} taken={list()!.global.map((x) => x.file)} onChange={() => void refetch()} />}
      </For>
    </>
  );
}
