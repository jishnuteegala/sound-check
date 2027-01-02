import type { LevelView } from "./core/model";

const METER_GAIN = 500;
const PERCENT_SCALE = 100;

export function Level({ level, showClipping }: { level: LevelView; showClipping: boolean }) {
  const meterValue = Math.min(level.rms * METER_GAIN, PERCENT_SCALE);
  return (
    <div className="level">
      <div
        className="meter"
        role="meter"
        aria-label="Input level"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(meterValue)}
      >
        <span style={{ "--level": `${meterValue}%` } as React.CSSProperties} />
      </div>
      <div className="level-row">
        <span>Input level</span>
        {showClipping && (
          <span className={level.clipping ? "clip active" : "clip"}>
            Clipping {level.clipping ? "detected" : "not detected"}
          </span>
        )}
      </div>
    </div>
  );
}

const COPYRIGHT_YEAR = new Date().getFullYear();

export function Footer() {
  return (
    <footer>
      <span>© {COPYRIGHT_YEAR} Jishnu Teegala</span>
      <a href="https://jishnuteegala.com/privacy">Privacy</a>
      <a href="https://github.com/jishnuteegala/sound-check">Source</a>
    </footer>
  );
}

export function Pending() {
  return (
    <>
      <p className="step">Step 1 of 3</p>
      <h2>Allow microphone access</h2>
      <p>Choose "Allow" in your browser prompt. We will show available inputs next.</p>
    </>
  );
}

export function Playback({
  url,
  recording,
  error,
  onRecord,
  onDiscard,
}: {
  url?: string;
  recording: boolean;
  error: string;
  onRecord: () => void;
  onDiscard: () => void;
}) {
  if (url)
    return (
      <div className="playback">
        <audio controls src={url}>
          Your browser cannot play this audio.
        </audio>
        <button className="button secondary" type="button" onClick={onDiscard}>
          Discard recording
        </button>
      </div>
    );
  return (
    <div className="playback">
      <p>
        Optional: record up to 10 seconds to hear what the microphone captured. The recording stays
        in memory only.
      </p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <button className="button secondary" type="button" onClick={onRecord} disabled={recording}>
        {recording ? "Recording..." : "Record up to 10 seconds"}
      </button>
    </div>
  );
}
