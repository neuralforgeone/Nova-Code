// Project menu › Clone from GitHub: a repository, the folder to clone into, and the
// folder's name. Clone runs git in Rust (power.rs project_clone); the new folder opens
// as the project, as Open folder does.

import { Show, createSignal, onMount, type JSX } from "solid-js";
import { t } from "../lib/i18n";
import { errText } from "../lib/errtext";
import { cloneParent, cloneTarget, joinPath } from "../lib/clone";
import { inTauri } from "../lib/platform";
import { pickPaths } from "../lib/picker";
import { missingPaths } from "../lib/recent";
import { layer } from "../lib/layers";
import type { AppState } from "../state";

export function CloneDialog(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const [repo, setRepo] = createSignal("");
  const [parent, setParent] = createSignal("");
  const [folder, setFolder] = createSignal("");
  /** Once the user types a folder name, the repository's name no longer replaces it. */
  const [folderEdited, setFolderEdited] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [err, setErr] = createSignal("");
  const target = () => cloneTarget(repo());
  const ready = () => !!target() && !!folder().trim() && !!parent().trim();
  let panel!: HTMLDivElement;

  onMount(async () => {
    panel.querySelector<HTMLElement>("[data-first]")?.focus();
    // The folder of the last project, else Documents\GitHub when it exists, else home.
    let githubDir: string | null = null;
    let home: string | null = null;
    if (inTauri()) {
      try {
        const { documentDir, homeDir } = await import("@tauri-apps/api/path");
        const gh = joinPath(await documentDir(), "GitHub");
        if (!(await missingPaths([gh])).has(gh)) githubDir = gh;
        home = await homeDir();
      } catch {
        // No default then: the user picks a folder.
      }
    }
    if (!parent()) setParent(cloneParent({ lastProject: app.settings().recentProjects[0], githubDir, home }));
  });

  const onRepo = (v: string) => {
    setRepo(v);
    if (!folderEdited()) setFolder(cloneTarget(v)?.name ?? "");
  };

  const browse = async () => {
    const r = await pickPaths({ directory: true, defaultPath: parent() || undefined, title: t("Pick the folder to clone into") }).catch((e) => {
      setErr(errText(e));
      return null;
    });
    if (r) setParent(r[0]);
  };

  const submit = async () => {
    const tg = target();
    if (!tg || !ready() || busy()) return;
    setBusy(true);
    setErr("");
    let dest: string;
    try {
      dest = await app.power.api.projectClone(tg.url, parent().trim(), folder().trim());
    } catch (e) {
      setBusy(false);
      return setErr(errText(e));
    }
    if (await app.actions.openProjectPath(dest, true)) app.setCloneOpen(false);
    else {
      setBusy(false);
      setErr(t("Cloned into {path}, but it did not open. Use Open folder.", { path: dest }));
    }
  };

  const close = () => {
    if (!busy()) app.setCloneOpen(false);
  };

  return (
    <div class="onb" ref={(el) => layer(el)} role="dialog" aria-modal="true" aria-labelledby="cloneh" onKeyDown={(e) => e.key === "Escape" && close()}>
      <div class="onbp" ref={panel}>
        <h2 id="cloneh">{t("Clone from GitHub")}</h2>
        <p class="sub">{t("A repository URL, or owner/name on GitHub.")}</p>

        <div class="onbrow">
          <span>{t("Repository")}</span>
          <input
            class="sin"
            data-first=""
            aria-label={t("Repository")}
            placeholder="owner/name, https://… or git@host:owner/name"
            value={repo()}
            disabled={busy()}
            onInput={(e) => onRepo(e.currentTarget.value)}
            onKeyDown={(e) => e.key === "Enter" && void submit()}
          />
        </div>
        <div class="onbrow">
          <span>{t("Parent folder")}</span>
          <div class="onbin">
            <input class="sin" aria-label={t("Parent folder")} value={parent()} disabled={busy()} onInput={(e) => setParent(e.currentTarget.value)} />
            <button class="btn" disabled={busy()} onClick={() => void browse()}>
              {t("Browse…")}
            </button>
          </div>
        </div>
        <div class="onbrow">
          <span>{t("Folder name")}</span>
          <input
            class="sin"
            aria-label={t("Folder name")}
            value={folder()}
            disabled={busy()}
            onInput={(e) => {
              setFolderEdited(true);
              setFolder(e.currentTarget.value);
            }}
            onKeyDown={(e) => e.key === "Enter" && void submit()}
          />
        </div>

        <Show when={repo().trim() && !target()}>
          <p class="d">{t("Use https://host/owner/name, git@host:owner/name or owner/name.")}</p>
        </Show>
        <Show when={ready()}>
          <p class="d">{t("Clones to {path}", { path: joinPath(parent().trim(), folder().trim()) })}</p>
        </Show>
        <p class="d onbnote">{t("Private repositories use your own git sign-in. NovaCode adds no credentials.")}</p>
        <Show when={busy()}>
          <p class="d">
            <span class="clonespin" aria-hidden="true" /> {t("Cloning… a large repository can take a while.")}
          </p>
        </Show>
        <Show when={err()}>
          <p class="onbmsg" role="alert">
            {err()}
          </p>
        </Show>

        <div class="onbfoot">
          <span class="sp" />
          <button class="btn" disabled={busy()} onClick={close}>
            {t("Cancel")}
          </button>
          <button class="btn pri" disabled={busy() || !ready()} onClick={() => void submit()}>
            {busy() ? t("Cloning…") : t("Clone")}
          </button>
        </div>
      </div>
    </div>
  );
}
