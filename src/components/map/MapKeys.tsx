// Help for the map's mouse and keys. Stays open until closed.

import { For, type JSX } from "solid-js";
import { t } from "../../lib/i18n";
import { isMac } from "../../lib/os";

export function MapKeys(): JSX.Element {
  const [mod, alt, shift] = isMac() ? ["⌘", "⌥", "⇧"] : ["ctrl", "alt", "shift"];
  const scroll = (key: string) => t("{key} and scroll", { key });
  const click = (key: string) => t("{key} and click", { key });
  const rows = (): [string, string][] => [
    [t("hold and drag"), t("move the map")],
    [t("scroll"), t("zoom in and out")],
    [scroll(mod), t("zoom faster")],
    [scroll(shift), t("move sideways")],
    [scroll(alt), t("move up and down")],
    [t("click"), t("the file's card")],
    [t("double click"), t("open the file, or the whole map")],
    [click(alt), t("what a change to it can break")],
    [click(mod), t("send it with your message, or leave it out")],
    [click(shift), t("pick several files for one note")],
    [t("arrow keys"), t("the next file, enter keeps it open")],
    ["+  -  0", t("zoom in, zoom out, whole map")],
    ["esc", t("one step back")],
  ];
  return (
    <dl class="mapkeys" aria-label={t("controls")}>
      <For each={rows()}>
        {([key, what]) => (
          <>
            <dt>{key}</dt>
            <dd>{what}</dd>
          </>
        )}
      </For>
    </dl>
  );
}
