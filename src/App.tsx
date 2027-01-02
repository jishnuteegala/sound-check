import { useSyncExternalStore } from "react";
import type { AudioDevice, AudioEngine } from "./audio/engine";
import { useCheckController } from "./check-controller";
import { Footer, Level, Pending, Playback } from "./components";
import { phaseLevel } from "./core/measure";
import type { LevelView, Verdict } from "./core/model";
import { DesignSystem } from "./design-system";
import "./styles.css";

function subscribeHash(onChange: () => void): () => void {
  const handleHashChange = () => {
    window.scrollTo(0, 0);
    onChange();
  };
  window.addEventListener("hashchange", handleHashChange);
  return () => window.removeEventListener("hashchange", handleHashChange);
}

function readHash(): string {
  return window.location.hash;
}

export function App({ engine }: { engine: AudioEngine }) {
  const [check, controller] = useCheckController(engine);
  const { flow, error, recording } = check;
  const hash = useSyncExternalStore(subscribeHash, readHash);
  if (hash === "#/design-system") return <DesignSystem />;

  return (
    <div className="site-shell">
      <a
        className="skip-link"
        href="#main-content"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById("main-content")?.focus();
        }}
      >
        Skip to check
      </a>
      <header className="masthead">
        <a className="wordmark" href="#/">
          Sound Check
        </a>
        {flow.screen !== "guiding" && !recording && (
          <a className="quiet-link" href="#/design-system">
            Design system
          </a>
        )}
      </header>
      <main id="main-content" tabIndex={-1} className="check-layout">
        <section className="intro" aria-labelledby="page-title">
          <h1 id="page-title">Know your microphone before the call starts.</h1>
          <p className="lede">
            One practical check for input, speaking level, clipping, and room noise.
          </p>
          <div className="intro-notes">
            <aside className="disclaimer">
              <strong>Before your meeting:</strong> a PASS here does not guarantee the call. Zoom,
              Meet, and Teams may apply their own processing.
            </aside>
            <p className="retention">
              <strong>Zero retention.</strong> Audio stays in this browser and is never uploaded or
              saved.
            </p>
          </div>
        </section>
        <section className="check-panel" aria-live="polite">
          {flow.screen === "idle" && <Idle onStart={() => void controller.requestPermission()} />}
          {flow.screen === "permission" && <Pending />}
          {flow.screen === "blocked" && (
            <Blocked error={error} onReturn={() => void controller.reset()} />
          )}
          {flow.screen === "devices" && (
            <DevicePick
              devices={check.devices}
              selected={check.selectedDevice}
              onSelect={controller.selectDevice}
              onStart={() => void controller.startCheck()}
              error={error}
            />
          )}
          {flow.screen === "guiding" && <Guidance phase={flow.phase} level={check.level} />}
          {flow.screen === "verdict" && check.verdict && (
            <VerdictCard
              verdict={check.verdict}
              playbackUrl={check.playbackUrl}
              recording={recording}
              error={error}
              onRecord={() => void controller.recordPlayback()}
              onDiscard={controller.discardPlayback}
              onReset={() => void controller.reset()}
            />
          )}
        </section>
      </main>
      <Footer />
    </div>
  );
}

function Idle({ onStart }: { onStart: () => void }) {
  return (
    <>
      <h2>Ready when you are.</h2>
      <p>We will ask for microphone access only after you start.</p>
      <div className="panel-actions">
        <button className="button primary block" type="button" onClick={onStart}>
          Check my microphone
        </button>
      </div>
    </>
  );
}

function Blocked({ error, onReturn }: { error: string; onReturn: () => void }) {
  return (
    <>
      <h2>We could not access your microphone.</h2>
      <p>
        {error || "Microphone access was blocked."} Check that a microphone is connected and that
        this site has permission to use it, then try again.
      </p>
      <div className="panel-actions">
        <button className="button primary block" type="button" onClick={onReturn}>
          Back to start
        </button>
      </div>
    </>
  );
}

function DevicePick({
  devices,
  selected,
  onSelect,
  onStart,
  error,
}: {
  devices: AudioDevice[];
  selected: string;
  onSelect: (id: string) => void;
  onStart: () => void;
  error: string;
}) {
  const mobile = /Android|iPhone|iPad/i.test(navigator.userAgent);
  return (
    <>
      <p className="step">Step 2 of 3</p>
      <h2>Choose your input</h2>
      {mobile ? (
        <p className="notice">
          Your browser uses the OS default microphone. Switching inputs is not available here.
        </p>
      ) : (
        <label className="field">
          Microphone
          <select value={selected} onChange={(event) => onSelect(event.target.value)}>
            <option value="">Browser default</option>
            {devices.map((device) => (
              <option key={device.deviceId} value={device.deviceId}>
                {device.label || "Unnamed microphone"}
              </option>
            ))}
          </select>
        </label>
      )}
      <p>Each check runs a fresh quiet period followed by a speaking period.</p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="panel-actions">
        <button className="button primary block" type="button" onClick={onStart}>
          Start microphone check
        </button>
      </div>
    </>
  );
}

function Guidance({ phase, level }: { phase: "quiet" | "speak"; level: LevelView }) {
  const speaking = phase === "speak";
  return (
    <>
      <p className="step">Step 3 of 3 · {speaking ? "Speaking" : "Quiet"} phase</p>
      <h2>{speaking ? "Speak normally" : "Stay quiet"}</h2>
      <p>
        {speaking
          ? "Talk at the level you expect to use in the call."
          : "We are measuring the room before you speak."}
      </p>
      <div className="evidence">
        <span className="evidence-label">Live input level</span>
        <Level level={level} showClipping={speaking} />
      </div>
    </>
  );
}

function VerdictCard({
  verdict,
  playbackUrl,
  recording,
  error,
  onRecord,
  onDiscard,
  onReset,
}: {
  verdict: Verdict;
  playbackUrl?: string;
  recording: boolean;
  error: string;
  onRecord: () => void;
  onDiscard: () => void;
  onReset: () => void;
}) {
  const highlights = verdict.results.filter((result) => result.status !== "pass");
  const browserProcessingActive = verdict.results.some(
    (result) => result.id === "browser-processing" && result.status === "info",
  );
  return (
    <>
      <div className="verdict-head">
        <span className={`status ${verdict.status.toLowerCase()}`}>{verdict.status}</span>
        <h2>
          {verdict.status === "PASS"
            ? "Your microphone passed this check."
            : "Review your microphone setup."}
        </h2>
      </div>
      <div className="findings">
        {highlights.length ? (
          highlights.map((result) => (
            <div key={result.id} className={`finding ${result.status}`}>
              <strong>{result.label}</strong>
              <p>{result.reason}</p>
              {result.status === "check" && <p className="action">Next: {result.nextAction}</p>}
            </div>
          ))
        ) : (
          <div className="finding info">
            <strong>All checks passed</strong>
            <p>Your input, speaking level, clipping, and quiet-period noise passed this check.</p>
          </div>
        )}
      </div>
      <div className="evidence">
        <span className="evidence-label">Supporting evidence</span>
        <Level level={phaseLevel(verdict.measurements.speak)} showClipping />
      </div>
      {browserProcessingActive && (
        <p className="notice">
          Meeting apps may process audio differently. This check reports whether your browser could
          turn off its own input processing.
        </p>
      )}
      <Playback
        url={playbackUrl}
        recording={recording}
        error={error}
        onRecord={onRecord}
        onDiscard={onDiscard}
      />
      <div className="panel-actions">
        <button
          className="button primary block"
          type="button"
          onClick={onReset}
          disabled={recording}
        >
          Check again
        </button>
      </div>
    </>
  );
}
