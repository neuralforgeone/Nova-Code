// Settings › Agent, below approvals, effort and auto-compact: project and
// global instructions, the always / never allowed command lists, files outside
// the project in full auto, and the turn limit for session goals.

import { For, Show, createEffect, createSignal, onCleanup, type JSX } from "solid-js";
import { cleanList } from "../../sidecar/cmdlist.ts";
import { GOAL_TURNS, INSTRUCTION_MODES, type AgentSettings, type InstructionsMode } from "../lib/agentcfg";
import { t } from "../lib/i18n";
import type { AppState } from "../state";
import { Range } from "./Controls";

const MODE_LABEL: Record<InstructionsMode, string> = { load: "load NOVA.md, AGENTS.md and CLAUDE.md", ask: "ask once per project", ignore: "ignore" };

export function AgentExtras(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const agent = () => app.settings().agent;
  const set = (p: Partial<AgentSettings>) => app.setAgent({ ...agent(), ...p });
  const ins = () => agent().instructions;
  const project = () => app.projectRoot();
  // Read the open project's files, so its row can say what new sessions do.
  createEffect(() => {
    const p = project();
    if (p) void app.power.loadInstructions(p);
  });
  const files = () => (project() ? app.power.instr()[project()!] : null);
  const state = () => (project() ? app.power.instructionsNow(project()!) : null);

  // The global text saves as you type, a moment after the last key.
  const [draft, setDraft] = createSignal(ins().global);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    if (draft() !== ins().global) set({ instructions: { ...ins(), global: draft() } });
  };
  onCleanup(flush);

  return (
    <>
      <div class="sr2">
        <div>
          <div class="l">{t("Project instructions")}</div>
          <div class="d">{t("Instructions inside a repo can steer the agent. Load them only from projects you trust.")}</div>
        </div>
        <div class="seg" role="group" aria-label={t("project instructions")}>
          <For each={[...INSTRUCTION_MODES]}>
            {(m) => (
              <button aria-pressed={ins().mode === m} onClick={() => set({ instructions: { ...ins(), mode: m } })}>
                {t(MODE_LABEL[m])}
              </button>
            )}
          </For>
        </div>
      </div>
      <Show when={project() && files()}>
        <div class="sr2">
          <div>
            <div class="l">{t("This project")}</div>
            <div class="d">
              {state() === "load"
                ? t("New sessions load {files}.", { files: files()!.files.map((f) => f.name).join(` ${t("and")} `) })
                : state() === "skip"
                  ? t("New sessions open without {files}.", { files: files()!.files.map((f) => f.name).join(` ${t("and")} `) })
                  : t("New sessions ask before loading {files}.", { files: files()!.files.map((f) => f.name).join(` ${t("and")} `) })}
            </div>
          </div>
          <Show when={ins().mode === "ask"}>
            <Show
              when={state() === "load"}
              fallback={
                <button class="btn" onClick={() => app.power.trustInstructions(project()!, true)}>
                  {t("trust and load")}
                </button>
              }
            >
              <button class="btn" onClick={() => app.power.trustInstructions(project()!, false)}>
                {t("stop loading")}
              </button>
            </Show>
          </Show>
        </div>
      </Show>
      <div class="sr2" style={{ "grid-template-columns": "minmax(0,1fr)", gap: "8px" }}>
        <div>
          <div class="l">{t("Global instructions")}</div>
          <div class="d">{t("Added to every session in every project.")}</div>
        </div>
        <textarea
          class="sin"
          rows={4}
          aria-label={t("global instructions")}
          placeholder={t("e.g. Answer in short sentences. Prefer small commits.")}
          value={draft()}
          onInput={(e) => {
            setDraft(e.currentTarget.value);
            clearTimeout(timer);
            timer = setTimeout(flush, 500);
          }}
          onBlur={flush}
        />
      </div>
      <CmdList
        label={t("Always allowed commands")}
        desc={t("Run without asking in every project.")}
        hint={t("A command runs without asking when each part of it starts with one of these, e.g. cargo test.")}
        placeholder="cargo test"
        items={agent().commands.allow}
        onChange={(allow) => set({ commands: { ...agent().commands, allow } })}
      />
      <CmdList
        label={t("Never allowed commands")}
        desc={t("Blocked even in full auto.")}
        hint={t("Matched anywhere in a command, also inside chains like a && b or a | b. The agent is told why.")}
        placeholder="git push --force"
        items={agent().commands.deny}
        onChange={(deny) => set({ commands: { ...agent().commands, deny } })}
      />
      <div class="sr2">
        <div>
          <div class="l">{t("Files outside the project in full auto")}</div>
          <div class="d">{t("In full auto, the agent can read and change files anywhere on this computer, not only in the project folder. Claude models only; other providers keep to the project folder. Role limits and never allowed commands still apply.")}</div>
        </div>
        <button class="tg" role="switch" aria-checked={agent().outsideFolder} aria-label={t("files outside the project in full auto")} onClick={() => set({ outsideFolder: !agent().outsideFolder })} />
      </div>
      <div class="sr2">
        <div>
          <div class="l">{t("Turn limit for session goals")}</div>
          <div class="d">{t("A new goal stops after this many turns if it is not met. You can change it per goal.")}</div>
        </div>
        <div class="rng">
          <Range aria-label={t("turn limit for session goals")} min={5} max={50} step={5} value={agent().goalLimit} onChange={(v) => set({ goalLimit: Math.min(GOAL_TURNS.max, Math.max(GOAL_TURNS.min, v)) })} />
          <span>{t("{n} turns", { n: agent().goalLimit })}</span>
        </div>
      </div>
    </>
  );
}

function CmdList(props: { label: string; desc: string; hint: string; placeholder: string; items: string[]; onChange: (v: string[]) => void }): JSX.Element {
  const [text, setText] = createSignal("");
  const [msg, setMsg] = createSignal("");
  let input!: HTMLInputElement;
  const add = () => {
    const v = text().trim().replace(/\s+/g, " ");
    if (!v) {
      setMsg(t("Type a command first"));
      return input.focus();
    }
    if (props.items.includes(v)) {
      setMsg(t("Already in the list"));
      return input.focus();
    }
    props.onChange(cleanList([...props.items, v]));
    setText("");
    setMsg("");
    input.focus();
  };
  return (
    <div class="sr2" style={{ "grid-template-columns": "minmax(0,1fr)", gap: "8px" }}>
      <div>
        <div class="l">{props.label}</div>
        <div class="d">
          {props.desc} {props.hint}
        </div>
      </div>
      <Show when={props.items.length} fallback={<div class="noresult">{t("None yet.")}</div>}>
        <div class="sitelist" role="list" aria-label={props.label}>
          <For each={props.items}>
            {(c) => (
              <div class="siterow" role="listitem">
                <code class="so">{c}</code>
                <button class="btn" aria-label={t("remove {x}", { x: c })} onClick={() => props.onChange(props.items.filter((x) => x !== c))}>
                  {t("remove")}
                </button>
              </div>
            )}
          </For>
        </div>
      </Show>
      <div style={{ display: "flex", gap: "8px", "max-width": "880px" }}>
        <input
          ref={input}
          class="sin"
          style={{ flex: "1" }}
          aria-label={t("new command for {list}", { list: props.label })}
          placeholder={props.placeholder}
          value={text()}
          onInput={(e) => {
            setText(e.currentTarget.value);
            setMsg("");
          }}
          onKeyDown={(e) => e.key === "Enter" && add()}
          spellcheck={false}
        />
        <button class="btn" onClick={add}>
          {t("add")}
        </button>
      </div>
      <Show when={msg()}>
        <div class="d" role="status">
          {msg()}
        </div>
      </Show>
    </div>
  );
}
