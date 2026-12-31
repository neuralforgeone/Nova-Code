// The map's card for a file: links, notes and what the sessions did. Hover shows it, a click keeps it open.

import { For, Show, createEffect, createMemo, createSignal, on, type JSX } from "solid-js";
import type { MapData, MapNote } from "../../../sidecar/protocol.ts";
import { envApi } from "../../lib/agentapi";
import { errText } from "../../lib/errtext";
import { t, tn } from "../../lib/i18n";
import type { Other } from "../../lib/mapothers";
import { breaksOf, isTest } from "../../lib/mapreach";
import { basename, dirname } from "../../lib/paths";
import { toast } from "../../lib/toast";
import { NoteForm } from "./NoteForm";

export function MapCard(props: {
  data: MapData;
  usedBy: number[][];
  i: number;
  /** Several files: one note for all. */
  picked: number[];
  /** Pinned by a click, with buttons. */
  pinned: boolean;
  told: boolean;
  opened: boolean;
  changed: [added: number, removed: number] | null;
  /** Other sessions that changed it. */
  others: Other[];
  /** Whether it goes with the message. Null: no message. */
  message: "goes" | "stays" | null;
  project: string;
  /** Narrow map: the card takes the full width. */
  dock: boolean;
  /** Hovered file name in the card, or -1. */
  onAim: (i: number) => void;
  onGo: (i: number) => void;
  onOpen: (i: number) => void;
  /** Shows what a change to it can break. */
  onReach: () => void;
  /** Adds it to the message or leaves it out. */
  onMessage: () => void;
  onClose: () => void;
  /** A note changed, so read the map again. */
  onNotes: () => void;
  /** The map places the card. */
  ref: (el: HTMLDivElement) => void;
}): JSX.Element {
  const [editing, setEditing] = createSignal<string | null>(null);
  const [adding, setAdding] = createSignal(false);
  const [armed, setArmed] = createSignal<string | null>(null);
  // A form belongs to the file it was opened for.
  createEffect(
    on(
      () => props.i,
      () => {
        setEditing(null);
        setAdding(false);
      },
      { defer: true },
    ),
  );

  const file = () => props.data.files[props.i];
  const path = () => file()?.path ?? "";
  const many = () => props.picked.length > 1;
  const paths = () => props.picked.map((j) => props.data.files[j]?.path ?? "");
  const notes = (): MapNote[] => props.data.notes.filter((n) => n.on.includes(props.i));
  const taken = () => props.data.notes.map((n) => n.file);
  const shownMax = () => (props.pinned ? 3 : 4);
  const degree = (j: number) => props.data.files[j].uses.length + props.usedBy[j].length;
  const byDegree = (ids: number[]) => [...ids].sort((a, b) => degree(b) - degree(a));
  const tests = () => props.usedBy[props.i].filter((j) => isTest(props.data.files[j].path));
  const users = () => props.usedBy[props.i].filter((j) => !isTest(props.data.files[j].path));
  const uses = () => file()?.uses ?? [];
  const breaks = createMemo(() => breaksOf(props.data.files, props.usedBy, props.i));
  const rows = (): { label: string; ids: number[] }[] =>
    [
      { label: t("uses {n}", { n: uses().length }), ids: byDegree(uses()) },
      { label: t("used by {n}", { n: users().length }), ids: byDegree(users()) },
      { label: t("tests {n}", { n: tests().length }), ids: byDegree(tests()) },
    ].filter((r) => r.ids.length);

  const alsoText = (ids: number[]): string => {
    const names = ids.slice(0, 2).map((j) => basename(props.data.files[j].path)).join(", ");
    return ids.length > 2 ? `${names} ${t("and {n} more", { n: ids.length - 2 })}` : names;
  };
  const status = (): string =>
    props.changed
      ? t("changed in this session")
      : props.opened
        ? t("opened in this session")
        : props.told
          ? t("the agent was told about it, not opened")
          : "";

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

  const noteItem = (n: MapNote): JSX.Element => {
    const others = () => n.on.filter((j) => j !== props.i);
    return (
      <li>
        <span class="dm" aria-hidden="true">◆</span>
        <div class="nb">
          <Show
            when={editing() === n.file}
            fallback={
              <>
                <span class="nt">{n.body || n.description}</span>
                <Show when={others().length}>
                  <span class="also">{t("also on {files}", { files: alsoText(others()) })}</span>
                </Show>
                <Show when={n.changed.includes(props.i)}>
                  <span class="was">{t("written when this file was different")}</span>
                </Show>
                <Show when={props.pinned}>
                  <div class="na">
                    <button class="mlk" onClick={() => setEditing(n.file)}>
                      {t("edit")}
                    </button>
                    <button class="mlk" classList={{ arm: armed() === n.file }} onClick={() => void remove(n)}>
                      {armed() === n.file ? t("click again to delete") : t("delete")}
                    </button>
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
      </li>
    );
  };

  return (
    <div class="mapcard" classList={{ pin: props.pinned, dock: props.dock }} ref={props.ref}>
      <div class="t">
        <b data-tip={many() ? undefined : path()}>{many() ? tn(props.picked.length, "{n} file", "{n} files") : basename(path())}</b>
        <Show when={!many()}>
          <span>{tn(file()?.lines ?? 0, "{n} line", "{n} lines")}</span>
        </Show>
        <Show when={props.pinned}>
          <button class="x" aria-label={t("close")} onClick={() => props.onClose()}>
            ×
          </button>
        </Show>
      </div>

      <Show when={!many() && dirname(path())}>
        <div class="f">{dirname(path())}/</div>
      </Show>
      <Show when={many()}>
        <p class="s">{paths().map((p) => basename(p)).join(", ")}</p>
      </Show>
      <Show when={!many() && file()?.say}>
        <p class="s">{file()!.say}</p>
      </Show>

      <Show when={!many() && notes().length}>
        <ul class="nn">
          <For each={notes()}>{(n) => noteItem(n)}</For>
        </ul>
      </Show>

      <Show when={!many() && rows().length}>
        <div class="tree">
          <For each={rows()}>
            {(r, k) => (
              <div class="row">
                <span class="g" aria-hidden="true">{k() === rows().length - 1 && !breaks() ? "└" : "├"}</span>
                <span class="k">{r.label}</span>
                <span class="v">
                  <For each={r.ids.slice(0, shownMax())}>
                    {(j, n) => (
                      <>
                        {n() ? ", " : ""}
                        <button data-tip={props.data.files[j].path} onPointerEnter={() => props.onAim(j)} onPointerLeave={() => props.onAim(-1)} onClick={() => props.onGo(j)}>
                          {basename(props.data.files[j].path)}
                        </button>
                      </>
                    )}
                  </For>
                  <Show when={r.ids.length > shownMax()}>
                    {", "}
                    {t("and {n} more", { n: r.ids.length - shownMax() })}
                  </Show>
                </span>
              </div>
            )}
          </For>
          <Show when={breaks()}>
            <div class="row">
              <span class="g" aria-hidden="true">└</span>
              <span class="k">{t("can break")}</span>
              <span class="v">
                {tn(breaks(), "{n} file", "{n} files")}
                <Show when={props.pinned}>
                  {" · "}
                  <button onClick={() => props.onReach()}>{t("show")}</button>
                </Show>
              </span>
            </div>
          </Show>
        </div>
      </Show>

      <Show when={!many()}>
        <For each={props.others}>{(o) => <div class="did">{t("{letter} “{title}” changed it too", { letter: o.letter, title: o.title })}</div>}</For>
      </Show>

      <Show when={!many() && status()}>
        <div class="did">
          {status()}
          <Show when={props.changed}>
            {" "}
            <span class="a">+{props.changed![0]}</span> <span class="d">−{props.changed![1]}</span>
          </Show>
        </div>
      </Show>

      <Show
        when={props.pinned}
        fallback={<div class="hint">{t("click to keep this open")}</div>}
      >
        <Show
          when={adding()}
          fallback={
            <div class="bb">
              <Show
                when={many()}
                fallback={
                  <>
                    <button class="btn" onClick={() => props.onOpen(props.i)}>
                      {t("open file")}
                    </button>
                    <button class="btn" data-tip={t("For several files at once: shift click them on the map")} onClick={() => setAdding(true)}>
                      {t("add note")}
                    </button>
                    <Show when={props.message}>
                      <button class="btn" onClick={() => props.onMessage()}>
                        {props.message === "goes" ? t("leave out") : t("send along")}
                      </button>
                    </Show>
                  </>
                }
              >
                <button class="btn" onClick={() => setAdding(true)}>
                  {t("add a note to all")}
                </button>
              </Show>
            </div>
          }
        >
          <NoteForm note={null} files={many() ? paths() : [path()]} taken={taken()} project={props.project} onDone={(saved) => {
            setAdding(false);
            if (saved) props.onNotes();
          }} />
        </Show>
      </Show>
    </div>
  );
}
