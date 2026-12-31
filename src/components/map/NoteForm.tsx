// Form for a note on the map. Saves it, then tells the card or list.

import { createEffect, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import type { MapNote } from "../../../sidecar/protocol.ts";
import { fileList } from "../../../sidecar/memfmt.ts";
import { envApi } from "../../lib/agentapi";
import { errText } from "../../lib/errtext";
import { t } from "../../lib/i18n";
import { noteFile, noteProblem } from "../../lib/mapnote";

/** Open forms, and whether they have unsaved text. */
const [forms, setForms] = createSignal<ReadonlyMap<object, "open" | "words">>(new Map());
/** Whether a note is being written. The map waits with new data then. */
export const writing = (): false | "open" | "words" => ([...forms().values()].includes("words") ? "words" : forms().size > 0 && "open");
/** New files the map does not know yet. */
const written = new Set<string>();

export function NoteForm(props: { note: MapNote | null; files: string[]; taken: string[]; project: string; onDone: (saved: boolean) => void }): JSX.Element {
  const before = props.note ? props.note.body || props.note.description : "";
  const [text, setText] = createSignal(before);
  const [files, setFiles] = createSignal(props.files.join(", "));
  const [msg, setMsg] = createSignal("");
  let area!: HTMLTextAreaElement;
  const me = {};
  const mark = (how: "open" | "words" | null) =>
    setForms((m) => {
      const next = new Map(m);
      if (how) next.set(me, how);
      else next.delete(me);
      return next;
    });
  onMount(() => area.focus());
  createEffect(() => mark(text().trim() && text() !== before ? "words" : "open"));
  onCleanup(() => mark(null));

  const save = async () => {
    const list = fileList(files());
    const problem = noteProblem(text(), list);
    if (problem) return setMsg(problem);
    const out = noteFile(text(), list, props.note, [...props.taken, ...written]);
    try {
      await envApi.memoryWrite(props.project, out.file, out.text);
      if (!props.note) written.add(out.file);
      props.onDone(true);
    } catch (e) {
      setMsg(errText(e));
    }
  };

  // Escape closes only this form.
  const key = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      props.onDone(false);
    } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void save();
    }
  };

  return (
    <form
      class="mapform"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      onKeyDown={key}
    >
      <textarea ref={area} value={text()} placeholder={t("What should the agent know here?")} aria-label={t("What should the agent know here?")} onInput={(e) => setText(e.currentTarget.value)} />
      <label class="mf">
        <span>{t("on these files (empty: the whole project)")}</span>
        <input class="sin" value={files()} onInput={(e) => setFiles(e.currentTarget.value)} />
      </label>
      <div class="mfrow">
        <span class="stt err" role="alert">
          {msg()}
        </span>
        <span class="mfbtns">
          <button type="button" class="btn" onClick={() => props.onDone(false)}>
            {t("cancel")}
          </button>
          <button type="submit" class="btn pri">
            {t("save")}
          </button>
        </span>
      </div>
    </form>
  );
}
