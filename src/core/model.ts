export type CheckStatus = "pass" | "check" | "info";

/** How loud a span of samples was: one analyser frame or a whole phase. */
export interface Measurement {
  rms: number;
  peak: number;
  clipCount: number;
}

/** One live capture update: the newest frame and the phase accumulated so far. */
export interface LiveMeasurement {
  frame: Measurement;
  phase: Measurement;
}

/** What the level meter renders; derived from a measurement, never built by hand in the flow. */
export interface LevelView {
  rms: number;
  clipping: boolean;
}

export interface AppliedProcessing {
  autoGainControl: boolean;
  noiseSuppression: boolean;
  echoCancellation: boolean;
}

export interface CaptureMeasurements {
  quiet: Measurement;
  speak: Measurement;
  processing: AppliedProcessing;
}

interface CheckMeasured {
  "dead-input": { speakRms: number };
  "low-level": { speakRms: number; speakPeak: number };
  clipping: { speakPeak: number; clipCount: number };
  "noisy-quiet": { quietRms: number; speakRms: number; ratio: number; unusable: boolean };
  "browser-processing": AppliedProcessing;
}

export type CheckId = keyof CheckMeasured;

export interface CheckResultOf<Id extends CheckId> {
  id: Id;
  label: string;
  status: CheckStatus;
  measured: CheckMeasured[Id];
  threshold: Record<string, number>;
  reason: string;
  nextAction: string;
}

export type CheckResult = { [Id in CheckId]: CheckResultOf<Id> }[CheckId];

export type VerdictStatus = "PASS" | "CHECK";

export interface Verdict {
  status: VerdictStatus;
  results: CheckResult[];
  measurements: CaptureMeasurements;
}
