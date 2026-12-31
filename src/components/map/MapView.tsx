// The Map tab: data, pointer, wheel, keys, card and notes. mapdraw.ts draws, mapgeo.ts places.

import { Match, Show, Switch, batch, createEffect, createMemo, createSignal, on, onCleanup, onMount, untrack, type JSX } from "solid-js";
import type { MapData } from "../../../sidecar/protocol.ts";
import { errText } from "../../lib/errtext";
import { fmtNumber, t, tn } from "../../lib/i18n";
import { createMapPainter, letterOf, type Scene } from "../../lib/mapdraw";
import { findFiles } from "../../lib/mapfind";
import { HOME, bringIn, cardSpot, carry, closer, fileAt, fileNames, folderNames, grow, held, layout, linksOf, nearby, screen, step, toFolder, zoomAt, type Box, type FolderName, type GeoFile, type MapLayout, type View } from "../../lib/mapgeo";
import { noteMarks } from "../../lib/mapnote";
import { sessionFiles, type SessionFiles } from "../../lib/mapsession";
import { createTicker, reducedMotion } from "../../lib/motion";
import { basename } from "../../lib/paths";
import { inTauri } from "../../lib/platform";
import { toast } from "../../lib/toast";
import type { AppState } from "../../state";
import { GLY, VERB, verbOf } from "../chat/StatusLine";
import { MapCard } from "./MapCard";
import { MapNotes } from "./MapNotes";
import { writing } from "./NoteForm";

const TYPE_MS = 900;
const LOCK_MS = 160;
const TRAIL_MS = 260;
const FLOW_MS = 1800;
const HOP_MS = 520;
const RING_MS = 750;
const FLY_MS = 460;
/** How long the pointer rests before a card opens. */
const REST_MS = 280;
/** Collects file changes for this long. */
const AGAIN_MS = 1200;
/** With more files on screen there is no room for names. */
const NAMED_MAX = 1200;
const WAYS: Record<string, [number, number]> = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] };

/** What the tab showed when it was closed. */
let kept: { project: string; data: MapData; l: MapLayout | null; view: View; pinned: number } | null = null;

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every((x) => b.has(x));
const sameDone = (a: SessionFiles, b: SessionFiles) =>
  a.last === b.last && sameSet(a.told, b.told) && sameSet(a.opened, b.opened) && a.changed.size === b.changed.size && [...a.changed].every(([p, [x, y]]) => b.changed.get(p)?.[0] === x && b.changed.get(p)?.[1] === y);
/** The same files with the same links: the map keeps its shape. */
const sameFiles = (a: readonly GeoFile[], b: readonly GeoFile[]) =>
  a.length === b.length && a.every((f, i) => f.path === b[i].path && f.uses.length === b[i].uses.length && f.uses.every((u, k) => u === b[i].uses[k]));

export function MapView(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const ws = app.ws;
  const root = () => ws.project()?.root ?? null;
  const project = () => app.projectRoot() ?? root() ?? "";
  const old = untrack(() => (root() && kept?.project === project() ? kept : null));

  const [data, setData] = createSignal<MapData | null>(old?.data ?? null);
  const [fresh, setFresh] = createSignal(false);
  const [error, setError] = createSignal("");
  const [slow, setSlow] = createSignal(false);
  const [list, setList] = createSignal(false);
  const [query, setQuery] = createSignal("");
  const [size, setSize] = createSignal({ w: 0, h: 0 });
  const [view, setView] = createSignal<View>(old?.view ?? HOME);
  // File under the pointer, file with the hover card, and pinned file.
  const [aim, setAim] = createSignal(-1);
  const [cur, setCur] = createSignal(-1);
  const [pinned, setPinned] = createSignal(old?.pinned ?? -1);
  const [picked, setPicked] = createSignal<ReadonlySet<number>>(new Set<number>());
  const [over, setOver] = createSignal(-1);
  const [dragging, setDragging] = createSignal(false);
  const [shift, setShift] = createSignal(false);
  const at = () => (cur() >= 0 ? cur() : pinned());
  /** The file in brackets. */
  const inHand = () => (aim() >= 0 ? aim() : at());

  let box!: HTMLDivElement;
  let pane!: HTMLDivElement;
  let canvas!: HTMLCanvasElement;
  let card: HTMLDivElement | undefined;
  let painter: ReturnType<typeof createMapPainter> | undefined;

  // Data

  let asked = 0;
  /** Arrived while a note was being written. */
  let waiting: MapData | null = null;

  async function load() {
    const r = root();
    if (!r || !inTauri()) return;
    const me = ++asked;
    const late = setTimeout(() => me === asked && setSlow(true), 300);
    try {
      const d = await app.map.load(project(), r);
      if (me !== asked) return;
      if (writing()) waiting = d;
      else take(d);
    } catch (e) {
      if (me === asked) setError(errText(e));
    } finally {
      clearTimeout(late);
      if (me === asked) setSlow(false);
    }
  }

  /** Shows new data. File numbers can change. */
  function take(d: MapData) {
    const was = data()?.files;
    const place = new Map(d.files.map((f, i) => [f.path, i]));
    const again = (i: number) => (was?.[i] ? (place.get(was[i].path) ?? -1) : -1);
    batch(() => {
      setPinned(again);
      setCur(again);
      setAim(again);
      setPicked((p) => new Set([...p].map(again).filter((i) => i >= 0)));
      setData(d);
      setError("");
      setFresh(true);
    });
  }
  createEffect(
    on(
      writing,
      (w) => {
        if (w || !waiting) return;
        take(waiting);
        waiting = null;
      },
      { defer: true },
    ),
  );

  createEffect(
    on([root, project], (_, was) => {
      if (was && was[1] !== project()) {
        drawn = null;
        waiting = null;
        batch(() => {
          setData(null);
          setFresh(false);
          setError("");
          show(-1);
        });
      }
      void load();
    }),
  );
  // Read again after file changes, a run or a saved note.
  const chat = () => app.sessions.current();
  const running = createMemo(() => !!chat()?.thread().running);
  const saved = createMemo(() => chat()?.thread().items.filter((i) => i.k === "memory").length ?? 0);
  let again: ReturnType<typeof setTimeout> | undefined;
  createEffect(
    on(
      [ws.status, running, saved],
      () => {
        again ??= setTimeout(() => {
          again = undefined;
          void load();
        }, AGAIN_MS);
      },
      { defer: true },
    ),
  );

  // Places and marks

  const files = createMemo<readonly GeoFile[]>(() => data()?.files ?? [], [], { equals: sameFiles });
  const byPath = createMemo(() => new Map(files().map((f, i) => [f.path, i])));
  const links = createMemo(() => ({ ...linksOf(files()), uses: files().map((f) => f.uses) }));
  const busiest = createMemo(() => links().degree.map((_, i) => i).sort((a, b) => links().degree[b] - links().degree[a] || a - b));
  const geo = createMemo(() => (size().w && files().length ? layout(files(), size().w, size().h) : null));

  const done = createMemo(() => sessionFiles(chat()?.thread().items ?? [], root() ?? ""), undefined, { equals: sameDone });
  const marks = createMemo(() => {
    const numbers = (paths: Iterable<string>) => new Set([...paths].flatMap((p) => byPath().get(p) ?? []));
    const opened = numbers(done().opened);
    return { told: new Set([...numbers(done().told)].filter((i) => !opened.has(i))), opened, changed: numbers(done().changed.keys()) };
  });
  const noted = createMemo(() => noteMarks(data()?.notes ?? [], (i) => geo()?.spots[i]?.folder ?? -1));
  const last = () => (running() ? done().last : null);
  const here = createMemo(() => byPath().get(last() ?? "") ?? -1);
  const hits = createMemo(() => (data() ? findFiles(data()!, links().degree, query()) : null));
  /** Files that share a note with this one. */
  const kin = (i: number) => data()!.notes.flatMap((n) => (n.on.length <= 12 && n.on.includes(i) ? n.on : []));
  const lit = createMemo<ReadonlySet<number> | null>(() => {
    const i = at();
    if (i >= 0) return new Set([i, ...links().uses[i], ...links().usedBy[i], ...kin(i)]);
    return hits() ? new Set(hits()) : null;
  });

  const texts = createMemo(() =>
    files().map((f) => {
      const [plus, minus] = done().changed.get(f.path) ?? [0, 0];
      return basename(f.path) + (plus ? ` +${plus}` : "") + (minus ? ` −${minus}` : "");
    }),
  );
  const folders = createMemo(() => (geo() ? folderNames(geo()!, view(), aim()) : []));
  /** Important names first, then as many as fit. */
  const namesAt = (l: MapLayout, v: View, over: readonly FolderName[]) => {
    const { uses, usedBy, degree } = links();
    const want = new Map<number, number>();
    const ask = (i: number, weight: number) => want.set(i, Math.max(weight, want.get(i) ?? 0));
    const i = at();
    if (i >= 0) {
      ask(i, 1000);
      [...uses[i], ...usedBy[i]].sort((a, b) => degree[b] - degree[a]).slice(0, 16).forEach((j, k) => ask(j, 700 - k));
      kin(i).forEach((j) => ask(j, 600));
      nearby(l, v, i).forEach((j, k) => ask(j, 400 - k));
    } else if (hits()) hits()!.slice(0, 48).forEach((j, k) => ask(j, 500 - k));
    else marks().opened.forEach((j) => ask(j, marks().changed.has(j) ? 901 : 900));
    if (here() >= 0) ask(here(), 2000);
    if (aim() >= 0) ask(aim(), 3000);
    let fill: number[] = [];
    if (i < 0 && !hits()) {
      if (v.k <= 1.05) fill = [...marks().told, ...busiest().slice(0, 12)];
      else {
        const inside = busiest().filter((j) => {
          const [x, y] = screen(l, v, j);
          return x > 0 && y > 0 && x < l.w && y < l.h;
        });
        if (inside.length <= NAMED_MAX) fill = inside.slice(0, 200);
      }
    }
    // Room for the marks and brackets beside a letter.
    const wide = new Map<number, number>();
    const need = (j: number, px: number) => j >= 0 && wide.set(j, Math.max((letterOf(degree[j])[2] + px) * grow(v.k), wide.get(j) ?? 0));
    want.forEach((_, j) => need(j, 1.5));
    noted().files.forEach((j) => need(j, 4));
    marks().told.forEach((j) => need(j, 5));
    [...picked(), inHand()].forEach((j) => need(j, 7.5));
    const taken = over.map((f) => f.box);
    if (inHand() >= 0) {
      // Other names stay out of the brackets.
      const [x, y] = screen(l, v, inHand());
      const r = wide.get(inHand())! + 1.5;
      taken.push([x - r, y - r, x + r, y + r]);
    }
    return fileNames(l, v, texts(), want, taken, fill, wide);
  };
  const names = createMemo(() => (geo() ? namesAt(geo()!, view(), folders()) : []));

  // Drawing

  let shown: Scene | null = null;
  let raf = 0;
  let flight: { from: View; to: View; at: number; ms: number } | null = null;
  let hop: { a: number; b: number; at: number } | null = null;
  let rings: { i: number; at: number }[] = [];
  /** Start time of each motion. Null: next frame. */
  let typeAt: number | null = -Infinity;
  let lockAt = -Infinity;
  let trailAt = -Infinity;
  const begin = () => (reducedMotion() ? -Infinity : performance.now());
  /** The view, or where it is flying to. */
  const goal = () => flight?.to ?? view();

  const wake = () => void (raf ||= requestAnimationFrame(frame));
  function frame(now: number) {
    raf = 0;
    if (!shown || !painter || list()) return;
    const part = (from: number, ms: number) => clamp((now - from) / ms, 0, 1);
    typeAt ??= now;
    if (flight) {
      const { from, to } = flight;
      const p = part(flight.at, flight.ms);
      const e = 1 - (1 - p) ** 3;
      if (p >= 1) flight = null;
      setView(p >= 1 ? to : { k: from.k + (to.k - from.k) * e, x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e });
    }
    if (hop && now - hop.at >= HOP_MS) hop = null;
    rings = rings.filter((r) => now - r.at < RING_MS);
    const m = { type: part(typeAt, TYPE_MS), lock: part(lockAt, LOCK_MS), trails: part(trailAt, TRAIL_MS), flow: part(trailAt + TRAIL_MS, FLOW_MS) };
    painter.paint(shown, { ...m, hop: hop && { ...hop, t: part(hop.at, HOP_MS) }, rings: rings.map((r) => ({ i: r.i, t: (now - r.at) / RING_MS })), sign: sign(), moving: !!flight || dragging() });
    if (flight || hop || rings.length || m.type < 1 || m.lock < 1 || (at() >= 0 && m.flow < 1)) wake();
  }
  // Draw once more at the end of a drag.
  createEffect(on(dragging, wake, { defer: true }));
  createEffect(() => {
    const l = geo();
    shown = l && { l, v: view(), ...links(), ...marks(), noted: noted().files, notedFolders: noted().folders, picked: picked(), aim: aim(), at: at(), here: here(), lit: lit(), over: over(), folders: folders(), names: names() };
    if (!list()) wake();
  });

  function fly(to: View, ms = FLY_MS) {
    if (reducedMotion()) {
      flight = null;
      setView(to);
      return;
    }
    flight = { from: view(), to, at: performance.now(), ms };
    place();
    wake();
  }

  let drawn: { l: MapLayout; files: readonly GeoFile[] } | null = old?.l ? { l: old.l, files: old.data.files } : null;
  createEffect(
    on(geo, (l) => {
      if (!l) return;
      hop = null;
      rings = [];
      setOver(-1);
      if (drawn) {
        // After a resize or new data, keep the same place in view.
        const was = drawn;
        const hand = files()[at()]?.path;
        const to = carry(was.l, goal(), l, (i) => byPath().get(was.files[i].path) ?? -1, was.files.findIndex((f) => f.path === hand));
        flight = null;
        setView(to);
      } else {
        setView(HOME);
        typeAt = reducedMotion() ? -Infinity : null;
      }
      drawn = { l, files: files() };
    }),
  );

  createEffect(on(inHand, (i) => i >= 0 && (lockAt = begin())));
  createEffect(on(at, (i) => i >= 0 && (trailAt = begin())));

  // While the agent works, its sign and comet move.
  const tick = createTicker(110, () => here() >= 0 && !list() && !reducedMotion());
  const sign = () => {
    if (here() < 0 || reducedMotion()) return "";
    const signs = GLY[VERB[chat()?.thread().status?.kind ?? "think"][0]];
    return signs[tick() % signs.length];
  };
  createEffect(on(tick, wake, { defer: true }));
  createEffect(
    on(
      () => [app.sessions.currentId(), last()] as const,
      ([id, path], was) => {
        const to = byPath().get(path ?? "");
        if (!was || was[0] !== id || path === was[1] || to === undefined || reducedMotion()) return;
        const from = byPath().get(was[1] ?? "");
        const now = performance.now();
        if (from !== undefined) hop = { a: from, b: to, at: now };
        rings.push({ i: to, at: from === undefined ? now : now + HOP_MS });
        wake();
      },
    ),
  );

  // Size and look

  let ready = false;
  /** Sizes in page pixels, sharp in compact density too. */
  function fit() {
    const w = box.clientWidth;
    const h = box.clientHeight;
    if (!ready || !painter || w < 40 || h < 40) return;
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    painter.resize(w, h, (box.getBoundingClientRect().width / w) * devicePixelRatio);
    if (size().w !== w || size().h !== h) setSize({ w, h });
    // Draw at once: resizing clears the canvas.
    cancelAnimationFrame(raf);
    frame(performance.now());
  }
  onMount(() => {
    painter = createMapPainter(canvas);
    let sizing: ReturnType<typeof setTimeout> | undefined;
    const later = () => {
      clearTimeout(sizing);
      sizing = setTimeout(fit, size().w ? 80 : 0);
    };
    const sized = new ResizeObserver(later);
    sized.observe(box);
    // The screen's scaling can change without a resize.
    addEventListener("resize", later);
    const looked = new MutationObserver(() => {
      painter!.recolour();
      fit();
    });
    looked.observe(document.documentElement, { attributes: true, attributeFilter: ["data-look", "data-accent", "data-density"] });
    const family = getComputedStyle(canvas).getPropertyValue("--ui").trim() || "monospace";
    void Promise.allSettled([document.fonts.load(`11px ${family}`), document.fonts.load(`600 11px ${family}`)]).then(() => {
      ready = true;
      fit();
    });
    const onWheel = (e: WheelEvent) => {
      const l = geo();
      if (!l) return;
      e.preventDefault();
      const [x, y] = spot(e);
      // A pinch on a touchpad comes as a wheel with ctrl held, in small steps.
      fly(zoomAt(l, goal(), x, y, Math.exp(-clamp(e.deltaY * (e.ctrlKey ? 5 : 1), -120, 120) * 0.0022)), 140);
    };
    pane.addEventListener("wheel", onWheel, { passive: false });
    const onShift = (e: KeyboardEvent) => e.key === "Shift" && setShift(e.type === "keydown");
    const onBlur = () => setShift(false);
    addEventListener("keydown", onShift);
    addEventListener("keyup", onShift);
    addEventListener("blur", onBlur);
    onCleanup(() => {
      sized.disconnect();
      looked.disconnect();
      clearTimeout(sizing);
      removeEventListener("resize", later);
      removeEventListener("keydown", onShift);
      removeEventListener("keyup", onShift);
      removeEventListener("blur", onBlur);
    });
  });
  onCleanup(() => {
    asked++;
    clearTimeout(again);
    clearTimeout(rest);
    cancelAnimationFrame(raf);
    painter = undefined;
    if (root() && data()) kept = { project: project(), data: data()!, l: geo(), view: goal(), pinned: pinned() };
  });

  // Moving and picking

  const spot = (e: MouseEvent): [number, number] => {
    const r = pane.getBoundingClientRect();
    const zoom = pane.clientWidth / r.width;
    return [(e.clientX - r.left) * zoom, (e.clientY - r.top) * zoom];
  };
  const folderAt = (x: number, y: number) => folders().find(({ box: b }) => x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3])?.folder ?? -1;

  let rest: ReturnType<typeof setTimeout> | undefined;
  function point(i: number) {
    if (i === aim()) return;
    clearTimeout(rest);
    batch(() => {
      setAim(i);
      setCur(-1);
    });
    if (i >= 0 && pinned() < 0) rest = setTimeout(() => setCur(i), REST_MS);
  }
  /** Pins this file's card. An unsaved note keeps the old one open. */
  function pin(i: number, several?: ReadonlySet<number>): boolean {
    if (writing() !== "words") {
      show(i, several);
      return true;
    }
    const area = card?.querySelector("textarea");
    if (area) setList(false);
    area?.focus();
    return false;
  }
  function show(i: number, several: ReadonlySet<number> = new Set()) {
    clearTimeout(rest);
    batch(() => {
      setPinned(i);
      setCur(-1);
      setAim(-1);
      setPicked(several);
    });
  }
  /** Pins a file's card, and zooms in where files are close. */
  function go(i: number) {
    if (!pin(i)) return;
    setList(false);
    const l = geo();
    const to = l && (closer(l, goal(), i) ?? bringIn(l, goal(), i));
    if (to) fly(to);
  }
  const close = () => {
    show(-1);
    pane.focus({ preventScroll: true });
  };

  let grip: { x: number; y: number; v: View } | null = null;
  let moved = false;
  const onDown = (e: PointerEvent) => {
    moved = false;
    if (e.button || view().k <= 1.01) return;
    const [x, y] = spot(e);
    grip = { x, y, v: view() };
  };
  const onMove = (e: PointerEvent) => {
    const l = geo();
    if (!l) return;
    const [x, y] = spot(e);
    if (grip && e.buttons & 1) {
      if (!dragging()) {
        if (Math.hypot(x - grip.x, y - grip.y) < 4) return;
        moved = true;
        flight = null;
        pane.setPointerCapture(e.pointerId);
        point(-1);
        setDragging(true);
      }
      setView(held(l, { k: grip.v.k, x: grip.v.x + x - grip.x, y: grip.v.y + y - grip.y }));
      return;
    }
    const f = folderAt(x, y);
    setOver(f);
    point(f >= 0 ? -1 : fileAt(l, view(), names(), x, y));
  };
  const onUp = () => {
    grip = null;
    setDragging(false);
  };
  const onLeave = () => {
    if (dragging()) return;
    setOver(-1);
    point(-1);
  };
  const onClick = (e: MouseEvent) => {
    const l = geo();
    if (moved || !l) return;
    const [x, y] = spot(e);
    const f = folderAt(x, y);
    if (f >= 0) return fly(toFolder(l, f));
    const i = fileAt(l, view(), names(), x, y);
    if (i < 0) return void pin(-1);
    if (!e.shiftKey) return go(i);
    const several = new Set(picked());
    if (pinned() >= 0) several.add(pinned());
    if (several.has(i) && several.size > 1) several.delete(i);
    else several.add(i);
    pin(several.has(i) ? i : [...several][0], several);
  };

  const onKey = (e: KeyboardEvent) => {
    const l = geo();
    if (!l || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Escape") {
      if (at() >= 0) pin(-1);
      else if (goal().k > 1.01) fly(HOME);
      else return;
      // Stops the key here, so it does not stop the agent.
      return e.preventDefault();
    }
    if (e.target !== pane) return;
    const way = WAYS[e.key];
    if (way) {
      const i = at() >= 0 ? step(l, at(), ...way) : l.folders[0].files[0];
      const to = bringIn(l, goal(), i);
      if (pin(-1)) setCur(i);
      if (to) fly(to);
    } else if (e.key === "Enter" && at() >= 0) {
      if (cur() >= 0) go(cur());
      else open(pinned());
    } else if (e.key === "+" || e.key === "=") fly(zoomAt(l, goal(), l.w / 2, l.h / 2, 1.5), 200);
    else if (e.key === "-") fly(zoomAt(l, goal(), l.w / 2, l.h / 2, 1 / 1.5), 200);
    else if (e.key === "0") fly(HOME);
    else return;
    e.preventDefault();
  };
  const onFind = (e: KeyboardEvent) => {
    if (e.key === "Enter" && hits()?.length && !list()) {
      go(hits()![0]);
      pane.focus({ preventScroll: true });
    } else if (e.key === "Escape" && query()) setQuery("");
    else return;
    e.preventDefault();
  };
  const open = (i: number) => void ws.openFile(files()[i].path);

  // From "show on the map" in the chat.
  createEffect(() => {
    const path = app.map.focus();
    if (!path || !geo()) return;
    const i = byPath().get(path);
    if (i === undefined && !fresh()) return;
    untrack(() => {
      app.map.seen();
      if (i === undefined) toast(t("{name} is not on the map", { name: basename(path) }));
      else go(i);
    });
  });

  // Card

  function place() {
    const l = geo();
    const i = at();
    if (!card || !l || i < 0) return;
    // On its way to another view, the card already goes where the file will be.
    const v = goal();
    const near = flight ? namesAt(l, v, folderNames(l, v, aim())) : names();
    const dot = (j: number): Box => {
      const [x, y] = screen(l, v, j);
      return [x - 6, y - 6, x + 6, y + 6];
    };
    const avoid = [...near.filter((n) => n.strong).map((n) => ({ box: n.box, cost: n.i === i ? 1000 : 30 })), ...[...links().uses[i], ...links().usedBy[i]].map((j) => ({ box: dot(j), cost: 12 }))];
    const p = cardSpot(l, v, i, card.offsetWidth, card.offsetHeight, avoid);
    card.style.left = `${p.left}px`;
    card.style.top = `${p.top}px`;
  }
  createEffect(on([at, geo, picked, data], place));
  createEffect(on(view, () => flight || place()));
  const cardRef = (el: HTMLDivElement) => {
    card = el;
    const sized = new ResizeObserver(place);
    sized.observe(el);
    onCleanup(() => {
      sized.disconnect();
      card = undefined;
    });
  };

  // Around the map

  const count = () => links().uses.reduce((n, u) => n + u.length, 0);
  const summary = () => {
    if (hits()) return tn(hits()!.length, "{n} match", "{n} matches");
    const n = files().length;
    return `${tn(n, "{n} file", "{n} files", { n: fmtNumber(n) + (data()?.cut ? "+" : "") })} · ${tn(count(), "{n} link", "{n} links", { n: fmtNumber(count()) })}`;
  };
  const empty = () => (!root() ? t("Open a folder to see its map.") : !inTauri() ? t("The map runs in the desktop app.") : data() && !files().length ? t("No files here yet.") : "");
  const loading = createTicker(110, () => slow() && !data() && !reducedMotion());
  const described = (i: number) => {
    const n = data()!.notes.filter((x) => x.on.includes(i)).length;
    return [files()[i].path, ...(n ? [tn(n, "{n} note", "{n} notes")] : [])].join(", ");
  };

  return (
    <div class="mapv" role="region" aria-label={t("Project map")}>
      <Show when={files().length}>
        <div class="edbar">
          <div class="seg" role="group" aria-label={t("view")}>
            <button aria-pressed={!list()} onClick={() => setList(false)}>
              {t("map")}
            </button>
            <button aria-pressed={list()} onClick={() => setList(true)}>
              {t("notes")} <span class="n">{data()!.notes.length}</span>
            </button>
          </div>
          <input
            class="sin mapq"
            value={query()}
            placeholder={t("Find a file or note")}
            aria-label={t("Find a file or note")}
            onInput={(e) => {
              setQuery(e.currentTarget.value);
              if (writing() !== "words") show(-1);
            }}
            onKeyDown={onFind}
          />
          <span class="sp" />
          <span class="cnt" aria-live="polite">
            {summary()}
          </span>
        </div>
      </Show>
      <div class="mapbox" ref={box} hidden={list()} classList={{ picking: shift() && pinned() >= 0 }} onKeyDown={onKey}>
        <div
          class="mappane"
          ref={pane}
          role="listbox"
          aria-label={t("project files")}
          aria-activedescendant={at() >= 0 ? "mapfile" : undefined}
          tabindex={geo() ? 0 : -1}
          style={{ cursor: dragging() ? "grabbing" : over() >= 0 ? "zoom-in" : aim() >= 0 ? "pointer" : view().k > 1.01 ? "grab" : "default" }}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          onPointerLeave={onLeave}
          onClick={onClick}
        >
          <canvas ref={canvas} aria-hidden="true" />
          <Show when={at() >= 0 && data()}>
            <div class="sr" role="option" id="mapfile" aria-selected="true">
              {described(at())}
            </div>
          </Show>
        </div>
        <Show when={view().k > 1.01}>
          <button class="btn mapfit" onClick={() => fly(HOME)}>
            {t("whole map")}
          </button>
        </Show>
        <Show when={data() && at() >= 0}>
          <MapCard
            ref={cardRef}
            data={data()!}
            usedBy={links().usedBy}
            i={at()}
            picked={[...picked()]}
            pinned={cur() < 0}
            told={marks().told.has(at())}
            opened={marks().opened.has(at())}
            changed={done().changed.get(files()[at()].path) ?? null}
            project={project()}
            dock={size().w < 520}
            onAim={setAim}
            onGo={go}
            onOpen={open}
            onClose={close}
            onNotes={() => void load()}
          />
        </Show>
        <Switch>
          <Match when={empty()}>
            <div class="empty sm">{empty()}</div>
          </Match>
          <Match when={!data() && error()}>
            <div class="mapmsg">
              <span>{error()}</span>
              <button
                class="btn"
                onClick={() => {
                  setError("");
                  void load();
                }}
              >
                {t("try again")}
              </button>
            </div>
          </Match>
          <Match when={!data() && slow()}>
            <div class="mapmsg" role="status">
              <span class="agi" aria-hidden="true">
                {GLY.read[loading() % GLY.read.length]}
              </span>
              {verbOf("map")}
            </div>
          </Match>
        </Switch>
      </div>
      <Show when={list() && data()}>
        <MapNotes data={data()!} project={project()} query={query()} onGo={go} onNotes={() => void load()} />
      </Show>
      <Show when={files().length && !list()}>
        <div class="maplg">
          <span>
            <b class="a">o</b> {t("opened")}
          </span>
          <span>
            <b class="inv">o</b> {t("changed")}
          </span>
          <span>
            <b class="a">( )</b> {t("told to the agent")}
          </span>
          <span>
            <b>◆</b> {t("has a note")}
          </span>
          <span class="opt">
            <b class="m">• o O @</b> {t("by links")}
          </span>
          <span class="sp" />
          <span class="opt">{t("scroll to zoom")}</span>
        </div>
      </Show>
    </div>
  );
}
