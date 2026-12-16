/* The living states the simulation can actually enter. `turn` is the short
   rise from a victim; `death` is the body/remains state, not a living AI code. */
export const ENEMY_AI = {
  wander: 0,
  chase: 1,
  windup: 2,
  strike: 3,
  recover: 4,
  cover: 5,
  flank: 6,
  feed: 7,
  turn: 8,
  detect: 9
} as const;

export type EnemyAIState = keyof typeof ENEMY_AI;

export const ENEMY_AI_STATES = Object.keys(ENEMY_AI) as EnemyAIState[];

/** The full runtime lifecycle the audit must account for. Death is not a
    living AI code, but it is a real state with a corpse/remain effect. */
export type EnemyRuntimeState = EnemyAIState | 'death';
export const ENEMY_RUNTIME_STATES: EnemyRuntimeState[] = [
  ...ENEMY_AI_STATES,
  'death'
];

/** The named state for a numeric ai code. Unknown values are a bug, not chase. */
export function enemyAIState(ai: number): EnemyAIState | null {
  switch (ai) {
    case ENEMY_AI.wander: return 'wander';
    case ENEMY_AI.chase: return 'chase';
    case ENEMY_AI.windup: return 'windup';
    case ENEMY_AI.strike: return 'strike';
    case ENEMY_AI.recover: return 'recover';
    case ENEMY_AI.cover: return 'cover';
    case ENEMY_AI.flank: return 'flank';
    case ENEMY_AI.feed: return 'feed';
    case ENEMY_AI.turn: return 'turn';
    case ENEMY_AI.detect: return 'detect';
    default: return null;
  }
}
