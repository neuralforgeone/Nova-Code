// Finds what a change to a file can break, and its tests.

/** Test files by name or folder. */
export const isTest = (path: string): boolean => /\.(test|spec)\.|(^|\/)tests\/|_test\./.test(path);

/** Steps from a file to every file that depends on it. */
export function reachOf(usedBy: readonly (readonly number[])[], from: number): Map<number, number> {
  const dist = new Map<number, number>([[from, 0]]);
  // A loop, because recursion could overflow on long chains.
  let wave = [from];
  for (let d = 1; wave.length; d++) {
    const next: number[] = [];
    for (const i of wave) {
      for (const j of usedBy[i] ?? []) {
        if (dist.has(j)) continue;
        dist.set(j, d);
        next.push(j);
      }
    }
    wave = next;
  }
  return dist;
}

/** How many files a change can break. Tests do not count. */
export const breaksOf = (files: readonly { path: string }[], usedBy: readonly (readonly number[])[], i: number): number =>
  [...reachOf(usedBy, i).keys()].filter((j) => j !== i && !isTest(files[j].path)).length;

/** Tests that use a file directly. */
export function testsOf(files: readonly { path: string }[], usedBy: readonly (readonly number[])[], i: number): number[] {
  return (usedBy[i] ?? []).filter((j) => isTest(files[j].path));
}
