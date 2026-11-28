// The narration shape, shared by the engines (sidecar) and the thread (UI): a short line
// between steps, as opposed to a reply. No imports, so both sides can load it.

/** Fits the narration shape: up to 240 characters, no blank line, no code fence. */
export const narrationShape = (text: string) => text.trim().length <= 240 && !text.includes("\n\n") && !text.includes("```");

/** Short lines between steps read as narration; long ones are replies. */
export const isNarration = (text: string, followedByTool: boolean) => followedByTool && text.trim().length > 0 && narrationShape(text);
