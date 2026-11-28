// Blueprint boot animation over the real UI, which renders underneath from the first
// frame, so it adds at most 1.8 s plus a 0.5 s fade. It plays on every launch: the first
// one, and a second launch that only brings back a window hidden in the tray. It never
// plays under reduced motion or with "boot animation" off. Timings go to
// window.__novaBoot for startup timing checks.

import { Show, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { t } from "../lib/i18n";
import { reducedMotion } from "../lib/motion";
import { inTauri } from "../lib/platform";
import { BOOT_MS, LAUNCH_EVENT, bootPlays, bootTime } from "../lib/boot";

const FADE_MS = 500;
/** No frame at all this long after the overlay appears: the window is throttled, so the overlay goes. */
const NO_FRAME_MS = 1500;
let played = false;

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "#888";

export function Boot(props: { enabled: boolean; onDone?: () => void }): JSX.Element {
  const [on, setOn] = createSignal(!played && bootPlays(props.enabled, reducedMotion()));
  const [out, setOut] = createSignal(false);
  played = true;
  let skip = false;
  let stop = () => {};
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
    let first: number | null = null;
    // A throttled window may never run frames: the overlay still goes.
    let guard = setTimeout(finish, NO_FRAME_MS);
    const ctx = cv.getContext("2d")!;
    const dpr = Math.min(2, devicePixelRatio || 1);
    const W = innerWidth;
    const H = innerHeight;
    cv.width = W * dpr;
    cv.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const fs = 12;
    const mono = `${fs}px "Geist Mono", Consolas, monospace`;
    ctx.font = mono;
    ctx.textBaseline = "top";
    const cw = ctx.measureText("M").width;
    const lh = Math.round(fs * 1.3);
    const C = { fg: css("--fg"), dim: css("--dim"), faint: css("--faint"), acc: css("--acc") };
    const NAMES: Record<string, string> = { sessions: t("sessions"), bench: t("editor"), convo: t("chat") };
    const LINES: Record<string, string[]> = { sessions: [t("restoring sessions")], bench: [t("reading the project")], convo: [t("starting the agent")] };
    // Boxes are measured once the layout is there (the next frame).
    let boxes: { x0: number; y0: number; x1: number; y1: number; label: string; lines: string[]; p: [number, number][] }[] = [];
    const measure = () => {
      boxes = [...document.querySelectorAll<HTMLElement>(".grid > .col")]
        .filter((c) => c.offsetWidth > 40)
        .map((c) => {
          const r = c.getBoundingClientRect();
          const key = ["sessions", "bench", "convo"].find((k) => c.classList.contains(k)) ?? "bench";
          const b = { x0: Math.round(r.left / cw), y0: Math.round(r.top / lh), x1: Math.round(r.right / cw) - 1, y1: Math.round(r.bottom / lh) - 1, label: NAMES[key], lines: LINES[key], p: [] as [number, number][] };
          for (let x = b.x0; x <= b.x1; x++) b.p.push([x, b.y0]);
          for (let y = b.y0 + 1; y <= b.y1; y++) b.p.push([b.x1, y]);
          for (let x = b.x1 - 1; x >= b.x0; x--) b.p.push([x, b.y1]);
          for (let y = b.y1 - 1; y > b.y0; y--) b.p.push([b.x0, y]);
          return b;
        });
    };
    const chAt = (b: (typeof boxes)[number], x: number, y: number) => (x === b.x0 && y === b.y0 ? "╭" : x === b.x1 && y === b.y0 ? "╮" : x === b.x0 && y === b.y1 ? "╰" : x === b.x1 && y === b.y1 ? "╯" : y === b.y0 || y === b.y1 ? "─" : "│");
    const word = document.querySelector(".word")?.getBoundingClientRect();
    let raf = 0;
    const frame = (now: number) => {
      if (first === null) {
        first = now;
        timing.firstFrameAt = now;
        clearTimeout(guard);
        guard = setTimeout(finish, BOOT_MS + 200);
      }
      if (!boxes.length) measure();
      const tt = bootTime(now, first, skip);
      ctx.clearRect(0, 0, W, H);
      const pd = Math.min(1, tt / 950);
      const e = 1 - Math.pow(1 - pd, 3);
      boxes.forEach((b, bi) => {
        const k = Math.floor(e * b.p.length);
        ctx.fillStyle = C.faint;
        for (let i = 0; i < k; i++) {
          const [x, y] = b.p[i];
          if (pd < 1 && i >= k - 3) ctx.fillStyle = C.acc;
          ctx.fillText(chAt(b, x, y), x * cw, y * lh);
        }
        const lab = ` ${b.label} `;
        const nl = Math.max(0, Math.min(lab.length, Math.floor((tt - 650 - bi * 110) / 30)));
        if (nl) {
          ctx.clearRect((b.x0 + 2) * cw, b.y0 * lh, nl * cw, lh);
          ctx.fillStyle = C.fg;
          ctx.fillText(lab.slice(0, nl), (b.x0 + 2) * cw, b.y0 * lh);
        }
        b.lines.forEach((ln, li) => {
          const n2 = Math.max(0, Math.min(ln.length, Math.floor((tt - 850 - bi * 140 - li * 230) / 16)));
          if (n2) {
            ctx.fillStyle = C.dim;
            ctx.fillText(`· ${ln.slice(0, n2)}`, (b.x0 + 3) * cw, (b.y0 + 2 + li) * lh);
          }
        });
      });
      if (word) {
        const wm = "novacode";
        const wt = Math.max(0, Math.min(wm.length, Math.floor((tt - 150) / 55)));
        const by = word.top + word.height / 2 - fs * 0.62;
        ctx.font = `500 13px "Martian Mono", "Geist Mono", monospace`;
        ctx.fillStyle = C.fg;
        ctx.fillText(wm.slice(0, wt), word.left, by);
        const ww = ctx.measureText(wm.slice(0, wt)).width;
        ctx.font = mono;
        if (tt < BOOT_MS && Math.floor(tt / 240) % 2 === 0) {
          ctx.fillStyle = C.acc;
          ctx.fillRect(word.left + ww + 3, by, 7, 15);
        }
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
        {/* After the overlay is in the page, so the title bar and the columns can be measured. */}
        <canvas ref={(el) => queueMicrotask(() => play(el))} />
      </div>
    </Show>
  );
}
