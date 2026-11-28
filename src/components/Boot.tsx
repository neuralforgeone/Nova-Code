// Blueprint boot animation over the real UI, which renders underneath from the first
// frame, so it adds at most 1.8 s plus a 0.5 s fade. It never plays under reduced motion
// or with "boot animation" off. Timings go to window.__novaBoot for startup timing checks.

import { Show, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { t } from "../lib/i18n";
import { reducedMotion } from "../lib/motion";

export const BOOT_MS = 1800;
const FADE_MS = 500;
let played = false;

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "#888";

export function Boot(props: { enabled: boolean }): JSX.Element {
  const [on, setOn] = createSignal(!played && props.enabled && !reducedMotion());
  const [out, setOut] = createSignal(false);
  played = true;
  let cv!: HTMLCanvasElement;
  let skip = false;
  const t0 = performance.now();
  const timing = (window as unknown as { __novaBoot?: Record<string, number> }).__novaBoot ?? ((window as unknown as { __novaBoot: Record<string, number> }).__novaBoot = {});
  timing.mountedAt = t0;
  if (!on()) timing.skippedReason = props.enabled ? 1 : 2; // 1: reduced motion, 2: turned off

  const finish = () => {
    if (out()) return;
    setOut(true);
    timing.animEndAt = performance.now();
    setTimeout(() => {
      setOn(false);
      timing.overlayGoneAt = performance.now();
    }, FADE_MS);
  };

  const onKey = () => (skip = true);
  onMount(() => {
    if (!on()) return;
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onKey, true);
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
      if (!boxes.length) measure();
      const tt = skip ? BOOT_MS : Math.min(BOOT_MS, now - t0);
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
    // A throttled window may never run frames: the overlay still goes on time.
    const guard = setTimeout(finish, BOOT_MS + 200);
    onCleanup(() => {
      cancelAnimationFrame(raf);
      clearTimeout(guard);
    });
  });
  onCleanup(() => {
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("pointerdown", onKey, true);
  });

  return (
    <Show when={on()}>
      <div class="boot" classList={{ out: out() }} role="presentation" aria-hidden="true" data-tip={t("Press any key to skip")}>
        <canvas ref={cv} />
      </div>
    </Show>
  );
}
