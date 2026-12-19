// The review commands (src-tauri/src/review.rs): a session's changed files, a
// local merge or squash into its base in the project folder, and a test run.

export type MergeResult = { status: "merged"; sha: string } | { status: "conflict"; files: string[] };

export interface TestRun {
  ok: boolean;
  code: number | null;
  tail: string;
  timedOut: boolean;
}

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

export const reviewApi = {
  changedFiles: (folder: string, base: string) => invoke<string[]>("review_changed_files", { folder, base }),
  merge: (project: string, session: string, branch: string, base: string, squash: boolean, title: string) =>
    invoke<MergeResult>("review_merge", { project, session, branch, base, squash, title }),
  runTests: (folder: string, command: string) => invoke<TestRun>("review_run_tests", { folder, command }),
  stopTests: (folder: string) => invoke<void>("review_stop_tests", { folder }),
};
