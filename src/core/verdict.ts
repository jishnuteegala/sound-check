import {
  checkBrowserProcessing,
  checkClipping,
  checkDeadInput,
  checkLowLevel,
  checkNoisyQuiet,
} from "./checks";
import type { CaptureMeasurements, CheckId, CheckResult, Verdict, VerdictStatus } from "./model";

const REQUIRED_CHECK_IDS = [
  "dead-input",
  "low-level",
  "clipping",
  "noisy-quiet",
  "browser-processing",
] as const satisfies readonly CheckId[];

export function verdictStatus(results: readonly CheckResult[]): VerdictStatus {
  const forcingFailure = results.some((result) => result.status === "check");
  // Missing or duplicated checks make the measurement ambiguous, so never return a false PASS.
  const resultIds = new Set(results.map((result) => result.id));
  const complete =
    results.length === REQUIRED_CHECK_IDS.length &&
    REQUIRED_CHECK_IDS.every((id) => resultIds.has(id));
  return forcingFailure || !complete ? "CHECK" : "PASS";
}

export function deriveVerdict(measurements: CaptureMeasurements): Verdict {
  const { quiet, speak, processing } = measurements;
  const results: CheckResult[] = [
    checkDeadInput(speak),
    checkLowLevel(speak),
    checkClipping(speak),
    checkNoisyQuiet(quiet, speak),
    checkBrowserProcessing(processing),
  ];
  return { status: verdictStatus(results), results, measurements };
}
