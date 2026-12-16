/* Optional counters for the headless runtime benchmark. They are off during
   normal play, so the game pays only one boolean branch on the hot paths. */
export const perf = {
  enabled: false,
  timing: false,
  aiMs: 0,
  flowBuilds: 0,
  flowVisited: 0,
  obstacleQueries: 0,
  blockedCalls: 0,
  blockedShapes: 0,
  /** obstacle-grid queries made by the public resolveCircle() wrapper */
  resolveQueries: 0,
  /** resolution invocations, including resolveCircleIn() with a supplied list */
  resolveCalls: 0,
  losCalls: 0,
  losSteps: 0,
  biteRays: 0,
  feedRays: 0,
  steerCalls: 0,
  neighborChecks: 0,
  gridBuilds: 0,
  snapshots: 0,
  coverCalls: 0,
  senseCalls: 0
};

export function resetPerf(timing = false): void {
  perf.enabled = true;
  perf.timing = timing;
  for (const key of Object.keys(perf)) {
    if (key === 'enabled' || key === 'timing') continue;
    (perf as Record<string, number | boolean>)[key] = 0;
  }
}

export function stopPerf(): void {
  perf.enabled = false;
  perf.timing = false;
}
