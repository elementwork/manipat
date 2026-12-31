import { describe, expect, it } from "vitest";
import { deriveDifficultyScore, difficultyRamp } from "../src/index.js";

describe("component-derived difficulty score", () => {
  it("is a clamped weighted mean of measured subscores, raw = normalized * 100", () => {
    const score = deriveDifficultyScore([
      { value: 0.5, weight: 2 },
      { value: 1 },
      { value: 2 }, // clamped to 1
      { value: -1 }, // clamped to 0
    ]);
    expect(score.normalized).toBeCloseTo((0.5 * 2 + 1 + 1 + 0) / 5);
    expect(score.raw).toBeCloseTo(score.normalized * 100);
  });

  it("rejects empty subscores and non-positive weights", () => {
    expect(() => deriveDifficultyScore([])).toThrow(RangeError);
    expect(() => deriveDifficultyScore([{ value: 0.5, weight: 0 }])).toThrow(RangeError);
  });

  it("ramps measured values between floor and cap", () => {
    expect(difficultyRamp(4, 4, 32)).toBe(0);
    expect(difficultyRamp(32, 4, 32)).toBe(1);
    expect(difficultyRamp(18, 4, 32)).toBeCloseTo(0.5);
    expect(() => difficultyRamp(1, 2, 2)).toThrow(RangeError);
  });
});
