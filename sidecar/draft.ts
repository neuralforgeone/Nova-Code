// Drafts for review and ship: a commit message, a pull request title and
// body, and the Changes walkthrough. One model call each, with no tools and
// outside the session's thread. The scripted demo model answers from the diff
// itself, so the whole flow works with no provider key.

import { OllamaModel, OpenAIModel } from "./adapters.ts";
import { draftPrompt, scriptedDraft, type DraftInput, type DraftKind } from "./draftfmt.ts";
import type { ChatModel } from "./native.ts";
import type { ProviderRef } from "./protocol.ts";

export { finishDraft } from "./draftfmt.ts";
export type { DraftInput, DraftKind } from "./draftfmt.ts";

// ── running a draft ──────────────────────────────────────────

async function collect(model: ChatModel, modelId: string, system: string, user: string, signal: AbortSignal): Promise<string> {
  let text = "";
  for await (const c of model.stream({ model: modelId, messages: [{ role: "system", content: system }, { role: "user", content: user }], tools: [], effort: "low", signal })) {
    if (c.type === "text") text += c.delta;
  }
  return text.trim();
}

/** One draft from the session's provider and model. Throws when the provider cannot draft. */
export async function runDraft(provider: ProviderRef, model: string, kind: DraftKind, input: DraftInput, signal: AbortSignal): Promise<string> {
  const { system, user } = draftPrompt(kind, input);
  let text: string;
  switch (provider.kind) {
    case "scripted":
      text = scriptedDraft(kind, input);
      break;
    case "openai":
      if (!provider.baseUrl) throw new Error("This provider has no base URL.");
      text = await collect(new OpenAIModel(provider.baseUrl, provider.key), model, system, user, signal);
      break;
    case "ollama":
      text = await collect(new OllamaModel(provider.baseUrl ?? "http://localhost:11434", 32_000), model, system, user, signal);
      break;
    case "anthropic": {
      const m = await import("./sdk.ts");
      text = await m.sdkDraft(provider, model, system, user, signal);
      break;
    }
    default:
      throw new Error("This provider cannot write drafts yet.");
  }
  if (!text) throw new Error("The model returned nothing.");
  return text;
}

