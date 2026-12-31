// Pictures in the chat. A click opens the large view.

import { For, Show, createResource, type JSX } from "solid-js";
import { imageUrl } from "../../lib/images";
import { t } from "../../lib/i18n";

export function UserImages(props: { imgs: { file: string; name: string }[]; open?: (dataUrl: string) => void }): JSX.Element {
  return (
    <div class="uimgs">
      <For each={props.imgs}>{(im) => <Thumb file={im.file} name={im.name} open={props.open} />}</For>
    </div>
  );
}

/** A picture in a step's card. */
export function StepPicture(props: { name: string; load: () => Promise<string>; open?: (dataUrl: string) => void }): JSX.Element {
  const [src] = createResource(() => props.load().catch(() => ""));
  return (
    <Show when={src()} fallback={<div class="txt">{src.loading ? t("loading…") : t("The picture is no longer there.")}</div>}>
      {(u) => (
        <button type="button" class="tpic" aria-label={t("open {name}", { name: props.name })} onClick={() => props.open?.(u())}>
          <img src={u()} alt={props.name} />
        </button>
      )}
    </Show>
  );
}

function Thumb(props: { file: string; name: string; open?: (dataUrl: string) => void }) {
  const [src] = createResource(() => props.file, imageUrl);
  return (
    <Show when={src()} fallback={<span class="uimg gone" data-tip={props.name}>{props.name}</span>}>
      {(u) => (
        <button type="button" class="uimg" data-tip={props.name} aria-label={t("open {name}", { name: props.name })} onClick={() => props.open?.(u())}>
          <img src={u()} alt={props.name} />
        </button>
      )}
    </Show>
  );
}
