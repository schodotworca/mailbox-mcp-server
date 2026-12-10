import { describe, it, expect } from "vitest";
import { latestDueSlot, scheduledSlot } from "../../src/aim/schedule.js";
describe("AIM Warsaw schedule planning", () => {
  it.each([
    ["2026-01-15T05:59:59Z", "2026-01-14"],
    ["2026-01-15T06:00:00Z", "2026-01-15"],
    ["2026-07-15T04:59:59Z", "2026-07-14"],
    ["2026-07-15T05:00:00Z", "2026-07-15"],
    ["2026-03-29T04:59:59Z", "2026-03-28"],
    ["2026-03-29T05:00:00Z", "2026-03-29"],
    ["2026-10-25T05:59:59Z", "2026-10-24"],
    ["2026-10-25T06:00:00Z", "2026-10-25"],
  ])("%s maps to Warsaw slot %s", (now, slot) => {
    expect(latestDueSlot(new Date(now))).toBe(slot);
  });
  it("does not run before activation or repeat a completed slot, and catches missed slots", () => {
    const activation = new Date("2026-12-10T00:00:00Z");
    expect(
      scheduledSlot(new Date("2026-12-10T05:00:00Z"), activation),
    ).toBeNull();
    expect(
      scheduledSlot(new Date("2026-12-10T07:00:00Z"), activation, "2026-12-10"),
    ).toBeNull();
    expect(
      scheduledSlot(new Date("2026-12-13T04:00:00Z"), activation, "2026-12-10"),
    ).toBe("2026-12-12");
  });
});
