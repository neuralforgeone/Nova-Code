// Explorer (left sidebar): the project's file tree in an ASCII style
// (├ │ └ guides), loaded folder by folder from Rust, with git markers
// ("new", "M"). Arrow keys move, Enter opens, F2 renames, Delete trashes.

import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, type JSX } from "solid-js";
import { t } from "../lib/i18n";
import { layer } from "../lib/layers";
import { placeAt } from "../lib/menupos";
import { errText } from "../lib/errtext";
import type { Entry } from "../lib/ipc";
import { dirname, join } from "../lib/paths";
import { toast } from "../lib/toast";
import type { AppState } from "../state";
import { Icon } from "./Icon";

interface Row {
  entry: Entry;
  guide: string;
  depth: number;
}

type Editing = { mode: "new-file" | "new-folder"; parent: string } | { mode: "rename"; path: string };

export function Explorer(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const ws = app.ws;
  const [editing, setEditing] = createSignal<Editing | null>(null);
  const [menu, setMenu] = createSignal<{ x: number; y: number; entry: Entry | null } | null>(null);
  let list!: HTMLDivElement;

  // A row that did not change stays the same object, so its elements stay too.
  let known = new Map<string, Row>();
  const rows = createMemo(() => {
    const next = new Map<string, Row>();
    const walk = (dir: string, prefix: string, depth: number) => {
      const kids = ws.tree.children[dir] ?? [];
      kids.forEach((e, i) => {
        const last = i === kids.length - 1;
        const guide = prefix + (last ? "└ " : "├ ");
        const was = known.get(e.path);
        next.set(e.path, was?.entry === e && was.guide === guide ? was : { entry: e, guide, depth });
        if (e.dir && ws.tree.expanded[e.path]) walk(e.path, prefix + (last ? "  " : "│ "), depth + 1);
      });
    };
    walk("", "", 1);
    known = next;
    return [...next.values()];
  });

  // Folders that contain changed files get a quiet dot.
  const changedDirs = createMemo(() => {
    const s = new Set<string>();
    for (const f of ws.status()?.files ?? []) {
      let d = dirname(f.path);
      while (d && !s.has(d)) {
        s.add(d);
        d = dirname(d);
      }
    }
    return s;
  });

  const tag = (e: Entry) => {
    if (e.dir) return changedDirs().has(e.path) ? "•" : "";
    const f = ws.statusOf(e.path);
    if (!f) return "";
    return f.kind === "new" ? "new" : f.kind === "U" ? "conflict" : f.kind;
  };

  const select = (path: string | null) => {
    ws.setSelected(path);
    if (path) queueMicrotask(() => list.querySelector(`[data-path="${CSS.escape(path)}"]`)?.scrollIntoView({ block: "nearest" }));
  };

  const activate = (e: Entry) => {
    select(e.path);
    if (e.dir) void ws.toggleDir(e.path);
    else void ws.openFile(e.path).catch((err: unknown) => toast(errText(err)));
  };

  /** Where "new file" goes: inside the selected folder, else next to the selected file. */
  const targetDir = () => {
    const sel = ws.selected();
    if (!sel) return "";
    const r = rows().find((x) => x.entry.path === sel);
    return r?.entry.dir ? r.entry.path : dirname(sel);
  };

  const startNew = async (dir: boolean, parent = targetDir()) => {
    if (parent) await ws.toggleDir(parent, true);
    setEditing({ mode: dir ? "new-folder" : "new-file", parent });
  };

  const commitEdit = async (value: string) => {
    const ed = editing();
    setEditing(null);
    const name = value.trim();
    if (!ed || !name) return list.focus();
    if (ed.mode === "rename") {
      if (name !== ed.path.split("/").pop()) await ws.renamePath(ed.path, name);
    } else {
      await ws.createPath(ed.parent, name, ed.mode === "new-folder");
    }
    if (ed.mode !== "new-file") list.focus();
  };

  const onKey = (e: KeyboardEvent) => {
    if (editing()) return;
    const rs = rows();
    if (!rs.length) return;
    const i = rs.findIndex((r) => r.entry.path === ws.selected());
    const cur = i >= 0 ? rs[i] : undefined;
    const go = (j: number) => select(rs[Math.max(0, Math.min(rs.length - 1, j))].entry.path);
    switch (e.key) {
      case "ArrowDown":
        go(i + 1);
        break;
      case "ArrowUp":
        go(i < 0 ? 0 : i - 1);
        break;
      case "Home":
        go(0);
        break;
      case "End":
        go(rs.length - 1);
        break;
      case "PageDown":
        go(i + 15);
        break;
      case "PageUp":
        go(i - 15);
        break;
      case "ArrowRight":
        if (cur?.entry.dir) {
          if (!ws.tree.expanded[cur.entry.path]) void ws.toggleDir(cur.entry.path, true);
          else if (rs[i + 1]?.depth > cur.depth) go(i + 1);
        }
        break;
      case "ArrowLeft":
        if (cur?.entry.dir && ws.tree.expanded[cur.entry.path]) void ws.toggleDir(cur.entry.path, false);
        else if (cur && dirname(cur.entry.path)) select(dirname(cur.entry.path));
        break;
      case "Enter":
      case " ":
        if (cur) activate(cur.entry);
        else go(0);
        break;
      case "F2":
        if (cur) setEditing({ mode: "rename", path: cur.entry.path });
        break;
      case "Delete":
        if (cur) void app.actions.deletePath(cur.entry.path, cur.entry.dir).then(() => list.focus());
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  const closeMenu = (e: MouseEvent) => {
    if (!(e.target as HTMLElement).closest(".ctxmenu")) setMenu(null);
  };
  const escMenu = (e: KeyboardEvent) => e.key === "Escape" && menu() && setMenu(null);
  document.addEventListener("mousedown", closeMenu);
  document.addEventListener("keydown", escMenu);
  onCleanup(() => {
    document.removeEventListener("mousedown", closeMenu);
    document.removeEventListener("keydown", escMenu);
  });

  const menuAct = (fn: () => void) => () => {
    setMenu(null);
    fn();
  };

  const EditInput = (p: { initial: string; depth: number; guide: string; dir?: boolean }) => (
    <div class="ft fted" style={{ "padding-left": "8px" }}>
      <span class="g">{p.guide}</span>
      <input
        ref={(el) => queueMicrotask(() => {
          el.focus();
          const dot = p.dir ? -1 : p.initial.lastIndexOf(".");
          el.setSelectionRange(0, dot > 0 ? dot : p.initial.length);
        })}
        value={p.initial}
        spellcheck={false}
        aria-label={p.initial ? t("new name") : t("name")}
        placeholder={p.dir ? t("folder name") : t("file name")}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") void commitEdit(e.currentTarget.value);
          if (e.key === "Escape") {
            setEditing(null);
            list.focus();
          }
        }}
        onBlur={(e) => void commitEdit(e.currentTarget.value)}
      />
    </div>
  );

  const isNewIn = (dir: string) => {
    const ed = editing();
    return ed && ed.mode !== "rename" && ed.parent === dir ? ed : null;
  };

  return (
    <Show
      when={ws.project()}
      fallback={
        <div class="empty sm">
          <b>{t("No folder open")}</b>
          {t("Open a project folder to browse and edit its files.")}
          <div style={{ "margin-top": "12px" }}>
            <button class="btn" onClick={() => void app.actions.openFolder()}>
              {t("open folder")}
            </button>
          </div>
        </div>
      }
    >
      <div class="vhead vbar">
        <span class="vt" data-tip={ws.project()!.root}>
          {ws.project()!.name}
        </span>
        <span class="sp" />
        <button class="ibtn2" aria-label={t("project map")} data-tip={t("project map")} onClick={() => app.map.open()}>
          <Icon name="map" size={14} />
        </button>
        <button class="ibtn2" aria-label={t("new file")} data-tip={t("new file")} onClick={() => void startNew(false)}>
          <Icon name="newfile" size={14} />
        </button>
        <button class="ibtn2" aria-label={t("new folder")} data-tip={t("new folder")} onClick={() => void startNew(true)}>
          <Icon name="newfolder" size={14} />
        </button>
        <button
          class="ibtn2"
          aria-label={t("refresh")}
          data-tip={t("refresh")}
          onClick={() => {
            for (const d of Object.keys(ws.tree.children)) void ws.loadDir(d);
            void ws.refreshStatus();
          }}
        >
          <Icon name="refresh" size={14} />
        </button>
        <button class="ibtn2" aria-label={t("collapse folders")} data-tip={t("collapse folders")} onClick={ws.collapseAll}>
          <Icon name="collapse" size={14} />
        </button>
      </div>
      <div
        class="ftree"
        ref={list}
        role="tree"
        aria-label={t("files")}
        tabIndex={0}
        aria-activedescendant={ws.selected() ? `ft-${ws.selected()}` : undefined}
        onKeyDown={onKey}
        onContextMenu={(e) => {
          if ((e.target as HTMLElement).closest(".ft")) return;
          e.preventDefault();
          ws.setSelected(null);
          setMenu({ x: e.clientX, y: e.clientY, entry: null });
        }}
      >
        <div class="ft root">{ws.project()!.name}/</div>
        <Show when={isNewIn("")}>{(ed) => <EditInput initial="" depth={1} guide="├ " dir={ed().mode === "new-folder"} />}</Show>
        {/* By path: a name being typed in a row must outlive a change in the list. */}
        <For each={rows().map((r) => r.entry.path)}>
          {(path) => {
            const r = createMemo<Row>((was) => (rows(), known.get(path)) ?? was!);
            return (
              <>
                <Show
                  when={editing()?.mode === "rename" && (editing() as { path: string }).path === r().entry.path}
                  fallback={
                    <div
                      class="ft"
                      id={`ft-${r().entry.path}`}
                      data-path={r().entry.path}
                      role="treeitem"
                      aria-level={r().depth}
                      aria-expanded={r().entry.dir ? !!ws.tree.expanded[r().entry.path] : undefined}
                      aria-selected={ws.selected() === r().entry.path}
                      classList={{ on: ws.selected() === r().entry.path, open: ws.tabs().active === `file:${r().entry.path}` }}
                      onClick={() => activate(r().entry)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        select(r().entry.path);
                        setMenu({ x: e.clientX, y: e.clientY, entry: r().entry });
                      }}
                    >
                      <span class="g">{r().guide}</span>
                      <span class="nm">
                        {r().entry.name}
                        {r().entry.dir ? "/" : ""}
                      </span>
                      <Show when={r().entry.dir && !ws.tree.expanded[r().entry.path]}>
                        <span class="g">…</span>
                      </Show>
                      <Show when={tag(r().entry)}>
                        <span class="ftag" classList={{ dim: r().entry.dir }}>
                          {t(tag(r().entry))}
                        </span>
                      </Show>
                    </div>
                  }
                >
                  <EditInput initial={r().entry.name} depth={r().depth} guide={r().guide} dir={r().entry.dir} />
                </Show>
                <Show when={r().entry.dir && ws.tree.expanded[r().entry.path] && isNewIn(r().entry.path)}>
                  {(ed) => <EditInput initial="" depth={r().depth + 1} guide={`${r().guide.slice(0, -2)}${r().guide.endsWith("└ ") ? "  " : "│ "}├ `} dir={ed().mode === "new-folder"} />}
                </Show>
              </>
            );
          }}
        </For>
      </div>
      <Show when={menu()}>
        {(m) => (
          <div
            class="pop menu ctxmenu"
            ref={(el) => {
              layer(el);
              createEffect(on(m, (at) => requestAnimationFrame(() => el.isConnected && placeAt(el, at.x, at.y))));
            }}
            role="menu"
            style={{ left: "0px", top: "0px", visibility: "hidden" }}
          >
            <button class="it2" role="menuitem" onClick={menuAct(() => void startNew(false, m().entry ? (m().entry!.dir ? m().entry!.path : dirname(m().entry!.path)) : ""))}>
              {t("New file")}
            </button>
            <button class="it2" role="menuitem" onClick={menuAct(() => void startNew(true, m().entry ? (m().entry!.dir ? m().entry!.path : dirname(m().entry!.path)) : ""))}>
              {t("New folder")}
            </button>
            <Show when={m().entry}>
              {(e) => (
                <>
                  <hr />
                  <button class="it2" role="menuitem" onClick={menuAct(() => setEditing({ mode: "rename", path: e().path }))}>
                    {t("Rename")}<span class="k">F2</span>
                  </button>
                  <button class="it2" role="menuitem" onClick={menuAct(() => void app.actions.deletePath(e().path, e().dir))}>
                    {t("Delete")}<span class="k">del</span>
                  </button>
                  <hr />
                  <button class="it2" role="menuitem" onClick={menuAct(() => void navigator.clipboard.writeText(e().path))}>
                    {t("Copy relative path")}
                  </button>
                  <button
                    class="it2"
                    role="menuitem"
                    onClick={menuAct(() => {
                      const root = ws.project()!.root;
                      const sep = root.includes("\\") ? "\\" : "/";
                      void navigator.clipboard.writeText(join(root, e().path).replace(/\//g, sep));
                    })}
                  >
                    {t("Copy path")}
                  </button>
                </>
              )}
            </Show>
          </div>
        )}
      </Show>
    </Show>
  );
}
