// Terminal font stack. Geist Mono (bundled) draws the text; Nerd Font and
// Powerline fonts that are already installed fill in prompt glyphs
// (oh-my-posh, starship, powerlevel10k). Nothing extra is bundled: a font in
// the list that is not installed is simply skipped by the browser.

export const NERD_FALLBACKS = [
  "CaskaydiaCove Nerd Font",
  "CaskaydiaCove Nerd Font Mono",
  "CaskaydiaMono Nerd Font",
  "JetBrainsMono Nerd Font",
  "JetBrainsMono Nerd Font Mono",
  "MesloLGS NF",
  "MesloLGS Nerd Font",
  "FiraCode Nerd Font",
  "FiraCode Nerd Font Mono",
  "Hack Nerd Font",
  "Symbols Nerd Font Mono",
  "Symbols Nerd Font",
  "Cascadia Code PL",
  "Cascadia Mono PL",
  "Cascadia Code",
  "Consolas",
  "Segoe UI Symbol",
];

const GENERIC = new Set(["monospace", "ui-monospace", "serif", "sans-serif", "system-ui"]);

const quote = (name: string) => {
  const n = name.trim().replace(/^["']|["']$/g, "");
  return GENERIC.has(n) ? n : `"${n.replace(/"/g, "")}"`;
};

/**
 * The CSS font-family for terminals: the user's font(s) first (a single name
 * or a comma list), then Geist Mono, then the installed-font fallbacks.
 */
export function terminalFontFamily(user = ""): string {
  const names = [
    ...user.split(",").map((s) => s.trim()).filter(Boolean),
    "Geist Mono",
    ...NERD_FALLBACKS,
    "ui-monospace",
    "monospace",
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const n of names) {
    const q = quote(n);
    const key = q.toLowerCase();
    if (q === '""' || seen.has(key)) continue;
    seen.add(key);
    out.push(q);
  }
  return out.join(", ");
}
