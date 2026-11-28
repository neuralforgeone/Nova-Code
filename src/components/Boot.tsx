// The star boot animation, over the real UI, which renders underneath from the first frame.
// An ASCII star grows while real loading lines type under it, flares, and the novacode
// wordmark builds out of the flare; then the overlay fades into the app (about 2.5 s in all).
// It plays on every launch: the first one, and a second launch that only brings back a
// window hidden in the tray. It never plays under reduced motion or with "boot animation"
// off, and any key or click skips it. Timings go to window.__novaBoot for startup checks.

import { Show, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { t } from "../lib/i18n";
import { reducedMotion } from "../lib/motion";
import { inTauri } from "../lib/platform";
import { BOOT_MS, FADE_MS, FLARE_AT, LAUNCH_EVENT, LINE_AT, LINE_MS, bootPlays, bootStage, bootTime, decodeText } from "../lib/boot";

/** No frame at all this long after the overlay appears: the window is throttled, so the overlay goes. */
const NO_FRAME_MS = 1500;
const RAMP = " .·:-=+*#%@";
const GLYPHS = "<>/{}[]=+*#01;:~";
const SHADES = "·:+*#▓";
/** The wordmark's letters, five by five. */
const FONT: Record<string, string[]> = {
  N: ["#...#", "##..#", "#.#.#", "#..##", "#...#"],
  O: [".###.", "#...#", "#...#", "#...#", ".###."],
  V: ["#...#", "#...#", "#...#", ".#.#.", "..#.."],
  A: [".###.", "#...#", "#####", "#...#", "#...#"],
  C: [".####", "#....", "#....", "#....", ".####"],
  D: ["####.", "#...#", "#...#", "#...#", "####."],
  E: ["#####", "#....", "####.", "#....", "#####"],
};
let played = false;

type RGB = [number, number, number];
const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
function rgb(v: string): RGB {
  const h = v.replace("#", "");
  if (!/^[0-9a-f]{6}$/i.test(h)) return [136, 136, 136];
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as RGB;
}
const mixRgb = (a: RGB, b: RGB, k: number): RGB => a.map((v, i) => Math.round(v + (b[i] - v) * Math.max(0, Math.min(1, k)))) as RGB;
const css = (c: RGB) => `rgb(${c.join(",")})`;

export function Boot(props: { enabled: boolean; lines: () => string[]; onDone?: () => void }): JSX.Element {
  const [on, setOn] = createSignal(!played && bootPlays(props.enabled, reducedMotion()));
  const [out, setOut] = createSignal(false);
  played = true;
  let skip = false;
  let stop = () => {};
  let stepsEl: HTMLDivElement | undefined;
  const timing = (window as unknown as { __novaBoot?: Record<string, number> }).__novaBoot ?? ((window as unknown as { __novaBoot: Record<string, number> }).__novaBoot = {});
  timing.mountedAt = performance.now();
  if (!on()) {
    timing.skippedReason = props.enabled ? 1 : 2; // 1: reduced motion, 2: turned off
    queueMicrotask(() => props.onDone?.());
  }

  const onKey = () => {
    if (!skip) timing.skippedAt = performance.now();
    skip = true;
  };
  const finish = () => {
    if (out()) return;
    setOut(true);
    timing.animEndAt = performance.now();
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("pointerdown", onKey, true);
    setTimeout(() => {
      stop();
      setOn(false);
      timing.overlayGoneAt = performance.now();
      props.onDone?.();
    }, FADE_MS);
  };

  /** Draws on the canvas each time the overlay is shown. */
  function play(cv: HTMLCanvasElement) {
    skip = false;
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onKey, true);
    // A throttled window may never run frames: the overlay still goes.
    let guard = setTimeout(finish, NO_FRAME_MS);
    let first: number | null = null;
    let last = 0;
    let raf = 0;

    const ctx = cv.getContext("2d")!;
    const dpr = Math.min(2, devicePixelRatio || 1);
    const W = innerWidth;
    const H = innerHeight;
    cv.width = Math.round(W * dpr);
    cv.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const family = token("--ui") || `"Geist Mono", Consolas, monospace`;
    const fs = 13;
    const font = `${fs}px ${family}`;
    ctx.font = font;
    ctx.textBaseline = "top";
    const cw = ctx.measureText("M").width;
    const ch = fs * 1.18;
    const cols = Math.ceil(W / cw);
    const rows = Math.ceil(H / ch);
    const C = { fg: rgb(token("--fg")), faint: rgb(token("--faint")), acc: rgb(token("--acc")) };

    // Faint background stars, the same for every launch.
    let seed = 3;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const stars = Array.from({ length: Math.round(cols * rows * 0.012) }, () => ({ x: (rnd() * cols) | 0, y: (rnd() * rows) | 0, c: ".·+"[(rnd() * 3) | 0], p: rnd() * 6.28, b: 0.25 + rnd() * 0.35 }));
    // The star: energy, flare, rotation and size, eased toward the stage's targets.
    const S = { e: 0, f: 0, rot: 0, grow: 0 };
    const cx = cols * 0.5;
    const cy = rows * 0.42;
    const asp = ch / cw;
    const RAYS = 12;

    const drawStar = (now: number) => {
      const e = S.e;
      const g = S.grow;
      const core = 2.6 * (1 + e * 0.6 + S.f * 1.6) * g;
      const len = 22 * (1 + e * 0.9 + S.f * 1.8) * g;
      const grid: ([string, number, boolean] | undefined)[] = new Array(cols * rows);
      for (const st of stars) {
        const tw = e > 0.02 ? (0.5 + 0.5 * Math.sin(now / 420 + st.p)) * e : 0;
        grid[st.y * cols + st.x] = [st.c, st.b * 0.55 + tw * 0.5, false];
      }
      const x0 = Math.max(0, (cx - len - 2) | 0);
      const x1 = Math.min(cols, (cx + len + 2) | 0);
      const y0 = Math.max(0, (cy - len / asp - 2) | 0);
      const y1 = Math.min(rows, (cy + len / asp + 2) | 0);
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++) {
          const dx = x - cx;
          const dy = (y - cy) * asp;
          const r = Math.hypot(dx, dy);
          if (r > len + 1) continue;
          const th = Math.atan2(dy, dx);
          let I = core > 0 ? Math.exp(-(r * r) / (2 * core * core)) * 1.15 : 0;
          for (let k = 0; k < RAYS; k++) {
            const a = S.rot + (k * 6.2832) / RAYS;
            const d = Math.atan2(Math.sin(th - a), Math.cos(th - a));
            const rl = len * (k % 2 ? 0.55 : 1);
            if (r > rl) continue;
            I += Math.exp(-Math.pow(d * Math.max(r, 1) * 0.7, 2)) * (1 - r / rl) * (k % 2 ? 0.55 : 0.95);
          }
          if (I < 0.06) continue;
          const prev = grid[y * cols + x];
          if (prev && prev[1] > I) continue;
          grid[y * cols + x] = [RAMP[Math.min(RAMP.length - 1, Math.max(1, (I * RAMP.length) | 0))], I, true];
        }
      const heat = Math.min(1, e * 1.1 + S.f);
      let fill = "";
      for (let i = 0; i < grid.length; i++) {
        const c = grid[i];
        if (!c) continue;
        const I = c[1];
        const col = c[2] && I > 0.35 && heat > 0.02 ? mixRgb(mixRgb(C.faint, C.fg, Math.min(1, I)), C.acc, heat * Math.min(1, (I - 0.35) * 1.6) * (I > 1.25 ? 0.35 : 1)) : mixRgb(C.faint, C.fg, Math.min(1, I * 0.95));
        const f = css(col);
        if (f !== fill) ctx.fillStyle = fill = f;
        ctx.fillText(c[0], (i % cols) * cw, ((i / cols) | 0) * ch);
      }
    };

    // The wordmark: letter cells shade in from the middle out, then the tagline.
    const word = "NOVACODE";
    const px = 2;
    const gap = 2;
    const cells: { x: number; y: number; d: number }[] = [];
    let colAt = 0;
    for (const L of word) {
      FONT[L].forEach((row, y) => [...row].forEach((b, x) => b === "#" && Array.from({ length: px }, (_, k) => cells.push({ x: colAt + x * px + k, y, d: 0 }))));
      colAt += 5 * px + gap;
    }
    const total = colAt - gap;
    const lfs = Math.max(10, Math.min(16, Math.floor(W / (total * 0.62))));
    const lfont = `${lfs}px ${family}`;
    ctx.font = lfont;
    const lcw = ctx.measureText("M").width;
    const lch = lfs * 1.12;
    ctx.font = font;
    const ox = (W - total * lcw) / 2;
    const oy = H * 0.42 - (5 * lch) / 2;
    for (const c of cells) c.d = Math.hypot(c.x - total / 2, (c.y - 2) * 2.2) / (total / 2);
    const tagline = t("a quiet place for loud agents");
    const drawWord = (s: number) => {
      ctx.font = lfont;
      for (const c of cells) {
        const p = Math.max(0, Math.min(1, (s - c.d * 0.3) / 0.3));
        if (p <= 0) continue;
        ctx.fillStyle = css(p < 1 ? mixRgb(C.acc, C.fg, p) : C.fg);
        ctx.fillText(p < 1 ? SHADES[Math.min(SHADES.length - 1, (p * SHADES.length) | 0)] : "█", ox + c.x * lcw, oy + c.y * lch);
      }
      ctx.font = `11px ${family}`;
      ctx.globalAlpha = Math.max(0, Math.min(1, (s - 0.45) / 0.3));
      ctx.fillStyle = css(mixRgb(C.faint, C.fg, 0.55));
      ctx.fillText(tagline, (W - ctx.measureText(tagline).width) / 2, oy + 5 * lch + 18);
      ctx.globalAlpha = 1;
      ctx.font = font;
    };

    // The loading lines: each is read when it starts typing, so counts are current.
    const typed: string[] = [];
    let flared = false;
    const frame = (now: number) => {
      if (first === null) {
        first = now;
        timing.firstFrameAt = now;
        clearTimeout(guard);
        guard = setTimeout(finish, BOOT_MS + 200);
      }
      const dt = Math.min(0.05, (now - (last || now)) / 1000);
      last = now;
      const tt = bootTime(now, first, skip);
      const st = bootStage(tt);
      if (tt >= FLARE_AT && !flared) {
        flared = true;
        S.f = 1;
      }
      S.e += (st.energy - S.e) * Math.min(1, dt * 2.6);
      S.f *= Math.pow(0.04, dt);
      S.rot += dt * (0.04 + S.e * 0.55 + S.f * 0.8);
      S.grow += (st.grow - S.grow) * Math.min(1, dt * 3.2);

      ctx.clearRect(0, 0, W, H);
      drawStar(now);
      if (tt >= FLARE_AT) drawWord((tt - FLARE_AT) / 1000);
      if (stepsEl) {
        if (st.line >= 0) {
          typed[st.line] ??= props.lines()[st.line] ?? "";
          stepsEl.textContent = decodeText(typed[st.line], (tt - LINE_AT[st.line]) / LINE_MS, () => GLYPHS[(Math.random() * GLYPHS.length) | 0]);
        } else stepsEl.textContent = "";
      }
      if (tt < BOOT_MS) raf = requestAnimationFrame(frame);
      else finish();
    };
    raf = requestAnimationFrame(frame);
    stop = () => {
      cancelAnimationFrame(raf);
      clearTimeout(guard);
    };
  }

  // A second launch while NovaCode runs in the tray shows the same window again; that is a
  // launch too, so the animation plays again (same rules as the first one).
  let unlisten: (() => void) | undefined;
  onMount(() => {
    if (!inTauri()) return;
    void import("@tauri-apps/api/event").then(({ listen }) =>
      listen(LAUNCH_EVENT, () => {
        if (on() || !bootPlays(props.enabled, reducedMotion())) return;
        timing.replayedAt = performance.now();
        setOut(false);
        setOn(true);
      }).then((u) => (unlisten = u)),
    );
  });
  onCleanup(() => {
    unlisten?.();
    stop();
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("pointerdown", onKey, true);
  });

  return (
    <Show when={on()}>
      <div class="boot" classList={{ out: out() }} role="presentation" aria-hidden="true" data-tip={t("Press any key to skip")}>
        {/* After the overlay is in the page, so it has its full size. */}
        <canvas ref={(el) => queueMicrotask(() => play(el))} />
        <div class="steps" ref={stepsEl} />
      </div>
    </Show>
  );
}
