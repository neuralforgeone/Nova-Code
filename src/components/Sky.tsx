// The sky above the chat: project files as stars. A click opens the map.

import { Show, createEffect, createMemo, createSignal, on, onCleanup, onMount, type JSX } from "solid-js";
import { isWaiting, type MapData } from "../../sidecar/protocol.ts";
import type { Chat } from "../lib/chat";
import { t } from "../lib/i18n";
import { sameFiles } from "../lib/mapgeo";
import { routeOf, walked } from "../lib/maproute";
import { aboutFiles, sameItems, sessionFiles } from "../lib/mapsession";
import { CALM_MS, createTicker, reducedMotion } from "../lib/motion";
import { basename } from "../lib/paths";
import { inTauri } from "../lib/platform";
import { createSkyPainter, fieldOf, frameOf, starAt, starsIn, type Band, type Field, type Frame, type Star } from "../lib/skydraw";
import type { AppState } from "../state";
import { GLY, VERB } from "./chat/StatusLine";

/** Wait before reading the map, so a session opens fast. */
const LOAD_MS = 1500;
const GLOW_MS = 700;
const HOP_MS = 520;
const MOVE_MS = 650;
const RISE_MS = 1100;
/** Newest files of the session that fit, and how many the line joins. */
const OWN_MAX = 32;
const WAY_MAX = 10;

/** Progress of one motion, 0 to 1. */
function motion(ms: number) {
  let at = -Infinity;
  return {
    begin: () => void (at = reducedMotion() ? -Infinity : performance.now()),
    part: (now: number) => Math.min(1, Math.max(0, (now - at) / ms)),
  };
}
const ease = (p: number) => 1 - (1 - p) ** 3;

export function Sky(props: { app: AppState; chat: Chat }): JSX.Element {
  const app = props.app;
  const chat = props.chat;
  const meta = () => app.sessions.meta(chat.sid);
  /** The map's folder, or null. */
  const root = () => (inTauri() && app.settings().agent.projectMap && meta()?.envType !== "ssh" ? chat.root() : null);
  // Keep the old stars until the new map is read.
  const data = createMemo<MapData | undefined>((was) => (root() ? (app.map.latest(root()!) ?? was) : undefined));

  let host!: HTMLButtonElement;
  let canvas!: HTMLCanvasElement;
  let painter: ReturnType<typeof createSkyPainter> | undefined;
  const [band, setBand] = createSignal<Band | null>(null);
  const [over, setOver] = createSignal<string | null>(null);

  // Files of the session

  const items = createMemo(() => aboutFiles(chat.thread().items), [], { equals: sameItems });
  const done = createMemo(() => sessionFiles(items(), chat.root() ?? ""));
  const way = createMemo(() => walked(routeOf(items(), chat.root() ?? "").stops).slice(-WAY_MAX));
  /** In the order they were opened. Files still being read do not count yet. */
  const own = createMemo(() => {
    const all = [...new Set([...done().opened, ...way()])];
    return all.map((path, n) => ({ path, n })).filter(({ path, n }) => n >= all.length - OWN_MAX || way().includes(path));
  });
  const paths = createMemo(() => own().map((s) => s.path));
  const working = createMemo(() => chat.thread().running && !isWaiting(chat.thread().status?.kind ?? "think"));

  // Stars

  const files = createMemo(() => data()?.files ?? [], [], { equals: sameFiles });
  const field = createMemo(() => (files().length ? fieldOf(files()) : null));
  const frame = createMemo<{ field: Field; v: Frame } | null>((was) => {
    const f = field();
    return f && { field: f, v: frameOf(f, paths(), was?.field === f ? was.v : undefined) };
  }, null);
  const stars = createMemo(() => (frame() && band() ? starsIn(frame()!.field, frame()!.v, band()!, own()) : null));

  let timer: ReturnType<typeof setTimeout> | undefined;
  const read = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const m = meta();
      // Without a map the sky stays as it is.
      if (m && root()) void app.map.load(m.project, root()!).catch(() => {});
    }, ms);
  };
  createEffect(on(root, (r) => r && !app.map.latest(r) && read(LOAD_MS)));
  createEffect(
    on(
      () => chat.thread().running,
      (runs, ran) => {
        // New files are not on the map yet.
        if (ran && !runs && paths().some((p) => !field()?.spots.has(p))) read(0);
      },
    ),
  );

  // Drawing

  let raf = 0;
  let painted = -Infinity;
  const wake = () => void (raf ||= requestAnimationFrame(draw));
  const glow = motion(GLOW_MS);
  const hop = motion(HOP_MS);
  const move = motion(MOVE_MS);
  const rise = motion(RISE_MS);
  let from = 0;
  let light = 0;
  /** Last star places. Stars move on from there. */
  let drawn = new Map<string, [number, number]>();
  let left = drawn;

  const tick = createTicker(110, () => working() && !!stars() && !reducedMotion());
  const sign = () => {
    if (!working() || reducedMotion()) return "";
    const signs = GLY[VERB[chat.thread().status?.kind ?? "think"][0]];
    return signs[tick() % signs.length];
  };

  function draw(now: number) {
    raf = 0;
    const s = stars();
    if (!painter || !s) return;
    if (now - painted < CALM_MS) return wake();
    painted = now;
    const goal = working() ? 1 : 0;
    light = from + (goal - from) * ease(glow.part(now));
    const p = ease(move.part(now));
    const at = (star: Star): Star => {
      const [x, y] = left.get(star.path) ?? [star.x, star.y];
      return { ...star, x: x + (star.x - x) * p, y: y + (star.y - y) * p };
    };
    const all = s.stars.map(at);
    const mine = s.own.map(at);
    drawn = new Map([...all, ...mine].map((x) => [x.path, [x.x, x.y]]));
    const byPath = new Map(mine.map((x) => [x.path, x]));
    const named = over() ? [...mine, ...all].find((x) => x.path === over()) : undefined;
    // Stars appear one after the other the first time.
    const out = rise.part(now);
    painter.paint({
      stars: out < 1 ? all.filter((_, i) => ((i * 7) % all.length) / all.length < out) : all,
      own: mine,
      way: way().flatMap((x) => byPath.get(x) ?? []),
      changed: new Set(done().changed.keys()),
      glow: light,
      tick: tick(),
      sign: sign(),
      hop: hop.part(now),
      over: named ? { star: named, name: basename(named.path) } : null,
    });
    if ([glow, hop, move, rise].some((m) => m.part(now) < 1)) wake();
  }

  createEffect(on([over, tick, done, way], wake));
  createEffect(
    on(stars, (_, was) => {
      if (was) {
        left = drawn;
        move.begin();
      }
      wake();
    }),
  );
  createEffect(on(field, (f, was) => f && !was && rise.begin()));
  createEffect(
    on(
      working,
      () => {
        from = light;
        glow.begin();
        wake();
      },
      { defer: true },
    ),
  );
  createEffect(on(() => way().at(-1), (_, was) => was && working() && hop.begin(), { defer: true }));

  // Size and events

  /** The space above the title, in page pixels. */
  function fit() {
    const box = host.parentElement;
    // The chat can be closed before the fonts load.
    if (!box || !painter) return;
    const w = box.clientWidth;
    const top = box.querySelector<HTMLElement>(".skytext")!.offsetTop - 1;
    const h = w < 160 || top < 34 ? 0 : top;
    host.style.height = `${h}px`;
    if (!h) return void setBand(null);
    painter.resize({ w, h }, (box.getBoundingClientRect().width / w) * devicePixelRatio);
    if (band()?.w !== w || band()?.h !== h) {
      drawn = new Map();
      setBand({ w, h });
    }
    // Draw at once: resizing clears the canvas.
    cancelAnimationFrame(raf);
    painted = -Infinity;
    draw(performance.now());
  }
  const spot = (e: MouseEvent): Star | null => {
    const r = host.getBoundingClientRect();
    const zoom = host.clientWidth / r.width;
    const s = stars();
    return s && starAt([...s.own, ...s.stars], (e.clientX - r.left) * zoom, (e.clientY - r.top) * zoom);
  };
  onMount(() => {
    painter = createSkyPainter(canvas);
    const sized = new ResizeObserver(fit);
    sized.observe(host.parentElement!);
    // The title moves up when there is a goal.
    sized.observe(host.parentElement!.querySelector(".skytext")!);
    const looked = new MutationObserver(() => {
      painter!.recolour();
      fit();
    });
    looked.observe(document.documentElement, { attributes: true, attributeFilter: ["data-look", "data-accent", "data-density"] });
    addEventListener("resize", fit);
    const family = getComputedStyle(canvas).getPropertyValue("--ui").trim() || "monospace";
    void Promise.allSettled([document.fonts.load(`11px ${family}`), document.fonts.load(`600 11px ${family}`)]).then(fit);
    onCleanup(() => {
      sized.disconnect();
      looked.disconnect();
      removeEventListener("resize", fit);
    });
  });
  onCleanup(() => {
    clearTimeout(timer);
    cancelAnimationFrame(raf);
    painter = undefined;
  });

  return (
    <button
      type="button"
      class="skyb"
      ref={host}
      hidden={!root()}
      aria-label={t("Open the project map")}
      data-tip={over() ? undefined : t("Every star is a file of the project. Click for the map.")}
      onPointerMove={(e) => setOver(spot(e)?.path ?? null)}
      onPointerLeave={() => setOver(null)}
      onClick={(e) => app.map.open(e.detail ? spot(e)?.path : undefined)}
    >
      <canvas ref={canvas} aria-hidden="true" />
      <Show when={over()}>
        <span class="sr">{over()}</span>
      </Show>
    </button>
  );
}
