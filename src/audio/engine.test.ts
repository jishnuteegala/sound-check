import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { thresholds } from "../core/thresholds";
import { createAnalyserSampler, createAudioEngine } from "./engine";

const FFT_SIZE = 2048;
let frames: FrameRequestCallback[];
let frameIds: number;
let now: number;
const cancelAnimationFrame = vi.fn();

function fakeContext(fill: (buffer: Float32Array) => void) {
  const source = { connect: vi.fn(), disconnect: vi.fn() };
  const analyser = {
    connect: vi.fn(),
    disconnect: vi.fn(),
    fftSize: 0,
    getFloatTimeDomainData: fill,
  };
  return {
    analyser,
    source,
    context: {
      createMediaStreamSource: () => source,
      createAnalyser: () => analyser,
    } as unknown as AudioContext,
  };
}

function runFrame(): void {
  now += 16;
  frames.shift()?.(now);
}

beforeEach(() => {
  frames = [];
  frameIds = 0;
  now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.stubGlobal("window", {
    requestAnimationFrame: (callback: FrameRequestCallback) => {
      frames.push(callback);
      return ++frameIds;
    },
    cancelAnimationFrame,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  cancelAnimationFrame.mockClear();
});

describe("analyser sampler", () => {
  it("settles a pending sample when closed mid-capture", async () => {
    const { context, analyser, source } = fakeContext((buffer) => buffer.fill(0.1));
    const sampler = createAnalyserSampler(context, {} as MediaStream);
    const pending = sampler.sample(3_000);
    runFrame();
    sampler.close();
    await expect(pending).rejects.toThrow("The microphone check was interrupted.");
    expect(cancelAnimationFrame).toHaveBeenCalledWith(2);
    expect(frames).toHaveLength(1);
    expect(source.disconnect).toHaveBeenCalled();
    expect(analyser.disconnect).toHaveBeenCalled();
  });

  it("stops scheduling frames and rejects when closed inside onLive", async () => {
    const { context, analyser, source } = fakeContext((buffer) => buffer.fill(0.1));
    const sampler = createAnalyserSampler(context, {} as MediaStream);
    const pending = sampler.sample(3_000, () => sampler.close());
    await expect(pending).rejects.toThrow("The microphone check was interrupted.");
    expect(frames).toHaveLength(0);
    expect(cancelAnimationFrame).not.toHaveBeenCalled();
    expect(source.disconnect).toHaveBeenCalledTimes(1);
    expect(analyser.disconnect).toHaveBeenCalledTimes(1);
  });

  it("rejects an overlapping sample without disturbing the active one", async () => {
    const { context } = fakeContext((buffer) => buffer.fill(0.1));
    const sampler = createAnalyserSampler(context, {} as MediaStream);
    const first = sampler.sample(3_000);
    await expect(sampler.sample(3_000)).rejects.toThrow(
      "A microphone sample is already in progress.",
    );
    sampler.close();
    await expect(first).rejects.toThrow("The microphone check was interrupted.");
  });

  it("closes cleanly when no sample is pending", () => {
    const { context } = fakeContext((buffer) => buffer.fill(0));
    const sampler = createAnalyserSampler(context, {} as MediaStream);
    expect(() => sampler.close()).not.toThrow();
    expect(cancelAnimationFrame).not.toHaveBeenCalled();
  });

  it("reports live frames from the same samples the phase measurement uses", async () => {
    const { context } = fakeContext((buffer) => {
      buffer.fill(0.1);
      buffer[0] = 1;
    });
    const sampler = createAnalyserSampler(context, {} as MediaStream);
    const live: { frameClips: number; phaseClips: number }[] = [];
    const pending = sampler.sample(32, ({ frame, phase }) =>
      live.push({ frameClips: frame.clipCount, phaseClips: phase.clipCount }),
    );
    while (frames.length > 0) runFrame();
    const measured = await pending;
    expect(live).toEqual([
      { frameClips: 1, phaseClips: 1 },
      { frameClips: 1, phaseClips: 2 },
      { frameClips: 1, phaseClips: 3 },
    ]);
    expect(measured.clipCount).toBe(thresholds.clippingSamples);
    expect(measured.peak).toBe(1);
    expect(measured.rms).toBeCloseTo(Math.sqrt((1 + 0.01 * (FFT_SIZE - 1)) / FFT_SIZE), 6);
  });
});

describe("audio engine", () => {
  it("stops a late-resolving stream when reset runs during permission acquisition", async () => {
    let resolveStream!: (stream: MediaStream) => void;
    let promptOpened!: () => void;
    const prompted = new Promise<void>((resolve) => {
      promptOpened = resolve;
    });
    const stop = vi.fn();
    const createContext = vi.fn();
    const engine = createAudioEngine({
      getUserMedia: () => {
        promptOpened();
        return new Promise<MediaStream>((resolve) => {
          resolveStream = resolve;
        });
      },
      enumerateDevices: () => Promise.resolve([]),
      createContext,
    });
    const pending = engine.requestPermission();
    await prompted;
    await engine.reset();
    resolveStream({
      getTracks: () => [{ stop }],
      getAudioTracks: () => [{ stop, getSettings: () => ({}) }],
    } as unknown as MediaStream);
    await expect(pending).rejects.toThrow("The microphone check was interrupted.");
    expect(stop).toHaveBeenCalledTimes(1);
    expect(createContext).not.toHaveBeenCalled();
  });
});
