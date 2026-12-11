// A session finishing in another project marks that project; the open project's own
// sessions and multi-run runs do not.
import { describe, expect, it } from "vitest";
import { finishedElsewhere } from "./elsewhere";

describe("sessions finishing in other projects", () => {
  it("reports a working session elsewhere that finished or failed, once", () => {
    const prev = new Map<string, string>();
    finishedElsewhere(prev, [{ id: "a", project: "C:/p2", state: "working" }, { id: "b", project: "C:/p2", state: "waiting" }, { id: "c", project: "C:/p1", state: "working" }], "C:/p1");
    const now = [{ id: "a", project: "C:/p2", state: "done" }, { id: "b", project: "C:/p2", state: "failed" }, { id: "c", project: "C:/p1", state: "done" }];
    expect(finishedElsewhere(prev, now, "C:/p1").map((s) => s.id)).toEqual(["a", "b"]);
    expect(finishedElsewhere(prev, now, "C:/p1")).toEqual([]);
  });

  it("ignores runs of a multi-run, sessions that were never working, and the first look after a restart", () => {
    const prev = new Map<string, string>();
    expect(finishedElsewhere(prev, [{ id: "a", project: "C:/p2", state: "done" }], "C:/p1")).toEqual([]);
    finishedElsewhere(prev, [{ id: "r", project: "C:/p2", state: "working", run: true }, { id: "i", project: "C:/p2", state: "idle" }], "C:/p1");
    expect(finishedElsewhere(prev, [{ id: "r", project: "C:/p2", state: "done", run: true }, { id: "i", project: "C:/p2", state: "done" }], "C:/p1")).toEqual([]);
  });
});
