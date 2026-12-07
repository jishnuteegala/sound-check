import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import type { AudioEngine, CaptureCallbacks } from "./audio/engine";
import { createCheckController, type CheckState } from "./check-controller";
import type { CaptureMeasurements, Measurement } from "./core/model";

const devices = [
  { deviceId: "builtin", label: "Built-in Microphone" },
  { deviceId: "usb", label: "Yeti USB Microphone" },
];

const cleanSpeak: Measurement = { rms: 0.09, peak: 0.42, clipCount: 0 };
const quiet: Measurement = { rms: 0.004, peak: 0.02, clipCount: 0 };
const processingOff = { autoGainControl: false, noiseSuppression: false, echoCancellation: false };

function namedError(name: string, message: string): Error {
  return Object.assign(new Error(message), { name });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function scriptedCapture(speak: Measurement, speakFrames: Measurement[] = [speak]) {
  return async (callbacks?: CaptureCallbacks): Promise<CaptureMeasurements> => {
    callbacks?.onPhase?.("quiet");
    callbacks?.onLive?.({ frame: quiet, phase: quiet });
    callbacks?.onPhase?.("speak");
    let clipCount = 0;
    for (const frame of speakFrames) {
      clipCount += frame.clipCount;
      callbacks?.onLive?.({ frame, phase: { ...speak, clipCount } });
    }
    return { quiet, speak, processing: processingOff };
  };
}

function stubEngine(overrides: Partial<AudioEngine> = {}) {
  return {
    requestPermission: vi.fn<AudioEngine["requestPermission"]>(
      overrides.requestPermission ?? (() => Promise.resolve()),
    ),
    listInputs: vi.fn<AudioEngine["listInputs"]>(
      overrides.listInputs ?? (() => Promise.resolve(devices)),
    ),
    capture: vi.fn<AudioEngine["capture"]>(overrides.capture ?? scriptedCapture(cleanSpeak)),
    recordPlayback: vi.fn<AudioEngine["recordPlayback"]>(
      overrides.recordPlayback ?? (() => Promise.resolve(new Blob([], { type: "audio/webm" }))),
    ),
    reset: vi.fn<AudioEngine["reset"]>(overrides.reset ?? (() => Promise.resolve())),
  };
}

function record(controller: ReturnType<typeof createCheckController>): CheckState[] {
  const seen: CheckState[] = [];
  controller.subscribe(() => seen.push(controller.getState()));
  return seen;
}

async function atDevices(engine: AudioEngine) {
  const controller = createCheckController(engine);
  await controller.requestPermission();
  return controller;
}

let urls = 0;
let createUrl: MockInstance<typeof URL.createObjectURL>;
let revokeUrl: MockInstance<typeof URL.revokeObjectURL>;

beforeEach(() => {
  urls = 0;
  createUrl = vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:test-${++urls}`);
  revokeUrl = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("permission", () => {
  it("lists inputs and preselects the first one once access is granted", async () => {
    const engine = stubEngine();
    const controller = createCheckController(engine);
    const seen = record(controller);
    await controller.requestPermission();
    expect(seen[0].flow.screen).toBe("permission");
    expect(controller.getState()).toMatchObject({
      flow: { screen: "devices", phase: "quiet" },
      devices,
      selectedDevice: "builtin",
      error: "",
    });
    expect(engine.requestPermission).toHaveBeenCalledWith();
  });

  it("falls back to the browser default when no inputs are listed", async () => {
    const controller = await atDevices(stubEngine({ listInputs: () => Promise.resolve([]) }));
    expect(controller.getState().selectedDevice).toBe("");
  });

  it.each([
    [
      "a denied prompt",
      namedError("NotAllowedError", "Permission denied"),
      "blocked",
      "Permission denied",
    ],
    [
      "a missing device",
      namedError("NotFoundError", "Requested device not found."),
      "blocked",
      "Requested device not found.",
    ],
    ["a non-Error rejection", "nope", "blocked", "Microphone permission was not granted."],
    ["a dismissed prompt", namedError("NotAllowedError", "Permission dismissed"), "idle", ""],
    ["an aborted prompt", namedError("AbortError", "Prompt closed"), "idle", ""],
  ])("routes %s through transition", async (_name, failure, screen, error) => {
    const engine = stubEngine({ requestPermission: () => Promise.reject(failure) });
    const controller = createCheckController(engine);
    await controller.requestPermission();
    expect(controller.getState()).toMatchObject({ flow: { screen, phase: "quiet" }, error });
    expect(engine.reset).toHaveBeenCalledTimes(1);
  });

  it("blocks when listing inputs fails after access was granted", async () => {
    const engine = stubEngine({ listInputs: () => Promise.reject(new Error("enumerate failed")) });
    const controller = await atDevices(engine);
    expect(controller.getState()).toMatchObject({
      flow: { screen: "blocked" },
      error: "enumerate failed",
    });
  });

  it("returns to idle with a clean error from the blocked screen", async () => {
    const engine = stubEngine({
      requestPermission: () => Promise.reject(namedError("NotAllowedError", "denied")),
    });
    const controller = createCheckController(engine);
    await controller.requestPermission();
    await controller.reset();
    expect(controller.getState()).toMatchObject({ flow: { screen: "idle" }, error: "" });
  });
});

describe("device selection", () => {
  it("captures from the selected input", async () => {
    const engine = stubEngine();
    const controller = await atDevices(engine);
    controller.selectDevice("usb");
    await controller.startCheck();
    expect(engine.requestPermission).toHaveBeenLastCalledWith("usb");
  });

  it("asks for the browser default when no input is selected", async () => {
    const engine = stubEngine();
    const controller = await atDevices(engine);
    controller.selectDevice("");
    await controller.startCheck();
    expect(engine.requestPermission).toHaveBeenLastCalledWith(undefined);
  });

  it("does not notify for a selection that did not change", async () => {
    const controller = await atDevices(stubEngine());
    const seen = record(controller);
    controller.selectDevice("builtin");
    expect(seen).toEqual([]);
  });
});

describe("capture", () => {
  it("walks quiet then speak with live levels and lands on the verdict", async () => {
    const controller = await atDevices(stubEngine());
    const seen = record(controller);
    await controller.startCheck();
    expect(seen[0]).toMatchObject({
      flow: { screen: "guiding", phase: "quiet" },
      level: { rms: 0, clipping: false },
    });
    expect(seen.map((state) => state.flow.phase)).toContain("speak");
    expect(seen.some((state) => state.level.rms === quiet.rms)).toBe(true);
    const final = controller.getState();
    expect(final.flow).toEqual({ screen: "verdict", phase: "speak" });
    expect(final.level).toEqual({ rms: cleanSpeak.rms, clipping: false });
    expect(final.verdict?.status).toBe("PASS");
    expect(final.verdict?.measurements.speak).toBe(cleanSpeak);
  });

  it("keeps the live clipping badge consistent with the verdict", async () => {
    const singleClip: Measurement = { rms: 0.2, peak: 0.99, clipCount: 1 };
    const clean = await atDevices(
      stubEngine({ capture: scriptedCapture({ ...singleClip }, [singleClip, singleClip]) }),
    );
    const cleanSeen = record(clean);
    await clean.startCheck();
    expect(cleanSeen.some((state) => state.level.clipping)).toBe(false);
    expect(clean.getState().verdict?.results.find((r) => r.id === "clipping")?.status).toBe("pass");

    const clipped = await atDevices(
      stubEngine({
        capture: scriptedCapture({ ...singleClip, clipCount: 3 }, [
          singleClip,
          singleClip,
          singleClip,
        ]),
      }),
    );
    const clippedSeen = record(clipped);
    await clipped.startCheck();
    const liveFlags = clippedSeen
      .filter((state) => state.flow.screen === "guiding" && state.flow.phase === "speak")
      .map((state) => state.level.clipping);
    expect(liveFlags.at(-1)).toBe(true);
    expect(liveFlags[0]).toBe(false);
    expect(clipped.getState().verdict?.results.find((r) => r.id === "clipping")?.status).toBe(
      "check",
    );
  });

  it("returns to the device picker through transition when capture fails", async () => {
    const engine = stubEngine({
      capture: async (callbacks) => {
        callbacks?.onPhase?.("quiet");
        callbacks?.onPhase?.("speak");
        throw new Error("Track ended.");
      },
    });
    const controller = await atDevices(engine);
    await controller.startCheck();
    expect(controller.getState()).toMatchObject({
      flow: { screen: "devices", phase: "quiet" },
      error: "Track ended.",
      verdict: undefined,
    });
    expect(engine.reset).toHaveBeenCalledTimes(1);
  });

  it("returns to the device picker when reopening the input fails", async () => {
    const engine = stubEngine();
    const controller = await atDevices(engine);
    engine.requestPermission.mockRejectedValueOnce("gone");
    await controller.startCheck();
    expect(controller.getState()).toMatchObject({
      flow: { screen: "devices", phase: "quiet" },
      error: "The microphone check could not finish.",
    });
    expect(engine.capture).not.toHaveBeenCalled();
  });

  it("clears the previous error and verdict when a new check starts", async () => {
    const engine = stubEngine();
    const controller = await atDevices(engine);
    await controller.startCheck();
    await controller.reset();
    const gate = deferred<CaptureMeasurements>();
    engine.capture.mockReturnValueOnce(gate.promise);
    const running = controller.startCheck();
    expect(controller.getState()).toMatchObject({
      flow: { screen: "guiding" },
      verdict: undefined,
      error: "",
    });
    gate.resolve({ quiet, speak: cleanSpeak, processing: processingOff });
    await running;
    expect(controller.getState().flow.screen).toBe("verdict");
  });

  it("checks again from the verdict back on the device picker", async () => {
    const engine = stubEngine();
    const controller = await atDevices(engine);
    controller.selectDevice("usb");
    await controller.startCheck();
    await controller.reset();
    expect(controller.getState()).toMatchObject({
      flow: { screen: "devices" },
      selectedDevice: "usb",
      verdict: undefined,
    });
  });
});

describe("playback", () => {
  async function atVerdict(engine = stubEngine()) {
    const controller = await atDevices(engine);
    await controller.startCheck();
    return controller;
  }

  it("records into an in-memory URL and flags recording while in flight", async () => {
    const gate = deferred<Blob>();
    const controller = await atVerdict(stubEngine({ recordPlayback: () => gate.promise }));
    const running = controller.recordPlayback();
    expect(controller.getState().recording).toBe(true);
    gate.resolve(new Blob());
    await running;
    expect(controller.getState()).toMatchObject({ recording: false, playbackUrl: "blob:test-1" });
  });

  it("revokes the URL on discard", async () => {
    const controller = await atVerdict();
    await controller.recordPlayback();
    controller.discardPlayback();
    expect(revokeUrl).toHaveBeenCalledWith("blob:test-1");
    expect(controller.getState().playbackUrl).toBeUndefined();
  });

  it("revokes the previous URL when recording again", async () => {
    const controller = await atVerdict();
    await controller.recordPlayback();
    await controller.recordPlayback();
    expect(revokeUrl).toHaveBeenCalledWith("blob:test-1");
    expect(controller.getState().playbackUrl).toBe("blob:test-2");
  });

  it("revokes the URL on reset", async () => {
    const controller = await atVerdict();
    await controller.recordPlayback();
    await controller.reset();
    expect(revokeUrl).toHaveBeenCalledWith("blob:test-1");
    expect(controller.getState().playbackUrl).toBeUndefined();
  });

  it("ignores startCheck outside the device picker", async () => {
    const engine = stubEngine();
    const controller = await atVerdict(engine);
    await controller.recordPlayback();
    engine.requestPermission.mockClear();
    engine.capture.mockClear();
    await controller.startCheck();
    expect(engine.requestPermission).not.toHaveBeenCalled();
    expect(engine.capture).not.toHaveBeenCalled();
    expect(controller.getState()).toMatchObject({
      flow: { screen: "verdict" },
      playbackUrl: "blob:test-1",
    });
    expect(controller.getState().verdict?.status).toBe("PASS");
  });

  it.each([
    [
      "an Error",
      new Error("Playback capture is not available in this browser."),
      "Playback capture is not available in this browser.",
    ],
    ["a non-Error", "boom", "Playback capture could not start."],
  ])("shows %s rejection as an error", async (_name, failure, error) => {
    const controller = await atVerdict(
      stubEngine({ recordPlayback: () => Promise.reject(failure) }),
    );
    await controller.recordPlayback();
    expect(controller.getState()).toMatchObject({ recording: false, error });
    expect(createUrl).not.toHaveBeenCalled();
  });
});

describe("teardown", () => {
  it("revokes playback and releases the engine", async () => {
    const engine = stubEngine();
    const controller = await atDevices(engine);
    await controller.startCheck();
    await controller.recordPlayback();
    engine.reset.mockClear();
    await controller.teardown();
    expect(revokeUrl).toHaveBeenCalledWith("blob:test-1");
    expect(controller.getState().playbackUrl).toBeUndefined();
    expect(engine.reset).toHaveBeenCalledTimes(1);
  });

  it("never mints a URL for a recording that finishes after teardown", async () => {
    const gate = deferred<Blob>();
    const engine = stubEngine({ recordPlayback: () => gate.promise });
    const controller = await atDevices(engine);
    await controller.startCheck();
    const running = controller.recordPlayback();
    await controller.teardown();
    gate.resolve(new Blob());
    await running;
    expect(createUrl).not.toHaveBeenCalled();
    expect(controller.getState().recording).toBe(false);
    expect(controller.getState().playbackUrl).toBeUndefined();
  });

  it("returns to devices without resetting twice when teardown interrupts an active check", async () => {
    const started = deferred<void>();
    const gate = deferred<CaptureMeasurements>();
    const engine = stubEngine({
      capture: () => {
        started.resolve();
        return gate.promise;
      },
      reset: () => {
        gate.reject(new Error("The microphone check was interrupted."));
        return Promise.resolve();
      },
    });
    const controller = await atDevices(engine);
    const running = controller.startCheck();
    await started.promise;
    await controller.teardown();
    await running;
    expect(engine.reset).toHaveBeenCalledTimes(1);
    expect(controller.getState()).toMatchObject({
      flow: { screen: "devices", phase: "quiet" },
      error: "",
    });
  });

  it("returns to idle so permission can be retried when teardown interrupts a prompt", async () => {
    const gate = deferred<void>();
    const engine = stubEngine({
      requestPermission: () => gate.promise,
    });
    const controller = createCheckController(engine);
    const first = controller.requestPermission();
    await controller.teardown();
    gate.resolve();
    await first;
    expect(controller.getState()).toMatchObject({
      flow: { screen: "idle", phase: "quiet" },
      error: "",
    });
    engine.requestPermission.mockResolvedValueOnce();
    await controller.requestPermission();
    expect(controller.getState().flow.screen).toBe("devices");
  });

  it("does not apply a stale failure transition after teardown during cleanup", async () => {
    const cleanupEntered = deferred<void>();
    const cleanup = deferred<void>();
    const retryPrompt = deferred<void>();
    const engine = stubEngine({
      requestPermission: vi
        .fn<AudioEngine["requestPermission"]>()
        .mockRejectedValueOnce(namedError("NotAllowedError", "denied"))
        .mockImplementationOnce(() => retryPrompt.promise),
      reset: vi
        .fn<AudioEngine["reset"]>()
        .mockImplementationOnce(() => {
          cleanupEntered.resolve();
          return cleanup.promise;
        })
        .mockResolvedValue(undefined),
    });
    const controller = createCheckController(engine);
    const failed = controller.requestPermission();
    await cleanupEntered.promise;
    await controller.teardown();
    const retried = controller.requestPermission();
    cleanup.resolve();
    await failed;
    expect(controller.getState().flow.screen).toBe("permission");
    retryPrompt.resolve();
    await retried;
    expect(controller.getState().flow.screen).toBe("devices");
  });

  it("ignores reset while a check is active instead of stranding the flow", async () => {
    const started = deferred<void>();
    const gate = deferred<CaptureMeasurements>();
    const engine = stubEngine({
      capture: () => {
        started.resolve();
        return gate.promise;
      },
    });
    const controller = await atDevices(engine);
    const running = controller.startCheck();
    await started.promise;
    await controller.reset();
    expect(engine.reset).not.toHaveBeenCalled();
    expect(controller.getState().flow.screen).toBe("guiding");
    gate.resolve({ quiet, speak: cleanSpeak, processing: processingOff });
    await running;
    expect(controller.getState().flow.screen).toBe("verdict");
  });

  it("stays usable after a teardown, as a StrictMode remount requires", async () => {
    const controller = createCheckController(stubEngine());
    await controller.teardown();
    await controller.requestPermission();
    expect(controller.getState().flow.screen).toBe("devices");
  });

  it("stops notifying a listener after it unsubscribes", async () => {
    const controller = createCheckController(stubEngine());
    const listener = vi.fn();
    controller.subscribe(listener)();
    await controller.requestPermission();
    expect(listener).not.toHaveBeenCalled();
  });
});
