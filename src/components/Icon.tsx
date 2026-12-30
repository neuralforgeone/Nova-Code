// The 16 px icon set (the `IC` object in docs/design/novacode-v10.html):
// 1.4 stroke, round caps and joins.
import type { JSX } from "solid-js";

const IC = {review:'<rect x="2.5" y="2.5" width="11" height="11" rx="2"/><path d="M5.3 8.3l1.9 1.9 3.6-3.8"/>',plus:'<path d="M8 3v10M3 8h10"/>',search:'<circle cx="7" cy="7" r="4.2"/><path d="M10.2 10.2l3.3 3.3"/>',sessions:'<path d="M3.5 3.5h9a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1H7.5L4.5 13v-2h-1a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1z"/>',files:'<path d="M4 2.5h5l3 3v8H4z"/><path d="M9 2.5v3h3"/>',branch:'<circle cx="5" cy="3.8" r="1.4"/><circle cx="5" cy="12.2" r="1.4"/><circle cx="11" cy="6" r="1.4"/><path d="M5 5.2v5.6M11 7.4c0 2.4-2.6 2.8-5.4 3.6"/>',dash:'<path d="M3 3h4v4H3zM9 3h4v4H9zM3 9h4v4H3zM9 9h4v4H9z"/>',clock:'<circle cx="8" cy="8" r="5.5"/><path d="M8 5v3.2l2 1.3"/>',plug:'<path d="M6 2.5v3M10 2.5v3M4.5 5.5h7v2a3.5 3.5 0 0 1-7 0zM8 11v2.5"/>',gear:'<circle cx="8" cy="8" r="2.2"/><path d="M8 1.8v1.8M8 12.4v1.8M1.8 8h1.8M12.4 8h1.8M3.6 3.6l1.3 1.3M11.1 11.1l1.3 1.3M3.6 12.4l1.3-1.3M11.1 4.9l1.3-1.3"/>',more:'<circle cx="4" cy="8" r=".9" fill="currentColor"/><circle cx="8" cy="8" r=".9" fill="currentColor"/><circle cx="12" cy="8" r=".9" fill="currentColor"/>',pleft:'<rect x="2.5" y="3.5" width="11" height="9" rx="1.5"/><path d="M6.2 3.5v9"/>',pbottom:'<rect x="2.5" y="3.5" width="11" height="9" rx="1.5"/><path d="M2.5 9.6h11"/>',pright:'<rect x="2.5" y="3.5" width="11" height="9" rx="1.5"/><path d="M9.8 3.5v9"/>',popout:'<path d="M9.5 2.5h4v4M13.5 2.5L8.2 7.8M11.5 9.5v2.5a1 1 0 0 1-1 1h-6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h2.5"/>',expand:'<path d="M2.8 6.3V2.8h3.5M13.2 9.7v3.5H9.7M2.8 2.8l3.8 3.8M13.2 13.2l-3.8-3.8"/>',min:'<path d="M3.5 8.5h9"/>',max:'<rect x="3.5" y="3.5" width="9" height="9" rx="1"/>',restore:'<rect x="5" y="5.5" width="7.5" height="7" rx="1"/><path d="M3.5 10V4.5a1 1 0 0 1 1-1H10"/>',close:'<path d="M4 4l8 8M12 4l-8 8"/>',clip:'<path d="M10.8 5.2l-4.6 4.6a1.4 1.4 0 0 0 2 2l5-5a2.8 2.8 0 0 0-4-4l-5 5a4.2 4.2 0 0 0 6 6l3.6-3.6"/>',send:'<path d="M8 13V3.5M4 7.5l4-4 4 4"/>',stop:'<rect x="4.5" y="4.5" width="7" height="7" rx="1.2" fill="currentColor" stroke="none"/>',chev:'<path d="M4.5 6.5L8 10l3.5-3.5"/>',newfile:'<path d="M4 2.5h5l3 3v8H4z"/><path d="M9 2.5v3h3M8 8v3.6M6.2 9.8h3.6"/>',newfolder:'<path d="M2.5 4.5a1 1 0 0 1 1-1h3l1.5 1.5h4.5a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z"/><path d="M8 7.4v3.6M6.2 9.2h3.6"/>',refresh:'<path d="M12.6 6.2A5 5 0 1 0 13 9.2"/><path d="M13 3.2v3.2H9.8"/>',collapse:'<rect x="2.5" y="2.5" width="11" height="11" rx="1.5"/><path d="M5.5 8h5"/>',back:'<path d="M9.5 3.5L5 8l4.5 4.5"/>',fwd:'<path d="M6.5 3.5L11 8l-4.5 4.5"/>',cursor:'<path d="M4 2.5l8 4.6-3.6 1-1.6 3.6z"/>',camera:'<path d="M2.5 5.5a1 1 0 0 1 1-1h1.8l1-1.5h3.4l1 1.5h1.8a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z"/><circle cx="8" cy="8.3" r="2.2"/>',globe:'<circle cx="8" cy="8" r="5.5"/><path d="M2.5 8h11M8 2.5c1.8 1.6 2.6 3.5 2.6 5.5S9.8 11.9 8 13.5C6.2 11.9 5.4 10 5.4 8S6.2 4.1 8 2.5z"/>',stopsq:'<rect x="4.5" y="4.5" width="7" height="7" rx="1.2"/>',map:'<path d="M2.5 4.3l3.7-1.6 3.6 1.6 3.7-1.6v9L9.8 13.3l-3.6-1.6-3.7 1.6z"/><path d="M6.2 2.7v9M9.8 4.3v9"/>'} as const;

export type IconName = keyof typeof IC;

export function Icon(props: { name: IconName; size?: number }): JSX.Element {
  const s = () => props.size ?? 16;
  return (
    <svg
      class="ic"
      width={s()}
      height={s()}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.4"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      innerHTML={IC[props.name]}
    />
  );
}
