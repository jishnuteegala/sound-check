import type { LevelView, LiveMeasurement, Measurement } from "./model";
import { thresholds } from "./thresholds";

export function createAccumulator() {
  let count = 0;
  let sumSquares = 0;
  let peak = 0;
  let clipCount = 0;
  return {
    add(samples: Float32Array): void {
      for (const sample of samples) {
        const magnitude = Math.abs(sample);
        sumSquares += sample * sample;
        peak = Math.max(peak, magnitude);
        if (magnitude >= thresholds.clippingPeak) clipCount += 1;
      }
      count += samples.length;
    },
    measurement(): Measurement {
      return { rms: count === 0 ? 0 : Math.sqrt(sumSquares / count), peak, clipCount };
    },
  };
}

export function measureSamples(samples: Float32Array): Measurement {
  const accumulator = createAccumulator();
  accumulator.add(samples);
  return accumulator.measurement();
}

export function isClipping(measurement: Measurement): boolean {
  return measurement.clipCount >= thresholds.clippingSamples;
}

export function phaseLevel(measurement: Measurement): LevelView {
  return { rms: measurement.rms, clipping: isClipping(measurement) };
}

// The meter follows the newest frame, but clipping is judged on the whole phase so far with
// the verdict's own rule, so the live badge can never report clipping the verdict calls clean.
export function liveLevel({ frame, phase }: LiveMeasurement): LevelView {
  return { rms: frame.rms, clipping: isClipping(phase) };
}
