import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { createAudioEngine } from "./audio/engine";
import { createFakeEngine } from "./audio/fake-engine";

const fakeScenario = import.meta.env.DEV
  ? new URLSearchParams(window.location.search).get("fake")
  : null;
const engine = fakeScenario !== null ? createFakeEngine(fakeScenario) : createAudioEngine();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App engine={engine} />
  </StrictMode>,
);
