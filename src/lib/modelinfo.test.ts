// Model facts the providers leave out: Muse chat-model windows, non-chat models, the contributor tier.
import { describe, expect, it } from "vitest";
import { fmtWindow, isChatModel, isContributor, knownWindow, windowField } from "../../sidecar/modelinfo.ts";
import { offered, reportedWindow, sanitizeAgent, windowOf, type ProviderConfig } from "./agentcfg";

describe("model info", () => {
  it("knows the Muse chat-model window and reads window fields under their usual names", () => {
    for (const id of ["muse-spark-1.1", "muse-spark-1.3", "muse-spark-1.3-contributor", "muse-ember-1.0", "muse-wonder-1.0", "meta/muse-spark-1.3"]) expect(knownWindow(id)).toBe(1_048_576);
    for (const id of ["gpt-6", "muse-image-1.0", "my-muse-spark"]) expect(knownWindow(id)).toBeUndefined();
    expect(windowField({ context_window: 400_000 })).toBe(400_000);
    expect(windowField({ top_provider: { context_length: 65_536 } })).toBe(65_536);
    expect(windowField({ name: "x" })).toBeUndefined();
  });

  it("tells chat models from image, voice, embedding and segmentation models", () => {
    expect(["muse-image-1.0", "muse-voice-transcribe-1.0", "sam-3.1", "text-embedding-3", "tts-1"].filter(isChatModel)).toEqual([]);
    expect(["muse-spark-1.3", "gpt-6-astra", "samantha-7b", "llama-3.3-70b"].every(isChatModel)).toBe(true);
    expect(isContributor("muse-spark-1.3-contributor")).toBe(true);
    expect(isContributor("muse-spark-1.3")).toBe(false);
  });

  it("formats sizes", () => {
    expect([1_048_576, 1_000_000, 200_000, 131_072].map(fmtWindow)).toEqual(["1M", "1M", "200k", "131k"]);
  });

  it("the reported window, then the documented one; with neither, nothing is shown and the engine gets the small fallback", () => {
    const meta: ProviderConfig = { id: "meta", preset: "meta", kind: "openai", name: "Meta", baseUrl: "https://api.meta.example/v1", hasKey: true, models: [] };
    expect(windowOf(meta, { id: "muse-ember-1.0", name: "x", on: true })).toBe(1_048_576);
    expect(windowOf(meta, { id: "other", name: "x", on: true, window: 400_000 })).toBe(400_000);
    expect(reportedWindow({ id: "gpt-6", name: "x", on: true })).toBeUndefined();
    expect(windowOf(meta, { id: "gpt-6", name: "x", on: true })).toBe(128_000);
    const local: ProviderConfig = { id: "lm", preset: "lmstudio", kind: "openai", name: "LM Studio", baseUrl: "http://localhost:1234/v1", hasKey: false, models: [] };
    expect(windowOf(local, { id: "q", name: "q", on: true })).toBe(32_768);
    expect(offered({ id: "muse-image-1.0", name: "x", on: true })).toBe(false);
  });

  it("an old Muse card is renamed to Muse app; a window typed by hand in an older build is dropped", () => {
    const a = sanitizeAgent({ providers: [{ id: "muse", preset: "muse", kind: "muse", name: "Muse", models: [{ id: "m", name: "m", window: 200_000, windowUser: 300000, on: true }] }, { id: "muse-2", preset: "muse", kind: "muse", name: "My Muse", models: [] }] });
    expect(a.providers.map((p) => p.name)).toEqual(["Muse app", "My Muse"]);
    expect(a.providers[0].models[0]).toEqual({ id: "m", name: "m", window: 200_000, on: true });
  });
});
