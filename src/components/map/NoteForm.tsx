// Form for a note on the map. Saves it, then tells the card or list.

import { createEffect, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import type { MapNote } from "../../../sidecar/protocol.ts";
import { fileList } from "../../../sidecar/memfmt.ts";
import { envApi } from "../../lib/agentapi";
import { errText } from "../../lib/errtext";
import { t } from "../../lib/i18n";
import { noteFile, noteProblem } from "../../lib/mapnote";

/** Whether a form is open, and whether it holds words that are not saved. The map does not change under an open form. */
const [writing, setWriting] = createSignal<false | "open" | "words">(false);
export { writing };

export function NoteForm(props: { note: MapNote | null; files: string[]; taken: string[]; project: string; onDone: (saved: boolean) => void }): JSX.Element {
  const before = props.note ? props.note.body || props.note.description : "";
  const [text, setText] = createSignal(before);
  const [files, setFiles] = createSignal(props.files.join(", "));
  const [msg, setMsg] = createSignal("");
  let area!: HTMLTextAreaElement;
  onMount(() => area.focus());
  createEffect(() => setWriting(text().trim() && text() !== before ? "words" : "open"));
  onCleanup(() => setWriting(false));

  const save = async () => {
    const list = fileList(files());
    const problem = noteProblem(text(), list);
    if (problem) return setMsg(problem);
    const out = noteFile(text(), list, props.note, props.taken);
    try {
      await envApi.memoryWrite(props.project, out.file, out.text);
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
