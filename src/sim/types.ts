/* ============================================================
   sim types — every value here is plain, JSON-serialisable data
   so a whole run can be snapshotted, checksummed or sent to a
   co-op guest without touching the DOM.
   ============================================================ */

import type { InputState } from '../core';

export type WeaponId = 'knife' | 'pistol' | 'smg' | 'shotgun' | 'rifle' | 'frag' | 'smoke' | 'molotov';

/** The acoustic room a survivor stands in. The street is the outdoor mix. */
export type RoomZone =
  | 'street' | 'house' | 'shop' | 'office' | 'clinic' | 'diner' | 'warehouse' | 'hospital';

/** The boot surface under a survivor. */
export type StepSurface = 'wood' | 'carpet' | 'tile' | 'concrete' | 'asphalt';
export type EnemyKind =
  | 'shambler'
  | 'runner'
  | 'brute'
  | 'spitter'
  | 'screamer'
  | 'bloater'
  | 'stalker'
  | 'dog'
  | 'ballbag'
  | 'skitter'
  | 'baby'
  | 'abomination';

export interface WeaponSlot {
  id: WeaponId;
  mag: number;
  reserve: number;
}

export interface PlayerState {
  slot: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  r: number;
  hp: number;
  maxHp: number;
  stamina: number;
  staminaMax: number;
  staminaWait: number;
  speed: number;
  arsenal: WeaponSlot[];
  cur: number;
  reloading: number;
  reloadTotal: number;
  fireCd: number;
  muzzle: number;
  recoil: number;
  meleeT: number;
  meleeCd: number;
  dodgeT: number;
  dodgeCd: number;
  dodgeDir: number;
  invuln: number;
  medkits: number;
  /** road flares: throw them to light a circle away from the beam */
  flares: number;
  /** noisemakers: thrown, they beep and pull the horde for LURE_LIFE seconds */
  lures?: number;
  /** scavenged crafting materials, by name (scrap, tape, cloth, chem, parts, nails) */
  mats?: Partial<Record<'scrap' | 'tape' | 'cloth' | 'chem' | 'parts' | 'nails', number>>;
  /** seconds spent going through the furniture at searchAt */
  searchT?: number;
  searchAt?: number;
  /** the last loot or craft line, shown over the survivor for lootT seconds */
  lootMsg?: string;
  lootT?: number;
  /** crafted: the knife swings as a nail bat */
  nailBat?: boolean;
  /** cash earned from kills, spent at wall-mounted weapon shops */
  cash: number;
  flashlight: boolean;
  walkPhase: number;
  alive: boolean;
  /** co-op: seconds left on the ground before it is over (0 or unset: not down) */
  downT?: number;
  /** how many times this survivor has gone down in the run */
  downs?: number;
  /** seconds of help so far, and the slot of whoever is giving it (-1: nobody) */
  reviveT?: number;
  reviveBy?: number;
  kills: number;
  level: number;
  xp: number;
  shots: number;
  hits: number;
  damageTaken: number;
  hitFlash: number;
  lastHit: EnemyKind | null;
  perks: Record<string, number>;
}

export interface EnemyState {
  id: number;
  kind: EnemyKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  r: number;
  hp: number;
  maxHp: number;
  speed: number;
  dmg: number;
  /** See ENEMY_AI in lifecycle.ts: wander, chase, windup, strike, recover,
      cover, flank, feed, turn, detect. Death removes the living actor. */
  ai: number;
  aiT: number;
  atkCd: number;
  abilityCd: number;
  flash: number;
  bob: number;
  wander: number;
  blind: number;
  buff: number;
  variant: number;
  boss: boolean;
  phase: number;
  chargeX: number;
  chargeY: number;
  /** skitter movement target: cover first, then a flank point */
  coverX: number;
  coverY: number;
  spawned: number;
  aware: number;
  lx: number;
  ly: number;
}

export type ProjectileKind = 'bullet' | 'acid';

export interface Projectile {
  id: number;
  kind: ProjectileKind;
  x: number;
  y: number;
  px: number;
  py: number;
  vx: number;
  vy: number;
  life: number;
  dmg: number;
  pierce: number;
  hitIds: number[];
  owner: number;
  r: number;
  trail: number;
}

export type GrenadeKind = 'frag' | 'smoke' | 'molotov';
export type ExplodeSource = 'bloater' | 'barrel';
export type SlamKind = 'brute' | 'ballbag' | 'abomination';
/** acid glob hits a survivor, splashes on geometry, or a toxic cloud burns. */
export type AcidImpact = 'glob' | 'wall' | 'cloud';

export interface Grenade {
  id: number;
  kind: GrenadeKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  fuse: number;
  life: number;
  spin: number;
  owner: number;
}

export interface Flare {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  seed: number;
  owner: number;
  /** a noisemaker rides the flare's throw and bounce, but beeps instead of burning */
  lure?: boolean;
}

export interface Cloud {
  id: number;
  /** fire: a molotov's burning pool */
  kind: 'smoke' | 'toxic' | 'fire';
  x: number;
  y: number;
  r: number;
  life: number;
  max: number;
  dps: number;
  seed: number;
  /** seconds until the next toxic-cloud burn hiss */
  sizzleT?: number;
}

export type PickupKind = 'ammo' | 'medkit' | 'grenades' | 'flare';

export interface Pickup {
  id: number;
  kind: PickupKind;
  x: number;
  y: number;
  vy: number;
  life: number;
  bob: number;
  taken: boolean;
}

export interface Crate {
  x: number;
  y: number;
  kind: PickupKind;
  taken: boolean;
  bob: number;
}

/** A weapon display bolted to a building wall, sold for cash. */
export interface WeaponWall {
  id: number;
  x: number;
  y: number;
  /** outward unit normal from the wall */
  nx: number;
  ny: number;
  /** wall tangent, so the rack and gun lie along the wall */
  angle: number;
  weapon: WeaponId;
  price: number;
  sold: boolean;
  /** a gun-shop shelf: sells this again and again instead of one gun */
  stock?: 'ammo' | 'lure';
  /** inside the gun shop, not bolted to an outside wall */
  shop?: boolean;
}

/** Another survivor out in the dead town. A holdout fights from where it is
    until a player reaches it; then it follows that player and fights beside
    them. The horde hunts survivors too, and a dead one gets up again. */
export interface Survivor {
  id: number;
  name: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  angle: number;
  hp: number;
  maxHp: number;
  weapon: WeaponId;
  fireCd: number;
  /** player slot it follows, or -1 while it is still holding out alone */
  leader: number;
  homeX: number;
  homeY: number;
  alive: boolean;
  /** fields the player sprite reads */
  walkPhase: number;
  recoil: number;
  invuln: number;
  dodgeT: number;
  dodgeDir: number;
  meleeT: number;
  /** seconds to the next zombies sent at a holdout */
  siegeT?: number;
  /** the gun the borrowed body rig draws in its hands */
  arsenal: WeaponSlot[];
  cur: number;
  /** look of the body: jacket and hair tint */
  look: number;
}

/** A gun left on a floor somewhere in town: walk over it to take it. */
export interface FloorWeapon {
  id: number;
  x: number;
  y: number;
  angle: number;
  weapon: WeaponId;
  taken: boolean;
  /** a gun a player put down keeps its rounds */
  mag?: number;
  reserve?: number;
}

export interface Decal {
  x: number;
  y: number;
  r: number;
  rot: number;
  alpha: number;
  kind: 'blood' | 'burn' | 'acid';
  /** 1 = round splat; above 1 stretches it along rot into a drag smear */
  smear?: number;
}

export interface BarrelState {
  x: number;
  y: number;
  hp: number;
  alive: boolean;
  seed: number;
}

/** The sim's view of a player's input. One declaration only: the shape lives in
    InputState, so a field added there is required everywhere at once instead of
    being silently ignored by the sim. */
export type PlayerInput = InputState;

export type SimEvent =
  | { t: 'shot'; x: number; y: number; a: number; weapon: WeaponId; player: number; npc?: boolean }
  | { t: 'dry' }
  | { t: 'reload'; player: number; weapon?: WeaponId; secs?: number }
  | { t: 'reloaded' }
  | { t: 'hit'; x: number; y: number; dmg: number; crit: boolean; target?: ImpactMaterial }
  | { t: 'attack'; x: number; y: number; kind: EnemyKind }
  | { t: 'kill'; x: number; y: number; kind: EnemyKind; boss: boolean }
  | { t: 'cash'; x: number; y: number; amount: number }
  | { t: 'explode'; x: number; y: number; r: number; kind: GrenadeKind; source?: ExplodeSource }
  | { t: 'flare'; x: number; y: number }
  | { t: 'hurt'; x: number; y: number; dmg: number; player: number; source?: EnemyKind }
  | { t: 'heal'; x: number; y: number }
  | { t: 'pickup'; x: number; y: number; kind: PickupKind | 'weapon' }
  | { t: 'crate'; x: number; y: number; kind: PickupKind }
  | { t: 'turn'; x: number; y: number; kind: EnemyKind }
  | { t: 'switch'; player: number }
  | { t: 'melee'; x: number; y: number; a: number; heavy?: boolean }
  | { t: 'dodge'; x: number; y: number; a: number }
  | { t: 'flash'; on: boolean }
  | { t: 'acid'; x: number; y: number; impact: AcidImpact }
  | { t: 'wave'; wave: number; boss: boolean }
  | { t: 'level'; level: number; player: number }
  | { t: 'scream'; x: number; y: number; kind?: EnemyKind }
  | { t: 'snarl'; x: number; y: number; kind?: EnemyKind }
  | {
      t: 'feed'; x: number; y: number; kind?: EnemyKind;
      /** start opens the positional loop; tick steers it; done stops it */
      stage?: 'start' | 'tick' | 'stop' | 'done';
      /** the feeding enemy, so a dead feeder cannot leave a loop behind */
      id?: number;
      /** 0..1 of the corpse consumed; drives the room gore */
      eaten?: number;
    }
  | { t: 'slam'; x: number; y: number; r: number; kind: SlamKind }
  | { t: 'gib'; x: number; y: number; r: number; kind?: EnemyKind }
  | { t: 'summon'; x: number; y: number }
  | { t: 'spit'; x: number; y: number; a: number; kind?: EnemyKind }
  | { t: 'down'; x: number; y: number; player: number; secs: number }
  | { t: 'revive'; x: number; y: number; player: number }
  | { t: 'death'; x: number; y: number; player: number }
  | { t: 'over' };

/** The surface a bullet or blade struck, used to choose the impact clip. */
export type ImpactMaterial = 'flesh' | 'wood' | 'metal' | 'glass';

export type RectKind =
  | 'building'
  | 'car'
  | 'fence'
  | 'container'
  | 'wall'
  | 'bed'
  | 'table'
  | 'crib'
  | 'desk'
  | 'gurney'
  | 'pillar'
  | 'stairs'
  | 'elevator'
  /* furniture a walk-in building can hold */
  | 'chair'
  | 'cabinet'
  | 'shelf'
  | 'counter'
  | 'sofa'
  | 'fridge'
  | 'stove'
  | 'sink'
  | 'toilet'
  | 'bathtub'
  | 'wardrobe'
  | 'tv'
  | 'iv'
  | 'washer'
  | 'plant'
  | 'planter'
  | 'bench'
  | 'parkbench'
  | 'locker'
  | 'crate'
  | 'bin'
  | 'monitor'
  | 'curtain'
  | 'scanner'
  | 'screen'
  | 'dumpster'
  /* street furniture a town needs */
  | 'plaza'
  | 'parking'
  | 'canopy'
  | 'pump'
  | 'kiosk'
  | 'busstop'
  | 'statue'
  | 'bandstand'
  | 'transformer'
  | 'train'
  | 'platform'
  | 'marquee'
  | 'playground'
  | 'track'
  /* residential ground: a back garden, front yard or real front path */
  | 'garden'
  | 'yard'
  | 'path';

export interface WorldRect {
  x: number;
  y: number;
  w: number;
  h: number;
  kind: RectKind;
  /** cosmetic fields */
  tone: number;
  detail: { x: number; y: number; w: number; h: number; glass: boolean }[];
  color?: string;
  angle: number;
  /** local width/depth and cached trig for a rotated house part; x/y/w/h are
      its world AABB while rw/rh keep the true rotated frame size */
  rw?: number;
  rh?: number;
  rotCos?: number;
  rotSin?: number;
  /** front yard facing (local door side), so its path points at the door */
  face?: number;
  /** owner key of a real front-path strip (house centre at generation) */
  pathOf?: string;
  /** decor only: walkable, no collision and no solid cell */
  pass?: boolean;
  /** a street building that now has a walk-in floor plan instead of a roof */
  interior?: boolean;
  /** the front opening of a walk-in building, kept for the threshold paint */
  door?: {
    x: number; y: number; w: number; h: number; side: number;
    angle?: number; rw?: number; rh?: number;
  };
  /** a solid landmark: the carver leaves it as a roof, not a floor plan */
  tag?: string;
  /** facade detail for a solid landmark: church, motel, cinema, gas, station */
  landmark?: string;
  /** force the street door onto this side: 0 north, 1 east, 2 south, 3 west */
  doorSide?: number;
  /** the trade a walk-in building was furnished for */
  use?: string;
  /** floor surface, chosen by the trade */
  floor?: 'wood' | 'carpet' | 'tile' | 'concrete';
  /** the real room cells inside a walk-in building */
  rooms?: {
    x: number; y: number; w: number; h: number; style: string;
    angle?: number; rw?: number; rh?: number;
  }[];
  /** floors a walk-in building has, including the street floor */
  floors?: number;
  /** the reserved stair flight on the street floor */
  stair?: { x: number; y: number; w: number; h: number };
  /** stable index among walk-in buildings, used to seed its upper floor */
  walkinId?: number;
  /** real roof form and colour carried from the house lot data for the overhead map */
  roofForm?: 'gable' | 'hip' | 'flat' | 'cross';
  roofColor?: string;
}

export interface WorldCircle {
  x: number;
  y: number;
  r: number;
  kind: 'tree' | 'rock' | 'barrel' | 'bush' | 'fountain' | 'pond' | 'watertower';
  seed: number;
}

/** A road centreline. The town is a set of polylines, not a grid. */
export interface Road {
  points: { x: number; y: number }[];
  w: number;
  kind?: 'street' | 'lane' | 'path' | 'rail';
  closed?: boolean;
  /** stable name for audits and tests */
  id?: string;
}

export interface Lamp {
  x: number;
  y: number;
  broken: boolean;
  seed: number;
  kind?: 'street' | 'ceiling';
}

/** A readable room name painted on the hospital floor. */
export interface WorldLabel {
  x: number;
  y: number;
  text: string;
  size?: number;
  color?: string;
  /** rotated room names turn with their house floor */
  angle?: number;
  /** overview role: a neighbourhood caption or a named landmark */
  role?: 'district' | 'major';
}

export type TriggerKind =
  | 'enter-hospital'
  | 'exit-hospital'
  | 'stairs-up'
  | 'stairs-down'
  | 'elevator-up'
  | 'elevator-down'
  | 'building-up'
  | 'building-down';

/** A static use zone: the host checks whether the player stands inside it. */
export interface WorldTrigger {
  kind: TriggerKind;
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
  /** walk-in building index for a stair trigger */
  buildingId?: number;
}

export interface WalkinInfo {
  base: number;
  buildingId: number;
  floor: number;
  floors: number;
  type: string;
  name: string;
  rooms: HospitalRoom[];
  /** stairs on this floor; the way back or further up */
  stair: { x: number; y: number; w: number; h: number };
}

export interface HospitalRoom {
  name: string;
  kind: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface HospitalInfo {
  base: number;
  floor: number;
  name: string;
  short: string;
  rooms: HospitalRoom[];
}

export interface WallMark {
  x: number;
  y: number;
  /** 0 = fingers up, PI = down, PI/2 = right, -PI/2 = left */
  face: number;
  /** 0 = horizontal wall, PI/2 = vertical wall; a drag runs this way */
  along: number;
  kind: 'hand' | 'drag';
  size: number;
  alpha: number;
}

export type PropKind =
  | 'trash' | 'puddle' | 'sign' | 'hydrant'
  /* the aftermath: what the horde left in every room it took */
  | 'body' | 'crawler' | 'bones' | 'guts' | 'bodybag'
  | 'papers' | 'debris' | 'suitcase' | 'toy' | 'wheelchair' | 'cart'
  /* identifiable victim debris dropped while the horde feeds */
  | 'shoe' | 'clothing' | 'bag' | 'bone'
  /* town furniture that is cosmetic only */
  | 'grave' | 'trafficlight' | 'mailbox' | 'slide' | 'swing' | 'seesaw'
  /* a home still has its rug, under the table and the blood */
  | 'rug'
  /* dried pools and the long drag that goes with them */
  | 'bloodstain' | 'drag';

export interface WorldProp {
  x: number;
  y: number;
  kind: PropKind;
  seed: number;
  /** degrees of rotation for a body or a dragged bag */
  angle?: number;
}

/** A body left where an enemy fell. The horde stops to feed on these. */
export interface Remain {
  x: number;
  y: number;
  angle: number;
  r: number;
  /** the enemy it was, so the drawing keeps its colours and claws */
  kind: EnemyKind;
  seed: number;
  /** a victim can turn; an enemy remains only food */
  source?: 'enemy' | 'victim';
  /** seconds until a victim rises; only present on source='victim' */
  turnT?: number;
  /** 0..1 consumed by a feeding enemy; the room gore reads this state */
  eaten?: number;
  /** where the body first hit the floor, for the drag trail */
  fromX?: number;
  fromY?: number;
  /** the enemy that owns this meal while it feeds */
  feeder?: number;
  /** last consumption threshold that painted a pool or dropped debris */
  spill?: number;
  debrisN?: number;
  markN?: number;
  /** seconds until the next positional feed tick */
  feedT?: number;
  /** true once the start event went out */
  feedOn?: boolean;
  /** the feeder's kind, kept after the feeder dies so its stop cue matches */
  feederKind?: EnemyKind;
}

export interface World {
  seed: number;
  w: number;
  h: number;
  rects: WorldRect[];
  circles: WorldCircle[];
  lamps: Lamp[];
  roadsH: { y: number; h: number }[];
  roadsV: { x: number; w: number }[];
  /** the town's real road network; empty on an interior floor */
  roads?: Road[];
  /** zebra crossings painted at the junctions */
  crossings?: { x: number; y: number; angle: number }[];
  /** street by default; a hospital floor or a walk-in upper floor is an interior */
  style?: 'street' | 'hospital' | 'walkin';
  hospital?: HospitalInfo;
  walkin?: WalkinInfo;
  /** blood at eye level: handprints and drags on the indoor walls */
  wallMarks?: WallMark[];
  labels?: WorldLabel[];
  triggers?: WorldTrigger[];
  /** coarse grid marking LUMP cells for terrain baking & the flow field */
  cell: number;
  cols: number;
  rows: number;
  solid: Uint8Array;
  props: WorldProp[];
  /** interior doorways; used by the room-reach and door-lane tests */
  doors?: {
    x: number; y: number; w: number; h: number;
    angle?: number; rw?: number; rh?: number;
  }[];
}

/** Planks nailed across a doorway. Zombies have to bash through; people climb over. */
export interface Barricade {
  id: number;
  /** index into world.doors */
  door: number;
  x: number; y: number; w: number; h: number;
  hp: number;
  max: number;
  /** seconds since the last bash sound */
  bashT: number;
}

export interface SimState {
  seed: number;
  rng: number;
  tick: number;
  time: number;
  wave: number;
  waveT: number;
  waveDur: number;
  spawnTimer: number;
  /** minimum world distance for a new enemy, derived from the current view */
  spawnRadius: number;
  darkness: number;
  players: PlayerState[];
  enemies: EnemyState[];
  projectiles: Projectile[];
  grenades: Grenade[];
  flares: Flare[];
  clouds: Cloud[];
  pickups: Pickup[];
  barrels: BarrelState[];
  crates: Crate[];
  weaponWalls: WeaponWall[];
  /** guns lying in rooms around town; absent in older snapshots */
  floorWeapons?: FloorWeapon[];
  /** furniture already searched this run, by searchable id */
  searched?: number[];
  /** other survivors in town; absent in older snapshots */
  survivors?: Survivor[];
  /** doorways boarded up by the players; absent in older snapshots */
  barricades?: Barricade[];
  decals: Decal[];
  /** bodies left by the horde; the living stop to feed on them */
  remains: Remain[];
  /** runtime debris from a victim's death, bound to the room of the kill */
  aftermath: WorldProp[];
  /** low-wall spatter painted by a real feeding, kept for the run */
  feedMarks?: WallMark[];
  /** how many seeded ambient blood decals are still at the front of decals */
  ambient?: number;
  events: SimEvent[];
  /** coarse flow field toward the nearest living player, 0 = blocked */
  flow: Uint8Array;
  flowT: number;
  flowTarget: number;
  /** cell of the last flow rebuild; -1 means no field has been built */
  flowCx: number;
  flowCy: number;
  /** co-op: a second field toward the other living survivor, so the dead
      chasing player two follow a path to player two, not to player one.
      Host-only like `flow`; never saved or sent. */
  flow2?: Uint8Array;
  flow2Target?: number;
  flow2Cx?: number;
  flow2Cy?: number;
  nextId: number;
  kills: number;
  /** pending level-up choices per player (weapon-ish strings: perk ids) */
  pending: { slot: number; options: string[] }[];
  over: boolean;
  bossWave: number;
  /** wave modifier for flavour + mechanics */
  modifier: number;
  modifierName: string;
  /** counts down while the client shows the level-up cards */
  paused: boolean;
  /** current floor, drawn at the top of the HUD */
  hudPlace?: string;
  /** the use prompt for the zone under the local player */
  hudPrompt?: string;
}
