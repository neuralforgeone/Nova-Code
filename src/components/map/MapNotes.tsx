// The map's notes list with search, edit and delete.

import { For, Show, createMemo, createSignal, type JSX } from "solid-js";
import type { MapData, MapNote } from "../../../sidecar/protocol.ts";
import { envApi } from "../../lib/agentapi";
import { errText } from "../../lib/errtext";
import { t } from "../../lib/i18n";
import { toast } from "../../lib/toast";
import { NoteForm } from "./NoteForm";

export function MapNotes(props: { data: MapData; project: string; query: string; onGo: (i: number) => void; onNotes: () => void }): JSX.Element {
  const [editing, setEditing] = createSignal<string | null>(null);
  const [adding, setAdding] = createSignal(false);
  const [armed, setArmed] = createSignal<string | null>(null);
  const byPath = createMemo(() => new Map(props.data.files.map((f, i) => [f.path, i])));
  const q = () => props.query.trim().toLowerCase();
  const shown = () => props.data.notes.filter((n) => !q() || (n.body || n.description).toLowerCase().includes(q()) || n.files.some((f) => f.toLowerCase().includes(q())));
  const whole = () => shown().filter((n) => !n.files.length);
  const onFiles = () => shown().filter((n) => n.files.length);
  const taken = () => props.data.notes.map((n) => n.file);

  // Two clicks to delete, as in Settings › Memory.
  const remove = async (n: MapNote) => {
    if (armed() !== n.file) {
      setArmed(n.file);
      setTimeout(() => setArmed((a) => (a === n.file ? null : a)), 3000);
      return;
    }
    try {
      await envApi.memoryDelete(props.project, n.file);
      toast(t("Memory deleted"));
      props.onNotes();
    } catch (e) {
      toast(errText(e));
    }
  };

  const row = (n: MapNote): JSX.Element => (
    <div class="memc">
      <Show
        when={editing() === n.file}
        fallback={
          <>
            <div class="memb">{n.body || n.description}</div>
            <div class="na">
              <button class="mlk" onClick={() => setEditing(n.file)}>
                {t("edit")}
              </button>
              <button class="mlk" classList={{ arm: armed() === n.file }} onClick={() => void remove(n)}>
                {armed() === n.file ? t("click again to delete") : t("delete")}
              </button>
            </div>
            <Show when={n.files.length}>
              <div class="memfiles">
                <For each={n.files}>
                  {(f, k) => (
                    <>
                      {k() ? ", " : ""}
                      {byPath().has(f) ? (
                        <button class="mlk" onClick={() => props.onGo(byPath().get(f)!)}>
                          {f}
                        </button>
                      ) : (
                        <span class="memfp">{f}</span>
                      )}
                    </>
                  )}
                </For>
              </div>
            </Show>
          </>
        }
      >
        <NoteForm note={n} files={n.files} taken={taken()} project={props.project} onDone={(saved) => {
          setEditing(null);
          if (saved) props.onNotes();
        }} />
      </Show>
    </div>
  );

  return (
    <div class="mapnotes">
      <Show
        when={!(q() && !shown().length)}
        fallback={<div class="noresult">{t("No note matches \"{q}\".", { q: props.query.trim() })}</div>}
      >
        <h3 class="memgh">{t("Whole project")}</h3>
        <For each={whole()} fallback={<div class="noresult">{t("No notes on the whole project. Tell the agent something worth keeping, or add one here.")}</div>}>
          {(n) => row(n)}
        </For>
        <h3 class="memgh">{t("On files")}</h3>
        <For each={onFiles()} fallback={<div class="noresult">{t("No notes on files yet. Click a file on the map to add one.")}</div>}>
          {(n) => row(n)}
        </For>
      </Show>
      <Show
        when={adding()}
        fallback={
          <button class="btn" onClick={() => setAdding(true)}>
            {t("add note")}
          </button>
        }
      >
        <NoteForm note={null} files={[]} taken={taken()} project={props.project} onDone={(saved) => {
          setAdding(false);
          if (saved) props.onNotes();
        }} />
      </Show>
    </div>
  );
}
