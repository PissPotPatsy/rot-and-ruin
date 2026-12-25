import type { EnemyKind, WeaponId } from './types';

/* ============================================================
   tuning
   ============================================================ */

export const STEP = 1 / 60;
/** Seconds of the first-bite lunge: the pose starts at the arrival extreme and
    settles into the chew. Shared by the sim latch and the renderer pose. */
export const FEED_ENTER = 0.32;
/** Chew cycles per second of animation clock, shared by every feeding rig and
    the evidence stills, so the open-jaw frame cannot drift from the render. */
export const FEED_CHEW_RATE = 7.4;
/** Seconds a victim's body lies before it rises; feeding holds this clock. */
export const VICTIM_TURN_DELAY = 2.4;
/** Seconds the rising pose lasts before the turned victim joins the chase. */
export const TURN_RISE = 1.1;
export const WAVE_DUR = 38;
export const DAY_CYCLE = 240;
export const MAX_ENEMIES = 160;
/** A thrown flare burns for this long and lights a wide circle. */
export const FLARE_LIFE = 22;
export const FLARE_SPEED = 540;
export const FLARE_MAX = 6;
/** A noisemaker beeps this long. Every zombie in earshot that is not already
    on a survivor goes to it instead; bosses ignore it. */
export const LURE_LIFE = 10;
export const LURE_RADIUS = 760;
export const LURE_MAX = 4;
/** A survivor this close is still the meal: the lure does not pull a body off you. */
export const LURE_IGNORE = 70;
/** A flashlight beam is washed out by daylight and reaches full strength once
    the street is properly dark. This one curve drives the beam, the HUD label
    and how far the light gives the player away, so the three cannot disagree. */
export const FLASHLIGHT_FULL_DARK = 0.35;
export function flashlightPower(darkness: number): number {
  if (!(darkness > 0)) return 0;
  const t = Math.min(1, darkness / FLASHLIGHT_FULL_DARK);
  return t * t * (3 - 2 * t);
}
/** The power at which the cone reads against the scene. Below this the lamp is
    on but gives nothing the player can see, so the HUD must not promise it. */
export const FLASHLIGHT_VISIBLE = 0.3;
export function flashlightLit(darkness: number): boolean {
  return flashlightPower(darkness) >= FLASHLIGHT_VISIBLE;
}
/** A ball bag behemoth bursts into this many skitters when it dies. */
export const BALLBAG_BURST = 20;
/** Safe spawn distance before the renderer reports the first view. */
export const SPAWN_RADIUS_DEFAULT = 1500;
export const WORLD_W = 7680;
export const WORLD_H = 7680;
export const CELL = 64;
export const PLAYER_R = 13;

export const DODGE_TIME = 0.2;
export const DODGE_COOLDOWN = 0.62;
export const DODGE_COST = 24;
export const DODGE_SPEED = 640;
export const DODGE_IFRAMES = 0.3;

/** Co-op: seconds a fallen survivor has left the first time they go down.
    Each fall in a run leaves less, so a revive buys a chance, not a habit. */
export const DOWN_TIME = 20;
export const DOWN_LESS = 5;
export const DOWN_MIN = 8;
export function downLimit(downs: number): number {
  return Math.max(DOWN_MIN, DOWN_TIME - DOWN_LESS * Math.max(0, downs - 1));
}
/** Standing still this long beside them picks them up, at this share of health. */
export const REVIVE_TIME = 2.5;
export const REVIVE_RANGE = 56;
export const REVIVE_HP = 0.35;
/** A hit on the helper costs this many seconds of the work done. */
export const REVIVE_SETBACK = 0.5;

export const SPRINT_MUL = 1.5;
export const STAMINA_DRAIN = 26;
export const STAMINA_REGEN = 20;
export const STAMINA_WAIT = 0.55;

export const CRIT_BASE = 0.05;
export const CRIT_MUL = 2.1;

export interface WeaponDef {
  id: WeaponId;
  name: string;
  short: string;
  key: string;
  mag: number;
  reserveMax: number;
  box: number;
  reload: number;
  cd: number;
  dmg: number;
  pellets: number;
  spread: number;
  speed: number;
  life: number;
  pierce: number;
  shake: number;
  noise: number;
  auto: boolean;
  thrown?: 'frag' | 'smoke' | 'molotov';
  melee?: boolean;
  range?: number;
  arc?: number;
  stamina?: number;
  color: string;
}

export const WEAPONS: Record<WeaponId, WeaponDef> = {
  knife: {
    id: 'knife', name: 'COMBAT KNIFE', short: 'KNIFE', key: 'Q',
    mag: Infinity, reserveMax: 0, box: 0, reload: 0, cd: 0.4,
    dmg: 58, pellets: 0, spread: 0, speed: 0, life: 0, pierce: 0,
    shake: 1.2, noise: 90, auto: false, melee: true, range: 54, arc: 1.0,
    stamina: 10, color: '#cfd6c8'
  },
  pistol: {
    id: 'pistol', name: 'SERVICE PISTOL', short: 'PISTOL', key: '1',
    mag: 12, reserveMax: 720, box: 60, reload: 1.1, cd: 0.132,
    dmg: 27, pellets: 1, spread: 0.024, speed: 1320, life: 0.9, pierce: 0,
    shake: 1.7, noise: 900, auto: false, color: '#d8c98f'
  },
  smg: {
    id: 'smg', name: 'SCRAP SMG', short: 'SMG', key: '2',
    mag: 32, reserveMax: 960, box: 120, reload: 1.55, cd: 0.062,
    dmg: 18, pellets: 1, spread: 0.062, speed: 1200, life: 0.78, pierce: 0,
    shake: 1.2, noise: 840, auto: true, color: '#e0c98a'
  },
  shotgun: {
    id: 'shotgun', name: 'PUMP SHOTGUN', short: 'SHOTGUN', key: '3',
    mag: 6, reserveMax: 240, box: 24, reload: 1.9, cd: 0.72,
    // buckshot goes on through two bodies: this is the gun for a crowd
    dmg: 18, pellets: 8, spread: 0.17, speed: 1080, life: 0.44, pierce: 2,
    shake: 6.2, noise: 1320, auto: false, color: '#e2b47a'
  },
  rifle: {
    id: 'rifle', name: 'MARKSMAN RIFLE', short: 'RIFLE', key: '4',
    mag: 25, reserveMax: 720, box: 60, reload: 2.0, cd: 0.12,
    dmg: 39, pellets: 1, spread: 0.02, speed: 1750, life: 1.05, pierce: 2,
    shake: 2.4, noise: 1150, auto: true, color: '#8ad9e8'
  },
  frag: {
    id: 'frag', name: 'FRAG CHARGE', short: 'FRAG', key: '5',
    mag: 2, reserveMax: 12, box: 3, reload: 2.2, cd: 0.9,
    dmg: 0, pellets: 0, spread: 0, speed: 0, life: 0, pierce: 0,
    shake: 0, noise: 0, auto: false, thrown: 'frag', color: '#e0705a'
  },
  smoke: {
    id: 'smoke', name: 'SMOKE CANISTER', short: 'SMOKE', key: '6',
    mag: 2, reserveMax: 12, box: 3, reload: 2.2, cd: 0.9,
    dmg: 0, pellets: 0, spread: 0, speed: 0, life: 0, pierce: 0,
    shake: 0, noise: 0, auto: false, thrown: 'smoke', color: '#a8b8ac'
  },
  molotov: {
    id: 'molotov', name: 'MOLOTOV', short: 'MOLOTOV', key: '7',
    mag: 1, reserveMax: 5, box: 1, reload: 1.1, cd: 0.9,
    dmg: 0, pellets: 0, spread: 0, speed: 0, life: 0, pierce: 0,
    shake: 0, noise: 0, auto: false, thrown: 'molotov', color: '#e8903a'
  }
};

/** A molotov's pool of fire: how wide, how long, and how hard it burns. The
    dead take the full rate; a survivor standing in it takes a third. */
export const FIRE_R = 112;
export const FIRE_LIFE = 6.5;
export const FIRE_DPS = 34;
export const FIRE_PLAYER_SHARE = 1 / 3;

export const WEAPON_ORDER: WeaponId[] = ['pistol', 'smg', 'shotgun', 'rifle', 'frag', 'smoke', 'molotov'];

export interface EnemyDef {
  kind: EnemyKind;
  name: string;
  r: number;
  hp: number;
  speed: number;
  dmg: number;
  xp: number;
  /** cash paid to the killer */
  cash: number;
  /** knockback multiplier — 1 is light, 0.2 is a wall */
  kb: number;
  behavior: 'melee' | 'lunger' | 'dog' | 'slam' | 'spit' | 'scream' | 'boom' | 'stalk' | 'boss' | 'ballbag' | 'skitter' | 'baby';
  minWave: number;
  weight: number;
  weightPerWave: number;
  /** false for enemies that only appear from another enemy's death */
  spawnable?: boolean;
  palette: { body: string; dark: string; skin: string; accent: string };
  boss?: boolean;
}

/* Cash is tuned with the wall prices in state.ts. At base cash, 30 shambler
   kills buy the SMG, 30 more buy the shotgun, and 30 more buy the rifle.
   The boss pays one third of the rifle, so one boss cannot skip a tier. */
/* 2026-12-17 speeds: every zombie 25% slower than before (dogs too), the ball
   bag's skitters 50% slower. Before, dogs, skitters and babies matched or beat
   a running survivor and stuck to them. The abomination boss is unchanged. */
/** How long a skitter runs for cover and then for your flank before it gives
    up and charges. Doubled with its speed halved, so it still gets there. */
export const SKITTER_COVER_T = 3.6;
export const SKITTER_FLANK_T = 1.8;

/** No ordinary zombie spawns faster than this: 90% of a survivor's run (206). */
export const ENEMY_SPEED_CAP = 185;

export const ENEMIES: Record<EnemyKind, EnemyDef> = {
  shambler: {
    kind: 'shambler', name: 'SHAMBLER', r: 14, hp: 72, speed: 43.5, dmg: 8, xp: 11, cash: 5,
    kb: 1, behavior: 'melee', minWave: 1, weight: 70, weightPerWave: 0,
    palette: { body: '#5d7048', dark: '#333f26', skin: '#88986a', accent: '#b6c08a' }
  },
  runner: {
    kind: 'runner', name: 'RUNNER', r: 11, hp: 44, speed: 99, dmg: 7, xp: 14, cash: 6,
    kb: 1.2, behavior: 'lunger', minWave: 2, weight: 12, weightPerWave: 8,
    palette: { body: '#7d6042', dark: '#42301c', skin: '#a08a63', accent: '#d0a670' }
  },
  dog: {
    kind: 'dog', name: 'ZOMBIE DOG', r: 12, hp: 26, speed: 178.5, dmg: 6, xp: 9, cash: 4,
    kb: 1.4, behavior: 'dog', minWave: 2, weight: 8, weightPerWave: 5,
    palette: { body: '#5a4a3a', dark: '#2a2119', skin: '#8b7355', accent: '#e0a05a' }
  },
  brute: {
    kind: 'brute', name: 'BRUTE', r: 24, hp: 320, speed: 35.25, dmg: 26, xp: 42, cash: 19,
    kb: 0.35, behavior: 'slam', minWave: 3, weight: 4, weightPerWave: 6,
    palette: { body: '#6f4142', dark: '#3a2021', skin: '#8d5f5a', accent: '#c47a6a' }
  },
  spitter: {
    kind: 'spitter', name: 'SPITTER', r: 15, hp: 92, speed: 40.5, dmg: 9, xp: 26, cash: 10,
    kb: 0.9, behavior: 'spit', minWave: 4, weight: 6, weightPerWave: 7,
    palette: { body: '#4e6b4a', dark: '#26382a', skin: '#7f9a6a', accent: '#b8e05a' }
  },
  screamer: {
    kind: 'screamer', name: 'SCREAMER', r: 13, hp: 86, speed: 46.5, dmg: 8, xp: 28, cash: 8,
    kb: 1, behavior: 'scream', minWave: 5, weight: 3, weightPerWave: 4.5,
    palette: { body: '#6a5568', dark: '#352a35', skin: '#9a8199', accent: '#e4a6d8' }
  },
  bloater: {
    kind: 'bloater', name: 'BLOATER', r: 21, hp: 240, speed: 28.5, dmg: 14, xp: 36, cash: 13,
    kb: 0.6, behavior: 'boom', minWave: 6, weight: 3, weightPerWave: 4,
    palette: { body: '#6b7040', dark: '#3a3d1e', skin: '#94a05a', accent: '#c8e060' }
  },
  stalker: {
    kind: 'stalker', name: 'STALKER', r: 12, hp: 82, speed: 114, dmg: 17, xp: 32, cash: 14,
    kb: 1.1, behavior: 'stalk', minWave: 6, weight: 6, weightPerWave: 5,
    palette: { body: '#3f4a52', dark: '#1e252b', skin: '#6d7c86', accent: '#9fd8e8' }
  },
  ballbag: {
    kind: 'ballbag', name: 'BALL BAG BEHEMOTH', r: 34, hp: 620, speed: 25.5, dmg: 22, xp: 90, cash: 38,
    kb: 0.18, behavior: 'ballbag', minWave: 4, weight: 1.4, weightPerWave: 1.4,
    palette: { body: '#6f5b3f', dark: '#33281b', skin: '#a4875f', accent: '#e0b06a' }
  },
  skitter: {
    kind: 'skitter', name: 'SKITTER', r: 6, hp: 18, speed: 102.5, dmg: 5, xp: 3, cash: 1,
    kb: 1.5, behavior: 'skitter', minWave: 1, weight: 0, weightPerWave: 0, spawnable: false,
    palette: { body: '#6b3f36', dark: '#301815', skin: '#a65a4a', accent: '#f0a46a' }
  },
  baby: {
    kind: 'baby', name: 'ZOMBIE BABY', r: 7, hp: 24, speed: 159, dmg: 9, xp: 7, cash: 3,
    kb: 1.5, behavior: 'baby', minWave: 99, weight: 0, weightPerWave: 0, spawnable: false,
    palette: { body: '#d8cdc0', dark: '#7d6f68', skin: '#b59a86', accent: '#ff8a9a' }
  },
  abomination: {
    kind: 'abomination', name: 'ABOMINATION', r: 38, hp: 1500, speed: 60, dmg: 34, xp: 260, cash: 150,
    kb: 0.12, behavior: 'boss', minWave: 5, weight: 0, weightPerWave: 0, boss: true,
    palette: { body: '#7a3b34', dark: '#3a1713', skin: '#a5645a', accent: '#ff8a5a' }
  }
};

export const ENEMY_KINDS = Object.keys(ENEMIES) as EnemyKind[];

export interface PerkDef {
  id: string;
  name: string;
  icon: string;
  max: number;
  desc: string;
}

export const PERKS: PerkDef[] = [
  { id: 'dmg', name: 'Hollow Points', icon: '✦', max: 5, desc: '+14% damage with every weapon.' },
  { id: 'rate', name: 'Trigger Discipline', icon: '⌁', max: 5, desc: '+9% fire rate, tighter spread.' },
  { id: 'reload', name: 'Fast Hands', icon: '↻', max: 4, desc: 'Reload 16% faster.' },
  { id: 'speed', name: 'Road Runner', icon: '➤', max: 4, desc: '+7% movement speed.' },
  { id: 'vitality', name: 'Thick Skin', icon: '❤', max: 5, desc: '+18 max health and heal for the same.' },
  { id: 'stamina', name: 'Second Wind', icon: '⚡', max: 4, desc: '+22 stamina, faster recovery.' },
  { id: 'magsize', name: 'Deep Pockets', icon: '▤', max: 4, desc: '+25% magazine capacity.' },
  { id: 'crit', name: 'Weak Spot', icon: '◎', max: 5, desc: '+6% critical chance, +15% crit damage.' },
  { id: 'vamp', name: 'Bloodlust', icon: '✚', max: 4, desc: 'Kills restore 3 health.' },
  { id: 'blast', name: 'Demolitionist', icon: '✷', max: 3, desc: '+30% explosive damage and radius.' },
  { id: 'grit', name: 'Grit', icon: '⛨', max: 4, desc: 'Take 8% less damage.' },
  { id: 'pierce', name: 'Overpenetration', icon: '⇢', max: 3, desc: 'Bullets punch through one more body.' },
  { id: 'quiet', name: 'Muffled', icon: '◌', max: 3, desc: 'Gunfire and running feet carry 35% less far.' },
  { id: 'nades', name: 'Bandolier', icon: '◉', max: 3, desc: '+1 throwable per resupply, +2 reserve.' }
];

export const PERKS_BY_ID: Record<string, PerkDef> = Object.fromEntries(PERKS.map((p) => [p.id, p]));

export const WAVE_MODIFIERS = [
  { name: '', blast: 1, speed: 1, hp: 1, spawn: 1, desc: '' },
  { name: 'FOG', blast: 1, speed: 1, hp: 1, spawn: 1.05, desc: 'The streets close in.' },
  { name: 'BLACKOUT', blast: 1.25, speed: 1, hp: 1, spawn: 1, desc: 'Every lamp is dead.' },
  { name: 'HORDE', blast: 1, speed: 1, hp: 1, spawn: 1.6, desc: 'They keep coming.' },
  { name: 'FRENZY', blast: 1, speed: 1.22, hp: 1, spawn: 1, desc: 'They move like they mean it.' },
  { name: 'ROT', blast: 1, speed: 1, hp: 1.35, spawn: 0.9, desc: 'Thicker meat than usual.' }
];

/** XP needed to reach the next level from `level`. */
export function xpFor(level: number): number {
  return Math.round(34 + level * 20 + level * level * 2.6);
}
