// The Map tab: data, pointer, wheel, keys, card and notes. mapdraw.ts draws, mapgeo.ts places.

import { For, Match, Show, Switch, batch, createEffect, createMemo, createSignal, on, onCleanup, onMount, untrack, type JSX } from "solid-js";
import type { MapData, StatusKind } from "../../../sidecar/protocol.ts";
import { errText } from "../../lib/errtext";
import { fmtNumber, t, tn } from "../../lib/i18n";
import { createMapPainter, letterOf, type Scene } from "../../lib/mapdraw";
import { findFiles } from "../../lib/mapfind";
import { HOME, atHome, bringIn, carry, closer, covers, fileAt, fileNames, folderNames, grow, held, layout, linksOf, nearby, sameFiles, screen, seatFor, seatSpot, step, toFolder, zoomAt, type Box, type FolderName, type GeoFile, type MapLayout, type Seat, type View } from "../../lib/mapgeo";
import { noteMarks } from "../../lib/mapnote";
import { meetings, type Meeting } from "../../lib/mapothers";
import { reachOf, testsOf } from "../../lib/mapreach";
import { createReplay } from "../../lib/mapreplay";
import { filesAfter, routeOf, walked } from "../../lib/maproute";
import { aboutFiles, sameItems, sessionFiles, type SessionFiles } from "../../lib/mapsession";
import { createTicker, reducedMotion } from "../../lib/motion";
import { isMac } from "../../lib/os";
import { basename } from "../../lib/paths";
import { inTauri } from "../../lib/platform";
import { toast } from "../../lib/toast";
import type { AppState } from "../../state";
import { GLY, VERB, verbOf } from "../chat/StatusLine";
import { MapCard } from "./MapCard";
import { MapKeys } from "./MapKeys";
import { MapNotes } from "./MapNotes";
import { MeetCard, pathList } from "./MeetCard";
import { writing } from "./NoteForm";
import { followSessions } from "./others";
import { ReachCard } from "./ReachCard";
import { RouteBar } from "./RouteBar";

const TYPE_MS = 900;
const LOCK_MS = 160;
const TRAIL_MS = 260;
const FLOW_MS = 1800;
const HOP_MS = 520;
const RING_MS = 750;
/** Time for one step of a change. */
const WAVE_MS = 380;
const FLY_MS = 460;
/** Small motions are drawn this far apart at least. Only the map itself follows every frame of a fast screen. */
const CALM_MS = 6;
/** Time for the card to move aside. */
const ASIDE_MS = 220;
/** How long the pointer rests before a card opens. */
const REST_MS = 280;
/** Collects file changes for this long. */
const AGAIN_MS = 1200;
/** With more files on screen there is no room for names. */
const NAMED_MAX = 1200;
/** Limits for the route and the meeting lines on the map. */
const WAY_MAX = 25;
const MEETS_MAX = 12;
const WAYS: Record<string, [number, number]> = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] };

/** What the tab showed when it was closed. */
let kept: { project: string; data: MapData; l: MapLayout | null; view: View; pinned: number } | null = null;

const NONE: ReadonlySet<number> = new Set();
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every((x) => b.has(x));
const sameDone = (a: SessionFiles, b: SessionFiles) =>
  a.last === b.last && sameSet(a.told, b.told) && sameSet(a.opened, b.opened) && a.changed.size === b.changed.size && [...a.changed].every(([p, [x, y]]) => b.changed.get(p)?.[0] === x && b.changed.get(p)?.[1] === y);

export function MapView(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const ws = app.ws;
  const root = () => ws.project()?.root ?? null;
  const project = () => app.projectRoot() ?? root() ?? "";
  const old = untrack(() => (root() && kept?.project === project() ? kept : null));

  // The sky may have read it already.
  const [data, setData] = createSignal<MapData | null>(old?.data ?? untrack(() => app.map.latest(root() ?? "") ?? null));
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
  /** The pointer moves over the card with shift held. Shift alone does not count. */
  const [picking, setPicking] = createSignal(false);
  /** The card follows a change through the files that use it. */
  const [reaching, setReaching] = createSignal(false);
  /** The open meeting, kept by session and file. */
  const [meeting, setMeeting] = createSignal<string | null>(null);
  /** The help is open. */
  const [help, setHelp] = createSignal(false);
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

  const items = createMemo(() => aboutFiles(chat()?.thread().items ?? []), [], { equals: sameItems });
  const sofar = createMemo(() => sessionFiles(items(), root() ?? ""), undefined, { equals: sameDone });
  const route = createMemo(() => routeOf(items(), root() ?? ""));
  const replay = createReplay(() => route().stops);
  /** Stops of the route up to now or the replay. */
  const gone = createMemo(() => (replay.at() === null ? route().stops : route().stops.slice(0, replay.at()! + 1)));
  const done = createMemo(() => (replay.at() === null ? sofar() : filesAfter(route(), gone().length)), undefined, { equals: sameDone });
  const numbers = (paths: Iterable<string>) => new Set([...paths].flatMap((p) => byPath().get(p) ?? []));
  const marks = createMemo(() => {
    const opened = numbers(done().opened);
    return { told: new Set([...numbers(done().told)].filter((i) => !opened.has(i))), opened, changed: numbers(done().changed.keys()) };
  });
  const noted = createMemo(() => noteMarks(data()?.notes ?? [], (i) => geo()?.spots[i]?.folder ?? -1));
  /** The file the agent works on now, or at this stop of the replay. */
  const last = () => (replay.at() !== null ? (walked(gone()).at(-1) ?? null) : running() ? sofar().last : null);
  const here = createMemo(() => byPath().get(last() ?? "") ?? -1);
  /** A message with the map is being typed. */
  const typing = () => !!chat()?.mapPick() && !chat()!.mapEdit().off;
  /** Files the message sends, and files left out. Null: nothing. */
  const draft = createMemo(() => {
    const c = chat();
    if (!c || !typing() || replay.at() !== null) return null;
    const [going, left] = [numbers(c.mapFiles()), numbers(c.mapEdit().without)];
    return going.size || left.size ? { going, left } : null;
  });

  const reach = createMemo(() => (reaching() && pinned() >= 0 ? reachOf(links().usedBy, pinned()) : null));
  const tests = createMemo(() => new Set(reach() ? testsOf(files(), links().usedBy, pinned()) : []));

  const work = followSessions(app);
  const others = createMemo(() => {
    const letters = new Map<number, string>();
    for (const o of work().others) for (const i of numbers(o.files)) letters.set(i, (letters.get(i) ?? "") + o.letter);
    return letters;
  });
  /** Files this session changed, from git and the chat. */
  const mine = createMemo(() => {
    const steps = [...sofar().changed.keys()];
    if (work().mine) return new Set([...work().mine!, ...steps]);
    const open = new Set(ws.status()?.files.map((x) => x.path));
    return new Set(steps.filter((p) => open.has(p)));
  });
  const meets = createMemo(() => meetings(files(), mine(), work().others));
  const keyOf = (m: Meeting) => `${m.other.id}\n${files()[m.mine].path}`;
  const nth = createMemo(() => (meeting() === null ? -1 : meets().findIndex((m) => keyOf(m) === meeting())));
  const met = () => meets()[nth()];

  const hits = createMemo(() => (data() ? findFiles(data()!, links().degree, query()) : null));
  /** Files that share a note with this one. */
  const kin = (i: number) => data()!.notes.flatMap((n) => (n.on.length <= 12 && n.on.includes(i) ? n.on : []));
  const lit = createMemo<ReadonlySet<number> | null>(() => {
    const i = at();
    if (met()) return new Set([met()!.mine, ...met()!.theirs]);
    if (reach()) return new Set(reach()!.keys());
    if (i >= 0) return new Set([i, ...links().uses[i], ...links().usedBy[i], ...kin(i)]);
    if (hits()) return new Set(hits());
    return draft() && new Set([...draft()!.going, ...draft()!.left]);
  });
  /** The route, while nothing else is open. */
  const way = createMemo(() => (lit() && replay.at() === null ? [] : walked(gone()).flatMap((p) => byPath().get(p) ?? []).slice(-WAY_MAX)));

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
    const i = met()?.mine ?? at();
    const byLinks = (ids: Iterable<number>) => [...ids].sort((a, b) => degree[b] - degree[a]);
    if (met()) [i, ...met()!.theirs].forEach((j, k) => ask(j, 1000 - k));
    else if (reach()) {
      ask(i, 1000);
      byLinks(tests()).forEach((j, k) => ask(j, 800 - k));
      byLinks([...reach()!].flatMap(([j, far]) => (far === 1 ? [j] : []))).slice(0, 14).forEach((j, k) => ask(j, 700 - k));
    } else if (i >= 0) {
      ask(i, 1000);
      [...uses[i], ...usedBy[i]].sort((a, b) => degree[b] - degree[a]).slice(0, 16).forEach((j, k) => ask(j, 700 - k));
      kin(i).forEach((j) => ask(j, 600));
      nearby(l, v, i).forEach((j, k) => ask(j, 400 - k));
    } else if (hits()) hits()!.slice(0, 48).forEach((j, k) => ask(j, 500 - k));
    else if (draft()) [...draft()!.going, ...draft()!.left].forEach((j, k) => ask(j, 900 - k));
    else marks().opened.forEach((j) => ask(j, marks().changed.has(j) ? 901 : 900));
    if (here() >= 0) ask(here(), 2000);
    if (aim() >= 0) ask(aim(), 3000);
    let fill: number[] = [];
    if (i < 0 && !hits() && !draft()) {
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
    [...marks().told, ...(draft()?.going ?? []), ...(draft()?.left ?? [])].forEach((j) => need(j, 5.5));
    others().forEach((who, j) => need(j, 4 + who.length * 3));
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
  let painted: { s: Scene; at: number } | null = null;
  let raf = 0;
  /** `ahead`: the card waits where its file will be. */
  let flight: { from: View; to: View; at: number; ms: number; ahead: boolean } | null = null;
  let hop: { a: number; b: number; at: number; ms: number } | null = null;
  let rings: { i: number; at: number }[] = [];
  /** Start time of each motion. Null: next frame. */
  let typeAt: number | null = -Infinity;
  let lockAt = -Infinity;
  let trailAt = -Infinity;
  let waveAt = -Infinity;
  /** How many steps the change has gone. */
  const furthest = createMemo(() => [...(reach()?.values() ?? [])].reduce((a, b) => Math.max(a, b), 0));
  const begin = () => (reducedMotion() ? -Infinity : performance.now());
  /** The view, or where it is flying to. */
  const goal = () => flight?.to ?? view();

  const wake = () => void (raf ||= requestAnimationFrame(frame));
  function frame(now: number) {
    raf = 0;
    if (!shown || !painter || list()) return;
    if (shown === painted?.s && !flight && now - painted.at < CALM_MS) return wake();
    const part = (from: number, ms: number) => clamp((now - from) / ms, 0, 1);
    typeAt ??= now;
    if (flight) {
      const { from, to } = flight;
      const p = part(flight.at, flight.ms);
      const e = 1 - (1 - p) ** 3;
      if (p >= 1) flight = null;
      setView(p >= 1 ? to : { k: from.k + (to.k - from.k) * e, x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e });
    }
    if (hop && now - hop.at >= hop.ms) hop = null;
    rings = rings.filter((r) => now - r.at < RING_MS);
    const wave = (now - waveAt) / WAVE_MS;
    const m = { type: part(typeAt, TYPE_MS), lock: part(lockAt, LOCK_MS), trails: part(trailAt, TRAIL_MS), flow: part(trailAt + TRAIL_MS, FLOW_MS), wave: wave < furthest() + 1 ? wave : Infinity };
    painter.paint(shown, { ...m, hop: hop && { ...hop, t: part(hop.at, hop.ms) }, rings: rings.map((r) => ({ i: r.i, t: (now - r.at) / RING_MS })), sign: sign(), moving: !!flight || dragging() });
    painted = { s: shown, at: now };
    if (flight || hop || rings.length || m.type < 1 || m.lock < 1 || (at() >= 0 && m.flow < 1) || (reach() && m.wave < Infinity)) wake();
  }
  /** Lines between files where sessions meet. */
  const lines = (): [number, number][] => {
    if (met()) return met()!.theirs.slice(0, WAY_MAX).map((j) => [met()!.mine, j]);
    return lit() || replay.at() !== null ? [] : meets().slice(0, MEETS_MAX).map((m) => [m.mine, m.theirs[0]]);
  };
  // Draw once more at the end of a drag.
  createEffect(on(dragging, wake, { defer: true }));
  createEffect(() => {
    const l = geo();
    shown = l && { l, v: view(), ...links(), ...marks(), noted: noted().files, notedFolders: noted().folders, picked: picked(), going: draft()?.going ?? NONE, left: draft()?.left ?? NONE, reach: reach(), tests: tests(), way: way(), others: others(), meets: lines(), aim: aim(), at: at(), here: here(), lit: lit(), over: over(), folders: folders(), names: names() };
    if (!list()) wake();
  });

  function fly(to: View, ms = FLY_MS, ahead = false) {
    if (ahead) seat = null;
    if (reducedMotion()) {
      flight = null;
      setView(to);
      return;
    }
    flight = { from: view(), to, at: performance.now(), ms, ahead };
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

  createEffect(on(reach, (r) => r && (waveAt = begin())));
  createEffect(on(inHand, (i) => i >= 0 && (lockAt = begin())));
  createEffect(on(at, (i) => i >= 0 && (trailAt = begin())));

  // While the agent works, its sign and comet move.
  const tick = createTicker(110, () => here() >= 0 && !list() && !reducedMotion());
  const sign = () => {
    if (here() < 0 || reducedMotion()) return "";
    const played = replay.at() === null ? undefined : route().stops[replay.at()!];
    const kind: StatusKind = !played ? (chat()?.thread().status?.kind ?? "think") : played.kind === "grep" || played.kind === "glob" ? "search" : (played.kind as StatusKind);
    const signs = GLY[VERB[kind][0]];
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
        const ms = HOP_MS * (replay.at() === null ? 1 : replay.pace());
        if (from !== undefined) hop = { a: from, b: to, at: now, ms };
        rings.push({ i: to, at: from === undefined ? now : now + ms });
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
    painter.resize(w, h, (box.getBoundingClientRect().width / w) * devicePixelRatio);
    if (size().w !== w || size().h !== h) setSize({ w, h });
    // Draw at once: resizing clears the canvas.
    painted = null;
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
      // Scrolling on the card moves the map, unless the card scrolls.
      for (let el = e.target as Element; el !== box; el = el.parentElement!) if (el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)) return;
      e.preventDefault();
      // Shift scrolls sideways, alt up and down.
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return slide(-(e.deltaX || e.deltaY), 0);
      if (e.altKey) {
        alted = true;
        return slide(0, -(e.deltaY || e.deltaX));
      }
      const [x, y] = spot(e);
      const ctrl = e.ctrlKey || e.metaKey;
      // A touchpad pinch is a ctrl wheel with small steps.
      const by = clamp(e.deltaY * (ctrl ? 5 : 1), -120, 120) * (ctrl && Math.abs(e.deltaY) >= 50 ? 2.5 : 1);
      fly(zoomAt(l, goal(), x, y, Math.exp(-by * 0.0022)), 140);
    };
    box.addEventListener("wheel", onWheel, { passive: false });
    const onMod = (e: KeyboardEvent) => {
      if (e.key === "Shift" && e.type === "keyup") setPicking(false);
      if (e.key !== "Alt" || e.type === "keydown" || !alted) return;
      // Stops Alt from opening the window's menu after a click or scroll.
      e.preventDefault();
      alted = false;
    };
    const onBlur = () => setPicking(false);
    addEventListener("keydown", onMod);
    addEventListener("keyup", onMod);
    addEventListener("blur", onBlur);
    onCleanup(() => {
      sized.disconnect();
      looked.disconnect();
      clearTimeout(sizing);
      removeEventListener("resize", later);
      removeEventListener("keydown", onMod);
      removeEventListener("keyup", onMod);
      removeEventListener("blur", onBlur);
    });
  });
  onCleanup(() => {
    asked++;
    replay.stop();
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
      setReaching(false);
      setMeeting(null);
      if (i >= 0) replay.stop();
    });
  }
  /** Gives the map the focus, or Escape would stop the agent. */
  const focus = () => pane.focus({ preventScroll: true });
  /** Pins a file's card, and zooms in where files are close. */
  function go(i: number) {
    if (!pin(i)) return;
    setList(false);
    focus();
    const l = geo();
    const to = l && (closer(l, goal(), i) ?? bringIn(l, goal(), i));
    if (to) fly(to, FLY_MS, true);
  }
  const close = () => {
    show(-1);
    focus();
  };
  /** Opens the next meeting on the whole map. */
  function meet() {
    const m = meets()[(nth() + 1) % meets().length];
    if (!pin(-1)) return;
    setList(false);
    setQuery("");
    setMeeting(keyOf(m));
    focus();
    fly(HOME, FLY_MS, true);
  }
  /** Shows what a change to the open file can break, and goes back. */
  let before = HOME;
  function follow(on: boolean) {
    if (on && writing() === "words") return void pin(-1);
    if (on) before = goal();
    setReaching(on);
    focus();
    fly(on ? HOME : before, FLY_MS, true);
  }
  /** Plays the route again on the whole map. */
  function play() {
    if (replay.at() !== null) return replay.stop();
    if (!pin(-1)) return;
    setList(false);
    setQuery("");
    fly(HOME, 260);
    focus();
    replay.play();
  }
  // The agent went on or the session changed.
  createEffect(on([running, app.sessions.currentId], replay.stop, { defer: true }));
  /** Adds the file to the message or leaves it out. */
  function along(i: number) {
    if (typing()) return chat()!.toggleMapFile(files()[i].path);
    toast(chat()?.mapPick() ? t("The map is off for this message. Turn it on again above the message box.") : t("Type a message first. Then this sends the file along with it."));
  }
  /** Adds text to the message box without sending it. */
  function ask(words: string) {
    const c = chat();
    if (!c) return;
    c.setDraft([c.draft().trimEnd(), words].filter(Boolean).join("\n"));
    app.actions.show("chat", true);
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus());
  }
  const askForTests = (i: number) => ask(t("Run the tests for {file}: {tests}", { file: files()[i].path, tests: testsOf(files(), links().usedBy, i).map((j) => files()[j].path).join(", ") }));
  const tellMeeting = () => {
    const m = met()!;
    const what = { title: m.other.title, a: files()[m.mine].path, b: pathList(m.theirs.map((j) => files()[j].path)) };
    ask(
      m.how === "same"
        ? t("Another session, “{title}”, changed {b} too. Check that both changes fit together.", what)
        : m.how === "uses"
          ? t("Another session, “{title}”, changed {b}, which {a} uses. Check that your change still fits.", what)
          : t("Another session, “{title}”, changed {b}, which uses {a}. Check that your change still fits.", what),
    );
  };

  /** Moves the map by pixels. */
  function slide(dx: number, dy: number) {
    const l = geo();
    const g = goal();
    if (l) fly(held(l, { k: g.k, x: g.x + dx, y: g.y + dy }), 120);
  }

  // Drag with the left or middle button. Starts after 4 px, so clicks still work.
  let grip: { x: number; y: number; v: View } | null = null;
  let moved = false;
  /** Alt was used with the mouse and is still down. */
  let alted = false;
  const onDown = (e: PointerEvent) => {
    moved = false;
    if (e.button > 1) return;
    const [x, y] = spot(e);
    grip = { x, y, v: view() };
  };
  const onMove = (e: PointerEvent) => {
    const l = geo();
    if (!l) return;
    const [x, y] = spot(e);
    if (grip && e.buttons & 5) {
      if (!dragging()) {
        if (Math.hypot(x - grip.x, y - grip.y) < 4) return;
        // From the current view, also while it flies.
        grip = { x, y, v: view() };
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
  /** Files of the last two clicks. A double click needs the same file twice. */
  let clicked: [number | null, number | null] = [null, null];
  const onClick = (e: MouseEvent) => {
    const l = geo();
    if (moved || !l) return;
    const [x, y] = spot(e);
    const f = folderAt(x, y);
    const i = f >= 0 ? -1 : fileAt(l, view(), names(), x, y);
    clicked = [clicked[1], f >= 0 ? null : i];
    if (f >= 0) return fly(toFolder(l, f));
    if (i < 0) return void pin(-1);
    // On a Mac, ctrl and click is a right click.
    if (isMac() ? e.metaKey : e.ctrlKey) return along(i);
    if (e.altKey) {
      alted = true;
      if (pin(i)) follow(true);
      return;
    }
    if (!e.shiftKey) return go(i);
    const several = new Set(picked());
    if (pinned() >= 0) several.add(pinned());
    if (several.has(i) && several.size > 1) several.delete(i);
    else several.add(i);
    pin(several.has(i) ? i : [...several][0], several);
  };

  const onDouble = () => {
    const [a, b] = clicked;
    if (moved || b === null || a !== b) return;
    if (b >= 0) open(b);
    else fly(HOME);
  };

  const onKey = (e: KeyboardEvent) => {
    const l = geo();
    if (!l || list() || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Escape") {
      if (help()) setHelp(false);
      else if (replay.at() !== null) replay.stop();
      else if (reaching()) follow(false);
      else if (at() >= 0 || met()) pin(-1);
      else if (!atHome(goal())) fly(HOME);
      else return;
      // Stops the key here, so it does not stop the agent.
      return e.preventDefault();
    }
    if (e.target !== pane) return;
    const way = WAYS[e.key];
    if (way && e.shiftKey) slide(-way[0] * 90, -way[1] * 90);
    else if (way) {
      const i = at() >= 0 ? step(l, at(), ...way) : l.folders[0].files[0];
      const to = bringIn(l, goal(), i);
      if (pin(-1)) setCur(i);
      if (to) fly(to, FLY_MS, true);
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

  /** The card's place beside its file. Chosen once, so it does not jump. */
  let seat: Seat | null = null;
  let seated = "";
  /** Waits where its file will be. */
  let ahead = false;
  function place() {
    const l = geo();
    const i = met()?.mine ?? at();
    if (!card || !l || i < 0) return;
    const [w, h] = [card.offsetWidth, card.offsetHeight];
    const whose = [files()[i].path, reaching(), meeting()].join("\n");
    const was = whose === seated && seat?.dock === l.w < 520 ? seat : null;
    // Scrolled on the way: move with the map from now on.
    const back = ahead && !!flight && !flight.ahead;
    ahead = !!flight?.ahead;
    const to = ahead ? flight!.to : view();
    if (!was || covers(l, to, i, w, h, was)) {
      const next = chooseSeat(l, to, i, w, h, was ? seatSpot(l, to, i, w, h, was) : undefined);
      // No free side: the card stays.
      if (!was || !covers(l, to, i, w, h, next)) seat = next;
    }
    seated = whose;
    const { left, top } = seatSpot(l, to, i, w, h, seat!);
    if (was && (back || seat !== was) && !reducedMotion()) {
      // Start from where the card is now.
      const on = new DOMMatrixReadOnly(getComputedStyle(card).transform);
      card.animate([{ transform: `translate(${card.offsetLeft + on.e - left}px, ${card.offsetTop + on.f - top}px)` }, { transform: "none" }], { duration: ASIDE_MS, easing: "ease-out" });
    }
    card.style.left = `${left}px`;
    card.style.top = `${top}px`;
  }
  /** The best place beside the file, or the nearest one for an open card. */
  function chooseSeat(l: MapLayout, v: View, i: number, w: number, h: number, from?: { left: number; top: number }): Seat {
    const near = v === view() ? names() : namesAt(l, v, folderNames(l, v, aim()));
    /** Mixes the way to another file, 0 to 1. */
    const dot = (j: number, way = 1): Box => {
      const [a, b] = screen(l, v, i);
      const [x, y] = screen(l, v, j).map((to, k) => [a, b][k] + (to - [a, b][k]) * way);
      return [x - 6, y - 6, x + 6, y + 6];
    };
    const avoid = [...near.filter((n) => n.strong).map((n) => ({ box: n.box, cost: n.i === i ? 1000 : 30 })), ...(met() ? met()!.theirs.flatMap((j) => [0.3, 0.5, 0.7, 1].map((t) => ({ box: dot(j, t), cost: 40 }))) : [...links().uses[i], ...links().usedBy[i]].map((j) => ({ box: dot(j), cost: 12 })))];
    return seatFor(l, v, i, w, h, avoid, from);
  }
  /** Whether the pointer is over the card's place. */
  const overCard = (e: MouseEvent) => {
    const [x, y] = spot(e);
    return !!card && x >= card.offsetLeft && y >= card.offsetTop && x <= card.offsetLeft + card.offsetWidth && y <= card.offsetTop + card.offsetHeight;
  };
  createEffect(on([at, geo, picked, data, met, reaching], place));
  createEffect(on(view, place));
  const cardRef = (el: HTMLDivElement) => {
    card = el;
    const sized = new ResizeObserver(place);
    sized.observe(el);
    onCleanup(() => {
      sized.disconnect();
      // The next card may be open already.
      if (card === el) card = undefined;
    });
  };

  // Around the map

  const count = () => links().uses.reduce((n, u) => n + u.length, 0);
  const summary = () => {
    if (hits()) return tn(hits()!.length, "{n} match", "{n} matches");
    const n = files().length;
    return `${tn(n, "{n} file", "{n} files", { n: fmtNumber(n) + (data()?.cut ? "+" : "") })} · ${tn(count(), "{n} link", "{n} links", { n: fmtNumber(count()) })}`;
  };
  /** Text under the map while a message is typed. */
  const going = () => {
    const c = chat();
    if (!draft() || !c) return "";
    const notes = c.mapPick()?.notes ?? 0;
    return t("with this message: {what}", { what: [tn(c.mapFiles().length, "{n} file", "{n} files"), ...(notes ? [tn(notes, "{n} note", "{n} notes")] : [])].join(", ") });
  };
  const empty = () => (!root() ? t("Open a folder to see its map.") : !inTauri() ? t("The map runs in the desktop app.") : data() && !files().length ? t("No files here yet.") : "");
  const loading = createTicker(110, () => slow() && !data() && !reducedMotion());
  const described = (i: number) => {
    const n = data()!.notes.filter((x) => x.on.includes(i)).length;
    return [files()[i].path, ...(n ? [tn(n, "{n} note", "{n} notes")] : [])].join(", ");
  };

  return (
    <div class="mapv" role="region" aria-label={t("Project map")} onKeyDown={onKey}>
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
          <Show when={meets().length}>
            <button class="mlk ovl" onClick={meet}>
              ~ {tn(meets().length, "{n} overlap", "{n} overlaps")}
            </button>
          </Show>
          <span class="cnt" aria-live="polite">
            {summary()}
          </span>
        </div>
      </Show>
      <div class="mapbox" ref={box} hidden={list()} classList={{ picking: picking() }} onPointerMove={(e) => setPicking(e.shiftKey && pinned() >= 0 && overCard(e))}>
        <div
          class="mappane"
          ref={pane}
          role="listbox"
          aria-label={t("project files")}
          aria-activedescendant={at() >= 0 ? "mapfile" : undefined}
          tabindex={geo() ? 0 : -1}
          style={{ cursor: dragging() ? "grabbing" : over() >= 0 ? "zoom-in" : aim() >= 0 ? "pointer" : "grab" }}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          onPointerLeave={onLeave}
          onClick={onClick}
          onDblClick={onDouble}
          onMouseDown={(e) => e.button === 1 && e.preventDefault()}
        >
          <canvas ref={canvas} aria-hidden="true" />
          <Show when={at() >= 0 && data()}>
            <div class="sr" role="option" id="mapfile" aria-selected="true">
              {described(at())}
            </div>
          </Show>
        </div>
        <Show when={!atHome(view())}>
          <button
            class="btn mapfit"
            onClick={() => {
              fly(HOME);
              focus();
            }}
          >
            {t("whole map")}
          </button>
        </Show>
        <Show when={data() && reach()}>
          <ReachCard ref={cardRef} files={files()} usedBy={links().usedBy} i={pinned()} tests={tests().size} dock={size().w < 520} onBack={() => follow(false)} onTests={() => askForTests(pinned())} onClose={close} />
        </Show>
        <Show when={data() && at() >= 0 && !reach()}>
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
            others={work().others.filter((o) => o.files.includes(files()[at()].path))}
            message={typing() ? (chat()!.mapFiles().includes(files()[at()].path) ? "goes" : "stays") : null}
            project={project()}
            dock={size().w < 520}
            onReach={() => follow(true)}
            onMessage={() => chat()?.toggleMapFile(files()[at()].path)}
            onAim={setAim}
            onGo={go}
            onOpen={open}
            onClose={close}
            onNotes={() => void load()}
          />
        </Show>
        <Show when={data() && met()}>
          {(m) => (
            <MeetCard
              ref={cardRef}
              files={files()}
              m={m()}
              i={nth()}
              n={meets().length}
              dock={size().w < 520}
              onAim={setAim}
              onGo={go}
              onNext={meet}
              onTell={tellMeeting}
              onOther={() => void app.sessions.open(m().other.id)}
              onClose={close}
            />
          )}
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
        <Show when={help()}>
          <MapKeys />
        </Show>
      </div>
      <Show when={list() && data()}>
        <MapNotes data={data()!} project={project()} query={query()} onGo={go} onNotes={() => void load()} />
      </Show>
      <Show when={files().length && !list()}>
        <RouteBar
          stops={route().stops}
          at={replay.at()}
          live={running() && route().newest}
          note={going()}
          onPlay={running() ? undefined : play}
          onPick={(i) => {
            const n = byPath().get(route().stops[i].path ?? "");
            if (n !== undefined) go(n);
          }}
        />
        <div class="maplg">
          <div class="lgs">
            <Show when={reach()}>
              <span>
                <b>1</b> {t("uses it")}
              </span>
              <span>
                <b class="m">2 3 …</b> {t("further away")}
              </span>
              <span>
                <b class="t">T</b> {t("a test of it")}
              </span>
            </Show>
            <Show when={draft()}>
              <span>
                <b class="a">{"{ }"}</b> {t("goes with your message")}
              </span>
            </Show>
            {/* Letters of the sessions, the first two with names. */}
            <For each={work().others.slice(0, 2)}>
              {(o) => (
                <span class="ses" data-tip={t("“{title}” changed the files with this letter", { title: o.title })}>
                  <b>{o.letter}</b> {o.title}
                </span>
              )}
            </For>
            <Show when={work().others.length > 2}>
              <span>
                <b>{work().others.slice(2).map((o) => o.letter).join(" ")}</b> {t("other sessions")}
              </span>
            </Show>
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
          </div>
          <button class="mlk" aria-expanded={help()} onClick={() => setHelp(!help())}>
            ? {t("controls")}
          </button>
        </div>
      </Show>
    </div>
  );
}
