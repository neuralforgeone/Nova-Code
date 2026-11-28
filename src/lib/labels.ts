// "Provider · model" labels. A provider whose one model carries its own name
// ("Scripted demo") reads once, not "Scripted demo · Scripted demo".

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** "Anthropic · Opus 5.5", or just the model name when both names are the same. */
export const providerModel = (provider: string, model: string): string => (same(provider, model) ? model : `${provider} · ${model}`);

/** The provider part to show next to a model name, or "" when it would repeat it. */
export const providerHint = (provider: string, model: string): string => (same(provider, model) ? "" : provider);
