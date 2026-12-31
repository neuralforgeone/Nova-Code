// Turns the page's console into text.

export interface ConsoleLine {
  /** "page": a new page started. */
  level: "log" | "info" | "warn" | "error" | "debug" | "page";
  text: string;
  at: number;
}

interface Property {
  name: string;
  type?: string;
  subtype?: string;
  value?: string;
}

/** Runtime.RemoteObject */
export interface RemoteObject {
  type?: string;
  subtype?: string;
  value?: unknown;
  description?: string;
  preview?: { subtype?: string; description?: string; overflow?: boolean; properties?: Property[] };
}

const quoted = (p: Property) => (p.type === "string" ? JSON.stringify(p.value ?? "") : (p.value ?? p.type ?? ""));

function show(a: RemoteObject): string {
  if (a.value !== undefined) return typeof a.value === "object" ? JSON.stringify(a.value) : String(a.value);
  const props = a.preview?.properties;
  // Errors, elements and functions read better by their description.
  if (!props || (a.subtype && a.subtype !== "array") || a.type !== "object") return a.description ?? "";
  const more = a.preview!.overflow ? ", …" : "";
  if (a.subtype === "array") return `[${props.map(quoted).join(", ")}${more}]`;
  const name = a.description && a.description !== "Object" ? `${a.description} ` : "";
  return `${name}{${props.map((p) => `${p.name}: ${quoted(p)}`).join(", ")}${more}}`;
}

/** One console call as a line. Fills in %s, drops %c styles. */
export function consoleText(args: readonly RemoteObject[]): string {
  const rest = [...args];
  let first = "";
  if (typeof rest[0]?.value === "string" && rest.length > 1)
    first = String(rest.shift()!.value).replace(/%[sdifoOc%]/g, (m) => {
      if (m === "%%") return "%";
      const a = rest.length ? rest.shift()! : null;
      return !a ? m : m === "%c" ? "" : show(a);
    });
  return [...(first ? [first] : []), ...rest.map(show)].join(" ");
}

const LEVELS: Record<string, ConsoleLine["level"]> = { error: "error", assert: "error", warning: "warn", info: "info", debug: "debug", verbose: "debug" };
export const levelOf = (type: unknown): ConsoleLine["level"] => LEVELS[String(type)] ?? "log";

/** A browser message as a line. Null when it is not useful. */
export function entryLine(e: { level?: string; text?: string; url?: string }): Pick<ConsoleLine, "level" | "text"> | null {
  // Every browser asks for the favicon.
  if (!e.text || /\/favicon\.ico([?#]|$)/.test(e.url ?? "")) return null;
  return { level: levelOf(e.level), text: e.url && !e.text.includes(e.url) ? `${e.text} (${e.url})` : e.text };
}
