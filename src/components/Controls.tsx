// Small form controls in the app's style: a slider whose filled part follows the
// thumb, and a −/+ stepper with the number in between.

import { createSignal, createEffect, type JSX } from "solid-js";
import { fmtNumber, locale, t } from "../lib/i18n";

/** A range input; `onChange` commits on release, the fill follows while dragging. */
export function Range(props: { value: number; min: number; max: number; step?: number; onChange: (v: number) => void; "aria-label"?: string; disabled?: boolean }): JSX.Element {
  const [live, setLive] = createSignal(props.value);
  createEffect(() => setLive(props.value));
  // The stored value may sit outside the slider's range (goal turns go 1-100, the slider 5-50).
  const fill = () => `${Math.min(100, Math.max(0, ((live() - props.min) / (props.max - props.min || 1)) * 100))}%`;
  return (
    <input
      type="range"
      aria-label={props["aria-label"]}
      min={props.min}
      max={props.max}
      step={props.step ?? 1}
      value={props.value}
      disabled={props.disabled}
      style={{ "--fill": fill() }}
      onInput={(e) => setLive(Number(e.currentTarget.value))}
      onChange={(e) => props.onChange(Number(e.currentTarget.value))}
    />
  );
}

/** −, the number (typed or stepped), +. Clamped to min..max; a typed value that is not a number falls back to `fallback`. */
export function Stepper(props: { value: number; min: number; max: number; step: number; fallback: number; onChange: (v: number) => void; label: string; less?: string; more?: string }): JSX.Element {
  const clamp = (n: number) => Math.min(props.max, Math.max(props.min, n));
  const set = (n: number) => props.onChange(clamp(n));
  return (
    <div class="stepper" role="group" aria-label={props.label}>
      <button class="btn" aria-label={props.less ?? t("smaller")} disabled={props.value <= props.min} onClick={() => set(props.value - props.step)}>
        −
      </button>
      <input
        class="sin num"
        inputmode="numeric"
        aria-label={props.label}
        value={fmtNumber(props.value)}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            set(props.value + (e.key === "ArrowUp" ? props.step : -props.step));
          }
        }}
        onChange={(e) => {
          // Grouping marks differ by language (5,000 / 5.000): drop any fraction at the
          // locale's decimal mark, then keep the digits.
          const dec = new Intl.NumberFormat(locale()).formatToParts(1.5).find((p) => p.type === "decimal")?.value ?? ".";
          const digits = e.currentTarget.value.split(dec)[0].replace(/\D/g, "");
          const n = digits ? clamp(Math.round(Number(digits))) : props.fallback;
          e.currentTarget.value = fmtNumber(n);
          props.onChange(n);
        }}
      />
      <button class="btn" aria-label={props.more ?? t("larger")} disabled={props.value >= props.max} onClick={() => set(props.value + props.step)}>
        +
      </button>
    </div>
  );
}
