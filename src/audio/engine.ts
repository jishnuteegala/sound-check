import { createAccumulator, measureSamples } from "../core/measure";
import type {
  AppliedProcessing,
  CaptureMeasurements,
  LiveMeasurement,
  Measurement,
} from "../core/model";
import { captureDurations } from "../core/thresholds";

export interface AudioDevice {
  deviceId: string;
  label: string;
}

interface AudioPlatform {
  getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream>;
  enumerateDevices(): Promise<MediaDeviceInfo[]>;
  createContext(): AudioContext;
}

export interface PhaseSampler {
  sample(durationMs: number, onLive?: (live: LiveMeasurement) => void): Promise<Measurement>;
  close(): void;
}

export interface AudioEngine {
  requestPermission(deviceId?: string): Promise<void>;
  listInputs(): Promise<AudioDevice[]>;
  capture(callbacks?: CaptureCallbacks): Promise<CaptureMeasurements>;
  recordPlayback(): Promise<Blob>;
  reset(): Promise<void>;
}

export interface CaptureCallbacks {
  onLive?: (live: LiveMeasurement) => void;
  onPhase?: (phase: "quiet" | "speak") => void;
}

export function createAudioEngine(platform: AudioPlatform = browserPlatform()): AudioEngine {
  let stream: MediaStream | undefined;
  let context: AudioContext | undefined;
  let sampler: PhaseSampler | undefined;
  let generation = 0;
  let processing: AppliedProcessing = {
    autoGainControl: false,
    noiseSuppression: false,
    echoCancellation: false,
  };

  async function requestPermission(deviceId?: string): Promise<void> {
    const attempt = ++generation;
    await releaseResources();
    if (attempt !== generation) throw new Error("The microphone check was interrupted.");
    const nextStream = await platform.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        autoGainControl: false,
        noiseSuppression: false,
        echoCancellation: false,
      },
    });
    if (attempt !== generation) {
      nextStream.getTracks().forEach((track) => track.stop());
      throw new Error("The microphone check was interrupted.");
    }
    const track = nextStream.getAudioTracks()[0];
    if (!track) {
      nextStream.getTracks().forEach((extra) => extra.stop());
      throw new Error("No audio track was provided.");
    }
    stream = nextStream;
    const settings = track.getSettings();
    processing = {
      autoGainControl: settings.autoGainControl === true,
      noiseSuppression: settings.noiseSuppression === true,
      echoCancellation: settings.echoCancellation === true,
    };
    context = platform.createContext();
    sampler = createAnalyserSampler(context, stream);
  }

  return {
    requestPermission,
    async listInputs(): Promise<AudioDevice[]> {
      const devices = await platform.enumerateDevices();
      return devices
        .filter((device) => device.kind === "audioinput")
        .map(({ deviceId, label }) => ({ deviceId, label }));
    },
    async capture(callbacks): Promise<CaptureMeasurements> {
      const active = sampler;
      if (!active) throw new Error("Microphone permission is required before capture.");
      callbacks?.onPhase?.("quiet");
      const quiet = await active.sample(captureDurations.quietMs, callbacks?.onLive);
      callbacks?.onPhase?.("speak");
      const speak = await active.sample(captureDurations.speakMs, callbacks?.onLive);
      return { quiet, speak, processing };
    },
    recordPlayback(): Promise<Blob> {
      if (!stream || typeof MediaRecorder === "undefined") {
        return Promise.reject(new Error("Playback capture is not available in this browser."));
      }
      const activeStream = stream;
      return new Promise((resolve, reject) => {
        const recorder = new MediaRecorder(activeStream);
        const chunks: Blob[] = [];
        recorder.addEventListener("dataavailable", (event) => {
          if (event.data.size > 0) chunks.push(event.data);
        });
        recorder.addEventListener("error", () =>
          reject(new Error("Playback capture could not start.")),
        );
        recorder.addEventListener("stop", () =>
          resolve(new Blob(chunks, { type: recorder.mimeType })),
        );
        recorder.start();
        window.setTimeout(() => recorder.state === "recording" && recorder.stop(), 10_000);
      });
    },
    async reset(): Promise<void> {
      generation += 1;
      await releaseResources();
    },
  };

  async function releaseResources(): Promise<void> {
    sampler?.close();
    sampler = undefined;
    stream?.getTracks().forEach((track) => track.stop());
    stream = undefined;
    const activeContext = context;
    context = undefined;
    if (activeContext) await activeContext.close();
  }
}

// Each animation frame reads one analyser window; the phase measurement and the live updates
// come from the same frames, so the live view and the verdict agree on what was heard.
export function createAnalyserSampler(context: AudioContext, stream: MediaStream): PhaseSampler {
  const source = context.createMediaStreamSource(stream);
  const analyser = context.createAnalyser();
  analyser.fftSize = 2048;
  source.connect(analyser);
  let closed = false;
  let pending: { frame?: number; reject: (error: Error) => void } | undefined;

  return {
    sample(durationMs, onLive): Promise<Measurement> {
      return new Promise((resolve, reject) => {
        if (closed) {
          reject(new Error("The microphone check was interrupted."));
          return;
        }
        if (pending) {
          reject(new Error("A microphone sample is already in progress."));
          return;
        }
        const phase = createAccumulator();
        const buffer = new Float32Array(analyser.fftSize);
        const startedAt = performance.now();
        pending = { reject };
        const collect = () => {
          if (closed) return;
          if (pending) pending.frame = undefined;
          analyser.getFloatTimeDomainData(buffer);
          phase.add(buffer);
          onLive?.({ frame: measureSamples(buffer), phase: phase.measurement() });
          if (closed) return;
          if (performance.now() - startedAt < durationMs) {
            pending = { frame: window.requestAnimationFrame(collect), reject };
          } else {
            pending = undefined;
            resolve(phase.measurement());
          }
        };
        collect();
      });
    },
    close(): void {
      if (closed) return;
      closed = true;
      if (pending) {
        if (pending.frame !== undefined) window.cancelAnimationFrame(pending.frame);
        const { reject } = pending;
        pending = undefined;
        reject(new Error("The microphone check was interrupted."));
      }
      source.disconnect();
      analyser.disconnect();
    },
  };
}

function browserPlatform(): AudioPlatform {
  return {
    getUserMedia: (constraints) => navigator.mediaDevices.getUserMedia(constraints),
    enumerateDevices: () => navigator.mediaDevices.enumerateDevices(),
    createContext: () => new AudioContext(),
  };
}
