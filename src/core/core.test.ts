import { describe, expect, it } from "vitest";
import {
  checkBrowserProcessing,
  checkClipping,
  checkDeadInput,
  checkLowLevel,
  checkNoisyQuiet,
} from "./checks";
import { createAccumulator, liveLevel, measureSamples, phaseLevel } from "./measure";
import type { CheckResult, Measurement } from "./model";
import { thresholds } from "./thresholds";
import { deriveVerdict, verdictStatus } from "./verdict";

const silence = new Float32Array(32);
const lowSpeech = new Float32Array(32).fill(0.01);
const clipped = Float32Array.from([0.99, -0.99, 1, ...Array.from({ length: 29 }, () => 0.2)]);
const noisyQuiet = new Float32Array(32).fill(0.065);
const cleanSpeech = new Float32Array(32).fill(0.1);

function cleanResults(): CheckResult[] {
  const quiet = measureSamples(new Float32Array(32).fill(0.01));
  const speak = measureSamples(cleanSpeech);
  return [
    checkDeadInput(speak),
    checkLowLevel(speak),
    checkClipping(speak),
    checkNoisyQuiet(quiet, speak),
    checkBrowserProcessing({
      autoGainControl: false,
      noiseSuppression: false,
      echoCancellation: false,
    }),
  ];
}

describe("check runners", () => {
  it("classifies synthetic audio fixtures", () => {
    expect(checkDeadInput(measureSamples(silence)).status).toBe("check");
    expect(checkLowLevel(measureSamples(lowSpeech)).status).toBe("check");
    expect(checkClipping(measureSamples(clipped)).status).toBe("check");
    expect(checkNoisyQuiet(measureSamples(noisyQuiet), measureSamples(cleanSpeech)).status).toBe(
      "info",
    );
    expect(
      checkNoisyQuiet(measureSamples(new Float32Array(32).fill(0.01)), measureSamples(cleanSpeech))
        .status,
    ).toBe("pass");
    expect(
      checkBrowserProcessing({
        autoGainControl: true,
        noiseSuppression: false,
        echoCancellation: false,
      }).status,
    ).toBe("info");
  });

  it("holds every threshold boundary", () => {
    expect(checkDeadInput(phase(thresholds.deadRms - 0.0001)).status).toBe("check");
    expect(checkDeadInput(phase(thresholds.deadRms)).status).toBe("check");
    expect(checkDeadInput(phase(thresholds.deadRms + 0.0001)).status).toBe("pass");
    expect(checkDeadInput(phase(0.0029)).status).toBe("check");
    expect(checkDeadInput(phase(0.0031)).status).toBe("pass");

    expect(checkLowLevel(phase(thresholds.lowSpeechRms - 0.0001)).status).toBe("check");
    expect(checkLowLevel(phase(thresholds.lowSpeechRms)).status).toBe("check");
    expect(checkLowLevel(phase(thresholds.lowSpeechRms + 0.0001)).status).toBe("pass");

    expect(checkClipping(phase(0.2, thresholds.clippingSamples - 1)).status).toBe("pass");
    expect(checkClipping(phase(0.2, thresholds.clippingSamples)).status).toBe("check");
    expect(checkClipping(phase(0.2, thresholds.clippingSamples + 1)).status).toBe("check");

    expect(
      checkNoisyQuiet(phase(0.1 * (thresholds.noisyQuietRatio - 0.01)), phase(0.1)).status,
    ).toBe("pass");
    expect(checkNoisyQuiet(phase(0.1 * thresholds.noisyQuietRatio), phase(0.1)).status).toBe(
      "info",
    );
    expect(
      checkNoisyQuiet(phase(0.1 * (thresholds.noisyQuietRatio + 0.01)), phase(0.1)).status,
    ).toBe("info");

    expect(checkNoisyQuiet(phase(0.65), phase(1)).status).toBe("info");
    expect(checkNoisyQuiet(phase(0.8), phase(1)).status).toBe("check");
    expect(checkNoisyQuiet(phase(0.81), phase(1)).status).toBe("check");
  });

  it("does not stack a noise failure on dead input", () => {
    expect(checkNoisyQuiet(phase(0.05), phase(0)).status).toBe("pass");
    expect(checkNoisyQuiet(phase(0.05), phase(thresholds.deadRms)).status).toBe("pass");
    expect(checkNoisyQuiet(phase(0.05), phase(thresholds.deadRms + 0.0001)).status).not.toBe(
      "pass",
    );
  });
});

describe("measureSamples", () => {
  it("counts samples at or above the clipping-peak boundary", () => {
    expect(measureSamples(Float32Array.of(0.97)).clipCount).toBe(0);
    expect(measureSamples(Float32Array.of(-0.98)).clipCount).toBe(1);
    expect(measureSamples(Float32Array.of(0.99)).clipCount).toBe(1);
  });

  it("accumulates frames into the same measurement as the concatenated samples", () => {
    const frames = [Float32Array.of(0.1, -0.99), Float32Array.of(0.5, 0.2, 1)];
    const accumulator = createAccumulator();
    frames.forEach((frame) => accumulator.add(frame));
    const whole = measureSamples(Float32Array.of(...frames[0], ...frames[1]));
    const accumulated = accumulator.measurement();
    expect(accumulated.rms).toBeCloseTo(whole.rms, 12);
    expect(accumulated).toEqual({ ...whole, rms: accumulated.rms });
    expect(createAccumulator().measurement()).toEqual({ rms: 0, peak: 0, clipCount: 0 });
  });
});

describe("level views", () => {
  it("judges live clipping on the phase so far with the verdict rule", () => {
    const frame = phase(0.3, 1);
    const belowThreshold = phase(0.2, thresholds.clippingSamples - 1);
    const atThreshold = phase(0.2, thresholds.clippingSamples);
    expect(liveLevel({ frame, phase: belowThreshold })).toEqual({ rms: 0.3, clipping: false });
    expect(checkClipping(belowThreshold).status).toBe("pass");
    expect(liveLevel({ frame, phase: atThreshold })).toEqual({ rms: 0.3, clipping: true });
    expect(checkClipping(atThreshold).status).toBe("check");
  });

  it("derives verdict evidence from the speaking phase", () => {
    expect(phaseLevel(phase(0.09))).toEqual({ rms: 0.09, clipping: false });
    expect(phaseLevel(phase(0.12, 12))).toEqual({ rms: 0.12, clipping: true });
  });
});

describe("verdictStatus", () => {
  it.each([
    ["all pass", cleanResults(), "PASS"],
    ["dead input", replace(cleanResults(), "dead-input", "check"), "CHECK"],
    ["low level", replace(cleanResults(), "low-level", "check"), "CHECK"],
    ["clipping", replace(cleanResults(), "clipping", "check"), "CHECK"],
    ["mild noisy quiet", noisyResult(false), "PASS"],
    ["unusable noisy quiet", noisyResult(true), "CHECK"],
    ["browser processing note", replace(cleanResults(), "browser-processing", "info"), "PASS"],
    ["missing result ambiguity", cleanResults().slice(0, 4), "CHECK"],
  ])("returns %s as %s", (_name, results, status) => {
    expect(verdictStatus(results)).toBe(status);
  });

  it("never returns PASS while a forcing check is present", () => {
    for (const id of ["dead-input", "low-level", "clipping"] as const) {
      expect(verdictStatus(replace(cleanResults(), id, "check"))).toBe("CHECK");
    }
  });
});

describe("deriveVerdict", () => {
  it("runs every check and keeps the typed measurements", () => {
    const measurements = {
      quiet: phase(0.004),
      speak: phase(0.12, 12),
      processing: { autoGainControl: false, noiseSuppression: false, echoCancellation: false },
    };
    const verdict = deriveVerdict(measurements);
    expect(verdict.status).toBe("CHECK");
    expect(verdict.measurements).toBe(measurements);
    expect(verdict.results.map((result) => [result.id, result.status])).toEqual([
      ["dead-input", "pass"],
      ["low-level", "pass"],
      ["clipping", "check"],
      ["noisy-quiet", "pass"],
      ["browser-processing", "pass"],
    ]);
  });
});

function phase(rms: number, clipCount = 0): Measurement {
  return { rms, peak: clipCount > 0 ? thresholds.clippingPeak : rms, clipCount };
}

function replace(
  results: CheckResult[],
  id: CheckResult["id"],
  status: CheckResult["status"],
): CheckResult[] {
  return results.map((result) => (result.id === id ? { ...result, status } : result));
}

function noisyResult(unusable: boolean): CheckResult[] {
  const results = cleanResults();
  for (const result of results) {
    if (result.id !== "noisy-quiet") continue;
    result.status = unusable ? "check" : "info";
    result.measured.unusable = unusable;
  }
  return results;
}
