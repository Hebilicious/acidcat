import { createBluescreen, supportsHtmlInCanvas } from "./bluescreen.ts";

export interface CoreConsole {
  readonly replayReveal: () => void;
}

export const drawCoreConsole = (screen: HTMLElement, signal: AbortSignal): CoreConsole => {
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const bluescreen = supportsHtmlInCanvas() ? createBluescreen(screen, { intensity: 0.45, revealMs: 900, replayMs: 380, still }, signal) : undefined;
  return { replayReveal: () => void bluescreen?.then((created) => created?.replay()) };
};
