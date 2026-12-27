import { describe, expect, it } from "vitest";
import type { PendingQuestion } from "../types";
import { answerOptionsPreview, getDefsFor, isAutoComputableKind } from "./questions";

function pending(over: Partial<PendingQuestion>): PendingQuestion {
  return {
    id: "q",
    defId: "test",
    mode: "standard",
    category: "matching",
    kind: "poi-match",
    group: "test",
    label: "test",
    icon: "❓",
    prompt: "test",
    at: { lat: 0, lng: 0 },
    askedAtSec: 0,
    repeatCount: 0,
    askKey: "test",
    params: {},
    ...over,
  };
}

describe("possible-answer preview", () => {
  it("shows Higher / Lower / Equal for weather questions such as wind speed", () => {
    const p = pending({ category: "weather", kind: "weather", label: "Wind speed", params: { weatherKey: "wind" } });
    const opts = answerOptionsPreview(p);
    expect(opts.map((o) => o.label)).toEqual(["Higher", "Lower", "Equal"]);
    expect(opts[0].hint).toContain("wind speed");
    expect(opts[1].hint).toContain("wind speed");
    expect(opts[2].hint).toContain("tie tolerance");
  });

  it("shows the two matching answers with the specific feature name", () => {
    const p = pending({ kind: "poi-match", label: "Golf course", params: { poiKey: "golf-course" } });
    const opts = answerOptionsPreview(p);
    expect(opts.map((o) => o.label)).toEqual(["Yes · same", "No · different"]);
    expect(opts[0].hint).toContain("golf course");
  });

  it("shows Yes / No for radar and the radar distance, Hotter / Colder for thermometer", () => {
    expect(answerOptionsPreview(pending({ kind: "radar", params: { radiusM: 1609, radiusLabel: "1 mi" } })).map((o) => o.label)).toEqual(["Yes", "No"]);
    expect(answerOptionsPreview(pending({ kind: "radar", params: { radiusM: 1609, radiusLabel: "1 mi" } }))[0].hint).toContain("1 mi");
    expect(answerOptionsPreview(pending({ kind: "thermometer", params: {} })).map((o) => o.label)).toEqual(["Hotter", "Colder"]);
  });

  it("shows Closer / Further for measuring questions", () => {
    for (const kind of ["poi-measure", "water-measure", "elevation-measure", "admin-border", "field-measure"] as const) {
      const opts = answerOptionsPreview(pending({ kind, params: { poiKey: "museum", adminRank: 1 } }));
      expect(opts.map((o) => o.label)).toEqual(["Closer", "Further"]);
    }
  });

  it("uses the seekers' actual admin division in the admin-match hints", () => {
    const opts = answerOptionsPreview(
      pending({ kind: "admin-match", params: { adminRank: 2 } }),
      { adminSeekerName: "Suffolk County" },
    );
    expect(opts.map((o) => o.label)).toEqual(["Yes", "No"]);
    expect(opts[0].hint).toContain("2nd admin division");
    expect(opts[0].hint).toContain("Suffolk County");
  });

  it("shows manual field-check answers, POI tentacle options and photo options", () => {
    expect(answerOptionsPreview(pending({ kind: "field-match", label: "Transit line" })).map((o) => o.label)).toEqual([
      "Yes, it stops there",
      "No, it doesn't stop there",
    ]);
    expect(answerOptionsPreview(pending({ kind: "field-match", label: "Street or path" })).map((o) => o.label)).toEqual(["Yes, same", "No, different"]);
    const tentacle = answerOptionsPreview(pending({ kind: "tentacle", params: { poiKey: "museum" } }));
    expect(tentacle.map((o) => o.label)).toEqual(["Named museum", "Outside reach", "Null"]);
    expect(answerOptionsPreview(pending({ kind: "photo", label: "Photo" })).map((o) => o.label)).toEqual(["Photo sent", "Can't answer"]);
  });

  it("transit line is a manual field check in both modes and is not auto-computable", () => {
    for (const mode of ["standard", "expert"] as const) {
      const def = getDefsFor(mode, "small", "matching").find((d) => d.label === "Transit line")!;
      expect(def.kind).toBe("field-match");
      expect(isAutoComputableKind(def.kind, false)).toBe(false);
    }
  });
});
