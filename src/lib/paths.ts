// Helpers for the forward-slash relative paths the Rust side sends.

export const basename = (p: string): string => p.slice(p.lastIndexOf("/") + 1);

/** Parent folder of a relative path; "" for top-level entries. */
export const dirname = (p: string): string => {
  const i = p.lastIndexOf("/");
  return i < 0 ? "" : p.slice(0, i);
};

export const join = (dir: string, name: string): string => (dir ? `${dir}/${name}` : name);

/** True when `p` is `base` itself or inside it. */
export const isUnder = (p: string, base: string): boolean => p === base || p.startsWith(`${base}/`);

/** Moves `p` from under `from` to under `to` (for renames of folders); unchanged otherwise. */
export const rebase = (p: string, from: string, to: string): string => (isUnder(p, from) ? to + p.slice(from.length) : p);

/** Last folder name of an absolute OS path, for showing a project name. */
export const folderName = (abs: string): string => {
  const parts = abs.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? abs;
};
