import { useEffect, useState, useSyncExternalStore } from "react";
import type { AudioDevice, AudioEngine } from "./audio/engine";
import { liveLevel } from "./core/measure";
import type { LevelView, Verdict } from "./core/model";
import { deriveVerdict } from "./core/verdict";
import { initialFlow, permissionEvent, transition, type FlowEvent, type FlowState } from "./flow";

export interface CheckState {
  flow: FlowState;
  devices: AudioDevice[];
  selectedDevice: string;
  level: LevelView;
  verdict?: Verdict;
  error: string;
  playbackUrl?: string;
  recording: boolean;
}

const silentLevel: LevelView = { rms: 0, clipping: false };

export const initialCheckState: CheckState = {
  flow: initialFlow,
  devices: [],
  selectedDevice: "",
  level: silentLevel,
  error: "",
  recording: false,
};

export type CheckController = ReturnType<typeof createCheckController>;

function messageOf(caught: unknown, fallback: string): string {
  return caught instanceof Error ? caught.message : fallback;
}

export function createCheckController(engine: AudioEngine) {
  let state = initialCheckState;
  // Bumped by teardown so stale async work never mutates state or resets the engine twice.
  let session = 0;
  const listeners = new Set<() => void>();

  function update(patch: Partial<CheckState>): void {
    const keys = Object.keys(patch) as (keyof CheckState)[];
    if (keys.every((key) => Object.is(state[key], patch[key]))) return;
    state = { ...state, ...patch };
    listeners.forEach((listener) => listener());
  }

  function move(event: FlowEvent, patch: Partial<CheckState> = {}): boolean {
    const flow = transition(state.flow, event);
    if (flow === state.flow) return false;
    update({ ...patch, flow });
    return true;
  }

  function setPlayback(playbackUrl: string | undefined): void {
    if (state.playbackUrl) URL.revokeObjectURL(state.playbackUrl);
    update({ playbackUrl });
  }

  return {
    getState: (): CheckState => state,

    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    selectDevice(selectedDevice: string): void {
      update({ selectedDevice });
    },

    async requestPermission(): Promise<void> {
      const started = session;
      if (!move("request", { error: "" })) return;
      if (started !== session) return;
      try {
        await engine.requestPermission();
        if (started !== session) return;
        const devices = await engine.listInputs();
        if (started !== session) return;
        move("granted", { devices, selectedDevice: devices[0]?.deviceId ?? "" });
      } catch (caught) {
        if (started !== session) return;
        await engine.reset();
        if (started !== session) return;
        const event = permissionEvent(caught);
        const error =
          event === "dismissed" ? "" : messageOf(caught, "Microphone permission was not granted.");
        move(event, { error });
      }
    },

    async startCheck(): Promise<void> {
      const started = session;
      if (!move("start", { error: "", verdict: undefined, level: silentLevel })) return;
      if (started !== session) return;
      setPlayback(undefined);
      if (started !== session) return;
      try {
        await engine.requestPermission(state.selectedDevice || undefined);
        if (started !== session) return;
        const measurements = await engine.capture({
          onLive: (live) => {
            if (started === session) update({ level: liveLevel(live) });
          },
          onPhase: (phase) => {
            if (started === session) move(phase);
          },
        });
        if (started !== session) return;
        move("complete", { verdict: deriveVerdict(measurements) });
      } catch (caught) {
        if (started !== session) return;
        await engine.reset();
        if (started !== session) return;
        move("failed", { error: messageOf(caught, "The microphone check could not finish.") });
      }
    },

    async recordPlayback(): Promise<void> {
      const started = session;
      update({ recording: true, error: "" });
      if (started !== session) return;
      try {
        const blob = await engine.recordPlayback();
        if (started === session) setPlayback(URL.createObjectURL(blob));
      } catch (caught) {
        if (started === session)
          update({ error: messageOf(caught, "Playback capture could not start.") });
      } finally {
        if (started === session) update({ recording: false });
      }
    },

    discardPlayback(): void {
      setPlayback(undefined);
    },

    async reset(): Promise<void> {
      if (!move("reset", { verdict: undefined, error: "", recording: false })) return;
      session += 1;
      setPlayback(undefined);
      await engine.reset();
    },

    // Not terminal: StrictMode tears down and remounts the same controller in development.
    teardown(): Promise<void> {
      session += 1;
      setPlayback(undefined);
      update({ recording: false });
      if (state.flow.screen === "permission") move("dismissed", { error: "" });
      else if (state.flow.screen === "guiding") move("failed", { error: "" });
      return engine.reset();
    },
  };
}

export function useCheckController(engine: AudioEngine): [CheckState, CheckController] {
  const [controller] = useState(() => createCheckController(engine));
  useEffect(
    () => () => {
      void controller.teardown();
    },
    [controller],
  );
  return [useSyncExternalStore(controller.subscribe, controller.getState), controller];
}
