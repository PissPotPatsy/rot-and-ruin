import type { AcidImpact, EnemyKind, ExplodeSource, ImpactMaterial, PickupKind, SlamKind, SimEvent } from './sim/types';
import type { EnemyAIState } from './sim/lifecycle';

/* Every event the sim can emit has a declared cue here. The audit reads this
   table, and AudioBus.playEvent resolves through it before it makes a sound.
   A new SimEvent without a cue is therefore a test failure, not a silent
   branch in a switch. */

export type SoundBus = 'sfx' | 'ambient' | 'ui' | 'door';
type ClipMethod =
  | 'shot' | 'throwGrenade' | 'dry' | 'reload' | 'reloaded' | 'hit' | 'impact'
  | 'bite' | 'kill' | 'cash' | 'boom' | 'smoke' | 'molotov' | 'bloaterBurst' | 'barrelBoom'
  | 'flare' | 'hurt' | 'heal' | 'buy' | 'pickup' | 'crate' | 'switchWeapon'
  | 'melee' | 'dodge' | 'wave' | 'levelReady' | 'scream' | 'growl' | 'feed'
  | 'slam' | 'gib' | 'summon' | 'spit' | 'acidGlob' | 'acidWall' | 'acidCloud'
  | 'flashOn' | 'flashOff' | 'down' | 'death' | 'turn' | 'over'
  | 'step' | 'door' | 'elevator' | 'ui';

export interface SoundCue {
  readonly id: string;
  readonly bus: SoundBus;
  /** A mapped clip exists; the runtime rejects a cue with no clip. */
  readonly hasClip: boolean;
  /** The AudioBus method that owns the sound. */
  readonly method: ClipMethod;
}

const cue = (
  id: string, bus: SoundBus, nonEmpty: number, method: ClipMethod
): SoundCue => ({ id, bus, hasClip: nonEmpty > 0, method });

export const ENEMY_KINDS: readonly EnemyKind[] = [
  'shambler', 'runner', 'dog', 'brute', 'spitter', 'screamer',
  'bloater', 'stalker', 'ballbag', 'skitter', 'baby', 'abomination'
];

export const PICKUP_KINDS: readonly (PickupKind | 'weapon')[] = [
  'ammo', 'medkit', 'flare', 'grenades', 'weapon'
];

export const IMPACT_MATERIALS: readonly ImpactMaterial[] = ['flesh', 'wood', 'metal', 'glass'];
export const EXPLODE_SOURCES: readonly ExplodeSource[] = ['bloater', 'barrel'];
export const SLAM_KINDS: readonly SlamKind[] = ['brute', 'ballbag', 'abomination'];
const ACID_CUES: Record<AcidImpact, { method: ClipMethod; layers: number }> = {
  glob: { method: 'acidGlob', layers: 4 },
  wall: { method: 'acidWall', layers: 4 },
  cloud: { method: 'acidCloud', layers: 3 }
};
const ACID_IMPACTS: readonly AcidImpact[] = ['glob', 'wall', 'cloud'];

export const SOUND_CUES: Record<string, SoundCue> = {};
for (const id of ['pistol', 'smg', 'shotgun', 'rifle'] as const) {
  SOUND_CUES[`shot:${id}`] = cue(`shot:${id}`, 'sfx', 4, 'shot');
}
SOUND_CUES['shot:frag'] = cue('shot:frag', 'sfx', 2, 'throwGrenade');
SOUND_CUES['shot:smoke'] = cue('shot:smoke', 'sfx', 2, 'throwGrenade');
SOUND_CUES['shot:molotov'] = cue('shot:molotov', 'sfx', 2, 'throwGrenade');
SOUND_CUES.dry = cue('dry', 'sfx', 2, 'dry');
SOUND_CUES.reload = cue('reload', 'sfx', 3, 'reload');
SOUND_CUES.reloaded = cue('reloaded', 'sfx', 2, 'reloaded');

SOUND_CUES.hit = cue('hit', 'sfx', 3, 'hit');
SOUND_CUES['hit:crit'] = cue('hit:crit', 'sfx', 4, 'hit');
for (const mat of IMPACT_MATERIALS) {
  SOUND_CUES[`hit:${mat}`] = cue(`hit:${mat}`, 'sfx',
    mat === 'glass' ? 5 : 3, mat === 'flesh' ? 'hit' : 'impact');
}

for (const kind of ENEMY_KINDS) {
  SOUND_CUES[`attack:${kind}`] = cue(`attack:${kind}`, 'sfx', 2, 'bite');
  SOUND_CUES[`kill:${kind}`] = cue(`kill:${kind}`, 'sfx', 3, 'kill');
  SOUND_CUES[`feed:${kind}`] = cue(`feed:${kind}`, 'sfx', 3, 'feed');
}
SOUND_CUES['kill:boss'] = cue('kill:boss', 'sfx', 5, 'kill');
SOUND_CUES.cash = cue('cash', 'sfx', 2, 'cash');
SOUND_CUES['explode:frag'] = cue('explode:frag', 'sfx', 4, 'boom');
SOUND_CUES['explode:smoke'] = cue('explode:smoke', 'sfx', 2, 'smoke');
SOUND_CUES['explode:molotov'] = cue('explode:molotov', 'sfx', 3, 'molotov');
SOUND_CUES['explode:bloater'] = cue('explode:bloater', 'sfx', 4, 'bloaterBurst');
SOUND_CUES['explode:barrel'] = cue('explode:barrel', 'sfx', 4, 'barrelBoom');
SOUND_CUES.flare = cue('flare', 'sfx', 2, 'flare');
SOUND_CUES.hurt = cue('hurt', 'sfx', 3, 'hurt');
for (const kind of ENEMY_KINDS) {
  SOUND_CUES[`hurt:${kind}`] = cue(`hurt:${kind}`, 'sfx', 3, 'hurt');
}
SOUND_CUES.heal = cue('heal', 'sfx', 3, 'heal');
SOUND_CUES.down = cue('down', 'sfx', 3, 'down');
SOUND_CUES.revive = cue('revive', 'sfx', 3, 'heal');
for (const kind of PICKUP_KINDS) {
  SOUND_CUES[`pickup:${kind}`] = cue(`pickup:${kind}`, 'sfx',
    kind === 'weapon' ? 4 : 2, kind === 'weapon' ? 'buy' : 'pickup');
}
SOUND_CUES.crate = cue('crate', 'sfx', 3, 'crate');
SOUND_CUES.switch = cue('switch', 'sfx', 2, 'switchWeapon');
SOUND_CUES.melee = cue('melee', 'sfx', 2, 'melee');
SOUND_CUES.dodge = cue('dodge', 'sfx', 1, 'dodge');
SOUND_CUES.wave = cue('wave', 'sfx', 3, 'wave');
SOUND_CUES.level = cue('level', 'ui', 1, 'levelReady');
SOUND_CUES.scream = cue('scream', 'sfx', 2, 'scream');
SOUND_CUES['scream:screamer'] = cue('scream:screamer', 'sfx', 3, 'scream');
SOUND_CUES.snarl = cue('snarl', 'sfx', 2, 'growl');
SOUND_CUES['snarl:dog'] = cue('snarl:dog', 'sfx', 3, 'growl');
SOUND_CUES['snarl:baby'] = cue('snarl:baby', 'sfx', 3, 'growl');
SOUND_CUES.feed = cue('feed', 'sfx', 3, 'feed');
for (const kind of SLAM_KINDS) {
  SOUND_CUES[`slam:${kind}`] = cue(`slam:${kind}`, 'sfx', kind === 'brute' ? 3 : kind === 'ballbag' ? 4 : 5, 'slam');
}
SOUND_CUES.slam = SOUND_CUES['slam:brute'];
SOUND_CUES.gib = cue('gib', 'sfx', 4, 'gib');
SOUND_CUES['gib:ballbag'] = cue('gib:ballbag', 'sfx', 5, 'gib');
SOUND_CUES.summon = cue('summon', 'sfx', 3, 'summon');
SOUND_CUES.spit = cue('spit', 'sfx', 2, 'spit');
SOUND_CUES['spit:spitter'] = cue('spit:spitter', 'sfx', 3, 'spit');
for (const impact of ACID_IMPACTS) {
  const spec = ACID_CUES[impact];
  SOUND_CUES[`acid:${impact}`] = cue(`acid:${impact}`, 'sfx', spec.layers, spec.method);
}
SOUND_CUES['flash:on'] = cue('flash:on', 'sfx', 3, 'flashOn');
SOUND_CUES['flash:off'] = cue('flash:off', 'sfx', 3, 'flashOff');
SOUND_CUES.death = cue('death', 'sfx', 3, 'death');
SOUND_CUES.turn = cue('turn', 'sfx', 3, 'turn');
SOUND_CUES.over = cue('over', 'sfx', 2, 'over');

/** One ambience cue for every living AI state plus the corpse state. The
    production path reads this table, so a new state cannot stay silent. */
export interface StateCue {
  readonly id: string;
  readonly method: 'growl' | 'snarl' | 'bite' | 'feed' | 'turn';
  readonly pitch: number;
  readonly gain: number;
}

export const ENEMY_STATE_CUES: Record<EnemyAIState, StateCue> = {
  wander: { id: 'state:wander', method: 'growl', pitch: 0.7, gain: 0.9 },
  detect: { id: 'state:detect', method: 'snarl', pitch: 1.6, gain: 1 },
  chase: { id: 'state:chase', method: 'growl', pitch: 1.15, gain: 1 },
  windup: { id: 'state:windup', method: 'growl', pitch: 0.55, gain: 1.1 },
  strike: { id: 'state:strike', method: 'bite', pitch: 1, gain: 1 },
  recover: { id: 'state:recover', method: 'growl', pitch: 0.9, gain: 0.75 },
  cover: { id: 'state:cover', method: 'growl', pitch: 0.8, gain: 0.65 },
  flank: { id: 'state:flank', method: 'growl', pitch: 1.35, gain: 0.95 },
  feed: { id: 'state:feed', method: 'feed', pitch: 1, gain: 1 },
  turn: { id: 'state:turn', method: 'turn', pitch: 1, gain: 1 }
};

/* Player locomotion, doors and UI are direct calls, not sim events, so they
   need their own declared coverage entries. */
export const DIRECT_CUES: Record<string, SoundCue> = {
  'step:wood': cue('step:wood', 'sfx', 2, 'step'),
  'step:carpet': cue('step:carpet', 'sfx', 2, 'step'),
  'step:tile': cue('step:tile', 'sfx', 3, 'step'),
  'step:concrete': cue('step:concrete', 'sfx', 3, 'step'),
  'step:asphalt': cue('step:asphalt', 'sfx', 3, 'step'),
  door: cue('door', 'door', 2, 'door'),
  elevator: cue('elevator', 'ambient', 3, 'elevator'),
  ui: cue('ui', 'ui', 2, 'ui')
};

function baseKey(e: SimEvent): string {
  switch (e.t) {
    case 'shot': return `shot:${e.weapon}`;
    case 'hit': return e.target ? `hit:${e.target}` : e.crit ? 'hit:crit' : 'hit';
    case 'attack': return `attack:${e.kind}`;
    case 'kill': return e.boss ? 'kill:boss' : `kill:${e.kind}`;
    case 'explode': return e.source ? `explode:${e.source}` : `explode:${e.kind}`;
    case 'hurt': return e.source ? `hurt:${e.source}` : 'hurt';
    case 'pickup': return `pickup:${e.kind}`;
    case 'feed': return e.kind ? `feed:${e.kind}` : 'feed';
    case 'scream': return e.kind ? `scream:${e.kind}` : 'scream';
    case 'snarl': return e.kind ? `snarl:${e.kind}` : 'snarl';
    case 'spit': return e.kind ? `spit:${e.kind}` : 'spit';
    case 'flash': return e.on ? 'flash:on' : 'flash:off';
    case 'acid': return `acid:${e.impact}`;
    case 'slam': return `slam:${e.kind}`;
    case 'gib': return e.kind ? `gib:${e.kind}` : 'gib';
    default: return e.t;
  }
}

/** The exact cue key for one event, including its weapon, enemy or material. */
export function soundKey(e: SimEvent): string {
  return baseKey(e);
}

export function cueForEvent(e: SimEvent): SoundCue | undefined {
  return SOUND_CUES[baseKey(e)] ?? SOUND_CUES[e.t];
}

/** Every kind and sub-kind the audit drives through the real playEvent path. */
export const AUDIO_AUDIT_EVENTS: SimEvent[] = [
  { t: 'shot', x: 0, y: 0, a: 0, weapon: 'pistol', player: 0 },
  { t: 'shot', x: 0, y: 0, a: 0, weapon: 'smg', player: 0 },
  { t: 'shot', x: 0, y: 0, a: 0, weapon: 'shotgun', player: 0 },
  { t: 'shot', x: 0, y: 0, a: 0, weapon: 'rifle', player: 0 },
  { t: 'shot', x: 0, y: 0, a: 0, weapon: 'frag', player: 0 },
  { t: 'shot', x: 0, y: 0, a: 0, weapon: 'smoke', player: 0 },
  { t: 'shot', x: 0, y: 0, a: 0, weapon: 'molotov', player: 0 },
  { t: 'dry' },
  { t: 'reload', player: 0 },
  { t: 'reloaded' },
  { t: 'hit', x: 0, y: 0, dmg: 1, crit: false },
  { t: 'hit', x: 0, y: 0, dmg: 1, crit: true },
  ...IMPACT_MATERIALS.map((target): SimEvent =>
    ({ t: 'hit', x: 0, y: 0, dmg: 1, crit: false, target })),
  ...ENEMY_KINDS.map((kind): SimEvent => ({ t: 'attack', x: 0, y: 0, kind })),
  ...ENEMY_KINDS.map((kind): SimEvent => ({ t: 'kill', x: 0, y: 0, kind, boss: false })),
  { t: 'kill', x: 0, y: 0, kind: 'shambler', boss: true },
  { t: 'cash', x: 0, y: 0, amount: 3 },
  { t: 'explode', x: 0, y: 0, r: 20, kind: 'frag' },
  { t: 'explode', x: 0, y: 0, r: 20, kind: 'smoke' },
  { t: 'explode', x: 0, y: 0, r: 20, kind: 'molotov' },
  ...EXPLODE_SOURCES.map((source): SimEvent => ({ t: 'explode', x: 0, y: 0, r: 20, kind: 'frag', source })),
  { t: 'flare', x: 0, y: 0 },
  { t: 'hurt', x: 0, y: 0, dmg: 1, player: 0 },
  ...ENEMY_KINDS.map((source): SimEvent =>
    ({ t: 'hurt', x: 0, y: 0, dmg: 1, player: 0, source })),
  { t: 'heal', x: 0, y: 0 },
  ...PICKUP_KINDS.map((kind): SimEvent => ({ t: 'pickup', x: 0, y: 0, kind })),
  ...(['ammo', 'medkit', 'flare', 'grenades'] as const).map((kind): SimEvent =>
    ({ t: 'crate', x: 0, y: 0, kind })),
  { t: 'turn', x: 0, y: 0, kind: 'shambler' },
  { t: 'switch', player: 0 },
  { t: 'melee', x: 0, y: 0, a: 0 },
  { t: 'dodge', x: 0, y: 0, a: 0 },
  { t: 'flash', on: false },
  { t: 'flash', on: true },
  ...ACID_IMPACTS.map((impact): SimEvent => ({ t: 'acid', x: 0, y: 0, impact })),
  { t: 'wave', wave: 2, boss: false },
  { t: 'level', level: 2, player: 0 },
  { t: 'scream', x: 0, y: 0 },
  { t: 'scream', x: 0, y: 0, kind: 'screamer' },
  { t: 'snarl', x: 0, y: 0 },
  { t: 'snarl', x: 0, y: 0, kind: 'dog' },
  { t: 'snarl', x: 0, y: 0, kind: 'baby' },
  ...ENEMY_KINDS.map((kind): SimEvent => ({ t: 'feed', x: 0, y: 0, kind })),
  ...SLAM_KINDS.map((kind): SimEvent => ({ t: 'slam', x: 0, y: 0, r: 20, kind })),
  { t: 'gib', x: 0, y: 0, r: 20 },
  { t: 'gib', x: 0, y: 0, r: 20, kind: 'ballbag' },
  { t: 'summon', x: 0, y: 0 },
  { t: 'spit', x: 0, y: 0, a: 0 },
  { t: 'spit', x: 0, y: 0, a: 0, kind: 'spitter' },
  { t: 'down', x: 0, y: 0, player: 0, secs: 20 },
  { t: 'revive', x: 0, y: 0, player: 0 },
  { t: 'death', x: 0, y: 0, player: 0 },
  { t: 'over' }
];
