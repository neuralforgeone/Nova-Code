// Right column: chat header band, an empty thread, and the composer shell.
// Nothing here talks to a model yet; the agent arrives in M2.

import type { JSX } from "solid-js";
import { Icon } from "./Icon";

export function Chat(): JSX.Element {
  return (
    <>
      <div class="sky">
        <div class="chath">
          <button class="ib" disabled aria-label="pop out as mini chat" title="pop out as mini chat (arrives in M3)">
            <Icon name="popout" />
          </button>
          <button class="ib" disabled aria-label="expand chat" title="expand chat (arrives in M2)">
            <Icon name="expand" />
          </button>
        </div>
        <div class="skytext">
          <h1>New session</h1>
          <div class="meta">
            <span>
              agent <b>not connected</b>
            </span>
            <span>arrives in M2</span>
          </div>
        </div>
      </div>
      <div class="thread">
        <div class="empty">
          <b>Nothing here yet</b>
          The conversation with the agent, its tool steps and diffs will stream into this column.
        </div>
      </div>
      <form class="composer shell" onSubmit={(e) => e.preventDefault()} aria-label="message composer (not active yet)">
        <label class="sr" for="q">
          Message NovaCode
        </label>
        <textarea id="q" rows="1" disabled placeholder="Ask NovaCode to build, fix, or explain something" />
        <div class="chips">
          <button type="button" class="cbtn" disabled aria-label="attach and more">
            <Icon name="plus" />
          </button>
          <button type="button" class="csel" disabled aria-label="agent and approvals">
            <span>Build · ask</span>
            <Icon name="chev" size={12} />
          </button>
          <span class="ctxr" title="context used">
            <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
              <circle cx="9" cy="9" r="7" fill="none" stroke="var(--line2)" stroke-width="2" />
            </svg>
            <span>0%</span>
          </span>
          <button type="button" class="csel" disabled aria-label="model">
            <span>no model</span>
            <Icon name="chev" size={12} />
          </button>
          <button type="submit" class="send" disabled aria-label="send">
            <Icon name="send" />
          </button>
        </div>
      </form>
    </>
  );
}
