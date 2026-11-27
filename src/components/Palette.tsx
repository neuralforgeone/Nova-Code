// Command palette (ctrl k): fuzzy filter, arrow keys and Enter, Esc or a click
// outside closes it, and focus returns to where it was.

import { For, Show, createMemo, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { filterCommands, type Command } from "../lib/commands";
import { displayCombo } from "../lib/keybindings";
import type { AppState } from "../state";

export function Palette(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const [q, setQ] = createSignal("");
  const [sel, setSel] = createSignal(0);
  const prevFocus = document.activeElement as HTMLElement | null;
  let input!: HTMLInputElement;
  let list!: HTMLDivElement;

  const all = app.commands.all().filter((c) => c.id !== "palette.open");
  const results = createMemo(() => filterCommands(q(), all).slice(0, 12));

  onMount(() => input.focus());
  onCleanup(() => prevFocus?.focus?.());

  const run = (c: Command) => {
    app.actions.closePalette();
    c.run();
  };

  const onKey = (e: KeyboardEvent) => {
    const n = results().length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!n) return;
      setSel((sel() + (e.key === "ArrowDown" ? 1 : -1) + n) % n);
      list.querySelector(".it.sel")?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter") {
      e.preventDefault();
      const c = results()[sel()];
      if (c) run(c);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      app.actions.closePalette();
    }
  };

  return (
    <div class="scrim" onMouseDown={(e) => e.target === e.currentTarget && app.actions.closePalette()}>
      <div class="pal" role="dialog" aria-label="commands">
        <input
          ref={input}
          value={q()}
          onInput={(e) => {
            setQ(e.currentTarget.value);
            setSel(0);
          }}
          onKeyDown={onKey}
          placeholder="Type a command"
          autocomplete="off"
          spellcheck={false}
          aria-label="command"
          role="combobox"
          aria-expanded="true"
          aria-controls="palres"
          aria-activedescendant={results().length ? `pal-${sel()}` : undefined}
        />
        <div class="res" id="palres" role="listbox" ref={list}>
          <Show when={results().length} fallback={<div class="none">No command matches. Try "look" or "panel".</div>}>
            <For each={results()}>
              {(c, i) => {
                const combo = app.keys.comboFor(c.id);
                return (
                  <button
                    id={`pal-${i()}`}
                    class="it"
                    classList={{ sel: i() === sel() }}
                    role="option"
                    aria-selected={i() === sel()}
                    tabIndex={-1}
                    onMouseMove={() => setSel(i())}
                    onClick={() => run(c)}
                  >
                    <span>{c.title}</span>
                    <span class="k">
                      <Show when={c.checked?.()}>
                        <span class="on">● current</span>
                      </Show>
                      {combo ? displayCombo(combo) : ""}
                    </span>
                  </button>
                );
              }}
            </For>
          </Show>
        </div>
      </div>
    </div>
  );
}
