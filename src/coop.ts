import { partnerStepCue, type StepActor } from './audio';
import type { StepSurface } from './sim/types';

/** The real online session fields both entry paths write. */
export interface CoopState {
  players: number;
  local: number;
  online: 'host' | 'guest' | null;
}

/**
 * Enter an online run for one side of the link. This writes the shipping
 * session state directly; Game.startGuest and Game.startOnlineHost pass their
 * real state object here. The player count comes from the host's state, not a
 * local UI flag, so a guest always keeps slot 0 as its partner.
 */
export function enterCoopRun(
  state: CoopState, players: readonly StepActor[], role: 'host' | 'guest'
): void {
  const local: 0 | 1 = role === 'guest' ? 1 : 0;
  state.players = players.length >= 2 ? 2 : 1;
  state.local = local;
  state.online = role;
}

/** The audio method the runtime step path calls. */
export interface StepSink {
  step(pan: number, indoors: boolean, sprint: boolean, surface?: StepSurface): void;
}

/**
 * The shipping per-frame partner step path. Game.ambient calls this with the
 * real AudioBus; it selects the other slot, reads that survivor's room and
 * plays the cue there, not just returned to the caller.
 */
export function ambientPartnerStep(
  sink: StepSink, players: readonly StepActor[], local: 0 | 1,
  mateIndoors: (mate: StepActor) => boolean, dt: number, timer: number,
  mateSurface?: (mate: StepActor) => StepSurface
): number {
  const viewer: 0 | 1 = local === 1 ? 1 : 0;
  const mate = players[viewer === 1 ? 0 : 1];
  const t = timer - dt;
  const cue = partnerStepCue(players, viewer, mate ? mateIndoors(mate) : false);
  if (!cue || t > 0) return t;
  sink.step(cue.pan, cue.indoors, cue.sprint, mate ? mateSurface?.(mate) : undefined);
  return cue.sprint ? 0.255 : 0.43;
}
