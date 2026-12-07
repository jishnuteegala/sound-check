import type { AppliedProcessing, CaptureMeasurements, Measurement } from "../core/model";
import type { AudioDevice, AudioEngine, CaptureCallbacks } from "./engine";

interface FakeScenario {
  devices: AudioDevice[];
  quiet: Measurement;
  speak: Measurement;
  processing: AppliedProcessing;
  deny?: boolean;
}

const scenarios: Record<string, FakeScenario> = {
  pass: {
    devices: [
      { deviceId: "builtin", label: "Built-in Microphone" },
      { deviceId: "usb", label: "Yeti USB Microphone" },
    ],
    quiet: { rms: 0.004, peak: 0.02, clipCount: 0 },
    speak: { rms: 0.09, peak: 0.42, clipCount: 0 },
    processing: {
      autoGainControl: false,
      noiseSuppression: false,
      echoCancellation: false,
    },
  },
  check: {
    devices: [
      { deviceId: "builtin", label: "Built-in Microphone" },
      { deviceId: "usb", label: "Yeti USB Microphone" },
    ],
    quiet: { rms: 0.06, peak: 0.3, clipCount: 0 },
    speak: { rms: 0.12, peak: 0.999, clipCount: 12 },
    processing: {
      autoGainControl: true,
      noiseSuppression: true,
      echoCancellation: false,
    },
  },
};

const WINDOW_MS = 350;

function parseScenario(raw: string | null): FakeScenario {
  if (raw === "deny") return { ...scenarios.pass, deny: true };
  const scenario = Object.hasOwn(scenarios, raw ?? "") ? scenarios[raw ?? ""] : undefined;
  if (!scenario) {
    console.warn(`Unknown ?fake= scenario "${raw}". Expected pass, check, or deny. Using "pass".`);
    return scenarios.pass;
  }
  return scenario;
}

export function createFakeEngine(raw: string | null): AudioEngine {
  const scenario = parseScenario(raw);
  const pending = new Map<ReturnType<typeof setTimeout>, (error: Error) => void>();

  function delay(ms: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(timer);
        resolve();
      }, ms);
      pending.set(timer, reject);
    });
  }

  return {
    requestPermission(): Promise<void> {
      if (scenario.deny) {
        const error = new Error("Microphone access was blocked by the browser.");
        error.name = "NotAllowedError";
        return Promise.reject(error);
      }
      return Promise.resolve();
    },
    listInputs(): Promise<AudioDevice[]> {
      return Promise.resolve(scenario.devices);
    },
    async capture(callbacks?: CaptureCallbacks): Promise<CaptureMeasurements> {
      const runPhase = (phase: "quiet" | "speak"): Promise<void> => {
        callbacks?.onPhase?.(phase);
        const measurement = scenario[phase];
        callbacks?.onLive?.({ frame: measurement, phase: measurement });
        return delay(WINDOW_MS);
      };
      await runPhase("quiet").then(() => runPhase("speak"));
      return { quiet: scenario.quiet, speak: scenario.speak, processing: scenario.processing };
    },
    recordPlayback(): Promise<Blob> {
      return Promise.resolve(new Blob([new Uint8Array(0)], { type: "audio/webm" }));
    },
    reset(): Promise<void> {
      pending.forEach((reject, timer) => {
        clearTimeout(timer);
        reject(new Error("The microphone check was interrupted."));
      });
      pending.clear();
      return Promise.resolve();
    },
  };
}
