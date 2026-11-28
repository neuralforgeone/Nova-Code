// Thumbnails of the images a user message was sent with. The files live under
// the session (app data chats/images/); a click opens the large view.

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
