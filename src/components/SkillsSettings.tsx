// Settings › Skills: folders with a SKILL.md, global (NovaCode's app data) or per
// project (.nova/skills). No remote catalog and no downloads. The agent sees enabled
// skills' names and descriptions and loads one with load_skill.

import { For, Show, createSignal, onMount, type JSX } from "solid-js";
import type { SkillInfo } from "../lib/power";
import { toast } from "../lib/toast";
import { t } from "../lib/i18n";
import { errText } from "../lib/errtext";
import type { AppState } from "../state";

export function SkillsSettings(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const [q, setQ] = createSignal("");
  const [src, setSrc] = createSignal<"all" | "project" | "global">("all");
  const [view, setView] = createSignal<{ dir: string; text: string } | null>(null);
  const [dir, setDir] = createSignal("");
  const project = () => app.projectRoot();
  const list = () => app.power.skills()[project() ?? ""] ?? [];
  const off = () => new Set(app.power.power().skillsOff);
  const shown = () => list().filter((k) => (src() === "all" || k.scope === src()) && `${k.name} ${k.description}`.toLowerCase().includes(q().toLowerCase()));
  const refresh = async () => {
    await app.power.loadSkills(project());
    setDir(await app.power.api.skillsDir().catch(() => ""));
  };
  onMount(() => void refresh());

  const toggle = (k: SkillInfo) => {
    const cur = app.power.power().skillsOff;
    app.power.setPower({ skillsOff: off().has(k.dir) ? cur.filter((d) => d !== k.dir) : [...cur, k.dir] });
  };

  const importFolder = async () => {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const r = await open({ directory: true, multiple: false, title: t("Import a skill folder (it must hold a SKILL.md)") });
      if (typeof r !== "string") return;
      const to = await app.power.api.skillsImport(r);
      await refresh();
      toast(t("Imported into {folder}", { folder: to }));
    } catch (e) {
      toast(errText(e));
    }
  };

  return (
    <>
      <h2>{t("Skills")}</h2>
      <p class="sub">
        {(() => {
          // {path} stays in the text so the folder can be drawn as code.
          const [a, b] = t(
            dir()
              ? "A skill is a folder with a SKILL.md: a name and description in its front matter, then instructions. Project skills live in {path}; global ones in NovaCode's app data ({dir}). NovaCode never reads another tool's skill folders."
              : "A skill is a folder with a SKILL.md: a name and description in its front matter, then instructions. Project skills live in {path}; global ones in NovaCode's app data. NovaCode never reads another tool's skill folders.",
            { dir: dir() },
          ).split("{path}");
          return (
            <>
              {a}
              <code>.nova/skills</code>
              {b}
            </>
          );
        })()}
      </p>
      <div class="pbar">
        <input class="sin" placeholder={t("search skills")} aria-label={t("search skills")} style={{ "min-width": "220px" }} value={q()} onInput={(e) => setQ(e.currentTarget.value)} />
        <div class="seg" role="group" aria-label={t("source")}>
          <For each={["all", "project", "global"] as const}>
            {(s) => (
              <button aria-pressed={src() === s} onClick={() => setSrc(s)}>
                {t(s)}
              </button>
            )}
          </For>
        </div>
        <span class="sp" />
        <button class="btn" onClick={() => void refresh().then(() => toast(t("Skills reloaded")))}>
          {t("refresh")}
        </button>
        <button class="btn" onClick={() => void importFolder()}>
          {t("import a folder…")}
        </button>
      </div>
      <div class="tbl">
        <For each={shown()} fallback={<div class="noresult">{list().length ? t("No skill matches.") : t("No skills yet. Add a folder with a SKILL.md to .nova/skills in a project, or import one for all projects.")}</div>}>
          {(k) => (
            <>
              <div class="tr2 prow">
                <span class="a1">
                  {k.name}
                  <small>{k.description || t("no description")}</small>
                </span>
                <span class="rmeta">
                  {t(k.scope)}
                  <br />
                  <span data-tip={k.dir}>{k.dir.split(/[\\/]/).slice(-2).join("/")}</span>
                </span>
                <span class="racts">
                  <button
                    class="btn"
                    aria-expanded={view()?.dir === k.dir}
                    onClick={async () => {
                      if (view()?.dir === k.dir) return setView(null);
                      const text = await app.power.api.skillsRead(project(), k.dir).catch((e) => errText(e));
                      setView({ dir: k.dir, text });
                    }}
                  >
                    {t("view")}
                  </button>
                  <button class="tg" role="switch" aria-checked={!off().has(k.dir)} aria-label={t("enable {name}", { name: k.name })} onClick={() => toggle(k)} />
                </span>
                <Show when={view()?.dir === k.dir}>
                  <pre class="skview">{view()!.text}</pre>
                </Show>
              </div>
            </>
          )}
        </For>
      </div>
    </>
  );
}
