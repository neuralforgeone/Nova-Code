// "Clone from GitHub": what the user typed becomes a clone URL and a default folder name.
// The Rust side (power.rs project_clone) runs the clone; it adds no credentials.

export interface CloneTarget {
  url: string;
  /** The folder a clone gets by default: the repository's name. */
  name: string;
}

const SEG = /^[A-Za-z0-9_.-]+$/;
/** One path part of a repository (an owner or a group): letters, digits, `-`, `_`, `.`. */
const seg = (x: string) => SEG.test(x) && x !== "." && x !== "..";
/** The folder name for a repository part: "app.git" is "app". */
const repoName = (x: string): string | null => {
  const n = x.replace(/\.git$/, "");
  return seg(n) ? n : null;
};

/**
 * The clone URL and folder name for a repository the user typed, or null when it
 * is not one: `owner/name` (GitHub), an https URL, or `git@host:owner/name(.git)`.
 * URLs with a user name or password are refused, so a token never lands in .git/config.
 */
export function cloneTarget(input: string): CloneTarget | null {
  const s = input.trim();
  if (!s || /\s/.test(s)) return null;

  const short = /^([^/:@]+)\/([^/:@]+)$/.exec(s);
  if (short) {
    const name = seg(short[1]) ? repoName(short[2]) : null;
    return name ? { url: `https://github.com/${short[1]}/${name}.git`, name } : null;
  }

  const ssh = /^git@([A-Za-z0-9.-]+):(.+)$/.exec(s);
  if (ssh) {
    const parts = ssh[2].split("/");
    const name = parts.length === 2 && seg(parts[0]) ? repoName(parts[1]) : null;
    return name ? { url: s, name } : null;
  }

  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || !u.hostname || u.username || u.password || u.search || u.hash) return null;
  const parts = u.pathname.replace(/\/+$/, "").split("/").slice(1);
  const name = parts.length >= 2 && parts.slice(0, -1).every(seg) ? repoName(parts[parts.length - 1]) : null;
  return name ? { url: s, name } : null;
}

/** Joins a folder and a name with the folder's own separator. */
export function joinPath(dir: string, name: string): string {
  const base = dir.replace(/[\\/]+$/, "");
  return `${base}${dir.includes("\\") ? "\\" : "/"}${name}`;
}

/**
 * Where a clone goes by default: the folder of the last project, else Documents\GitHub
 * when it exists, else the home folder.
 */
export function cloneParent(o: { lastProject?: string; githubDir?: string | null; home?: string | null }): string {
  if (o.lastProject) {
    const p = o.lastProject.replace(/[\\/]+$/, "");
    const i = Math.max(p.lastIndexOf("\\"), p.lastIndexOf("/"));
    if (i > 0) return p.slice(0, i);
  }
  return o.githubDir ?? o.home ?? "";
}
