/* ============================================================
   core — math, deterministic rng, input primitives, storage
   ============================================================ */

export const TAU = Math.PI * 2;
export const PI = Math.PI;

export const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
/** Frame-rate independent smoothing: k is the fraction left after 1 second. */
export const damp = (a: number, b: number, k: number, dt: number): number =>
  lerp(a, b, 1 - Math.pow(k, dt));
export const sign = (v: number): number => (v < 0 ? -1 : v > 0 ? 1 : 0);

/** Shortest signed angle from a to b. */
export function angDiff(a: number, b: number): number {
  let d = (b - a) % TAU;
  if (d > PI) d -= TAU;
  if (d < -PI) d += TAU;
  return d;
}
export function dist2(ax: number, ay: number, bx: number, by: number): number {
  const dx = ax - bx;
  const dy = ay - by;
  return dx * dx + dy * dy;
}
export const dist = (ax: number, ay: number, bx: number, by: number): number =>
  Math.sqrt(dist2(ax, ay, bx, by));

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Advances a deterministic rng carried in plain state (so it can be snapshotted). */
export function rngNext(st: { rng: number }): number {
  const a = (st.rng + 0x6d2b79f5) >>> 0;
  st.rng = a;
  let t = a;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
export const rngRange = (st: { rng: number }, a: number, b: number): number => a + rngNext(st) * (b - a);

/** Stable 2D hash in [0,1) — used for baked terrain detail so it never changes. */
export function hash2(x: number, y: number, salt = 0): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(salt | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function segCircle(
  x1: number, y1: number, x2: number, y2: number,
  cx: number, cy: number, r: number
): boolean {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((cx - x1) * dx + (cy - y1) * dy) / len2 : 0;
  t = clamp(t, 0, 1);
  const px = x1 + dx * t;
  const py = y1 + dy * t;
  return dist2(px, py, cx, cy) <= r * r;
}

export function circleRect(
  cx: number, cy: number, r: number,
  rx: number, ry: number, rw: number, rh: number
): boolean {
  const nx = clamp(cx, rx, rx + rw);
  const ny = clamp(cy, ry, ry + rh);
  return dist2(cx, cy, nx, ny) <= r * r;
}

export function rectsOverlap(
  ax: number, ay: number, aw: number, ah: number,
  bx: number, by: number, bw: number, bh: number
): boolean {
  return ax < bx + bw && ax + aw > bx && ay < by + bh && ay + ah > by;
}

export function fmtTime(t: number): string {
  const s = Math.max(0, Math.floor(t));
  const m = Math.floor(s / 60);
  const ss = s % 60;
  return m + ':' + (ss < 10 ? '0' : '') + ss;
}

/** Rounded rectangle path (Canvas2D has roundRect but not everywhere). */
export function rrPath(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rad = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
  g.beginPath();
  g.moveTo(x + rad, y);
  g.lineTo(x + w - rad, y);
  g.quadraticCurveTo(x + w, y, x + w, y + rad);
  g.lineTo(x + w, y + h - rad);
  g.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  g.lineTo(x + rad, y + h);
  g.quadraticCurveTo(x, y + h, x, y + h - rad);
  g.lineTo(x, y + rad);
  g.quadraticCurveTo(x, y, x + rad, y);
  g.closePath();
}

/* ============================================================
   input
   ============================================================ */

/** Action bits carried in InputState.presses. */
export const PRESS = {
  dodge: 1 << 0,
  reload: 1 << 1,
  melee: 1 << 2,
  medkit: 1 << 3,
  flash: 1 << 4,
  cycle: 1 << 5,
  slot1: 1 << 6,
  slot2: 1 << 7,
  slot3: 1 << 8,
  slot4: 1 << 9,
  slot5: 1 << 10,
  slot6: 1 << 11,
  slot7: 1 << 12,
  confirm: 1 << 13,
  flare: 1 << 14,
  lure: 1 << 15,
  /** opens the craft panel on this phone; never reaches the sim */
  craft: 1 << 16
} as const;

export interface InputState {
  /** movement axis, each in [-1,1], will be normalised by the sim */
  mx: number;
  my: number;
  /** absolute aim angle in radians */
  aim: number;
  fire: boolean;
  sprint: boolean;
  /** bitfield of PRESS values since the previous input */
  presses: number;
  /** aim came from a stick, so the sim may pull it gently toward a target */
  assist: boolean;
  /** this survivor attacks on its own when it faces a zombie in range */
  auto?: boolean;
}

export function emptyInput(aim = 0): InputState {
  return { mx: 0, my: 0, aim, fire: false, sprint: false, presses: 0, assist: false };
}

/** Input from the other phone, made safe for the host's sim. A bad or
    mismatched build must not put NaN into a position: one NaN spreads to
    every enemy that chases it and ruins the run on both phones. */
export function sanitizeInput(raw: unknown): InputState | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const num = (v: unknown, lo: number, hi: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : 0;
  const aim = typeof r.aim === 'number' && Number.isFinite(r.aim) ? r.aim % (Math.PI * 2) : 0;
  return {
    mx: num(r.mx, -1, 1),
    my: num(r.my, -1, 1),
    aim,
    fire: r.fire === true,
    sprint: r.sprint === true,
    presses: typeof r.presses === 'number' && Number.isFinite(r.presses) ? (r.presses >>> 0) : 0,
    assist: r.assist === true,
    auto: r.auto === true
  };
}

/* ============================================================
   storage — settings, meta progression, run save
   ============================================================ */

export interface Settings {
  quality: 'low' | 'med' | 'high';
  sound: boolean;
  /** the menu theme and the in-game theme that comes back now and then */
  music: boolean;
  volume: number;
  shake: boolean;
  numbers: boolean;
  minimap: boolean;
  fps: boolean;
  /** fire or swing on your own when you face a zombie in range */
  autoFire: boolean;
  /** Android phones buzz on hits, blasts and the boss */
  haptics: boolean;
  /** Android browsers go full screen and sideways when a run starts */
  fullscreen: boolean;
}

export interface Meta {
  bestWave: number;
  bestKills: number;
  bestTime: number;
  runs: number;
  totalKills: number;
}

const SET_KEY = 'rotruin.settings.v2';
const META_KEY = 'rotruin.meta.v2';
const RUN_KEY = 'rotruin.run.v2';

export const DEFAULT_SETTINGS: Settings = {
  quality: 'high',
  sound: true,
  music: true,
  volume: 0.8,
  shake: true,
  numbers: true,
  minimap: true,
  fps: false,
  autoFire: true,
  haptics: true,
  fullscreen: true
};

function readJSON<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}
function writeJSON(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage can be full or blocked; the game still runs */
  }
}

export function loadSettings(): Settings {
  const s = readJSON<Partial<Settings>>(SET_KEY);
  const out: Settings = { ...DEFAULT_SETTINGS };
  if (s) {
    if (s.quality === 'low' || s.quality === 'med' || s.quality === 'high') out.quality = s.quality;
    if (typeof s.sound === 'boolean') out.sound = s.sound;
    if (typeof s.music === 'boolean') out.music = s.music;
    if (typeof s.volume === 'number' && isFinite(s.volume)) out.volume = clamp(s.volume, 0, 1);
    if (typeof s.shake === 'boolean') out.shake = s.shake;
    if (typeof s.numbers === 'boolean') out.numbers = s.numbers;
    if (typeof s.minimap === 'boolean') out.minimap = s.minimap;
    if (typeof s.fps === 'boolean') out.fps = s.fps;
    if (typeof s.autoFire === 'boolean') out.autoFire = s.autoFire;
    if (typeof s.haptics === 'boolean') out.haptics = s.haptics;
    if (typeof s.fullscreen === 'boolean') out.fullscreen = s.fullscreen;
  }
  return out;
}
export function saveSettings(s: Settings): void {
  writeJSON(SET_KEY, s);
}

export function loadMeta(): Meta {
  const m = readJSON<Partial<Meta>>(META_KEY);
  return {
    bestWave: typeof m?.bestWave === 'number' ? m.bestWave : 0,
    bestKills: typeof m?.bestKills === 'number' ? m.bestKills : 0,
    bestTime: typeof m?.bestTime === 'number' ? m.bestTime : 0,
    runs: typeof m?.runs === 'number' ? m.runs : 0,
    totalKills: typeof m?.totalKills === 'number' ? m.totalKills : 0
  };
}
export function saveMeta(m: Meta): void {
  writeJSON(META_KEY, m);
}

export interface RunWeaponSave {
  id: string;
  mag: number;
  reserve: number;
}

export interface RunPartnerSave {
  cash: number;
  cur: number;
  arsenal: RunWeaponSave[];
  perks: Record<string, number>;
  /** optional so partner saves made before level persistence still load */
  level?: number;
  xp?: number;
  /** optional so early partner saves still load */
  maxHp?: number;
  staminaMax?: number;
  /** optional so early partner saves still load; absent keeps the starter health */
  hp?: number;
  stamina?: number;
  medkits?: number;
  /** false when player two was down; absent in older saves means alive */
  alive?: boolean;
  /** co-op: seconds left on the ground, and how many falls so far */
  downT?: number;
  downs?: number;
  /** optional so partner saves made before position persistence still load */
  x?: number;
  y?: number;
  /** spare flares; absent in saves made before flares */
  flares?: number;
  /** noisemakers; absent in saves made before lures */
  lures?: number;
  /** crafting materials and the nail bat; absent in older saves */
  mats?: Record<string, number>;
  nailBat?: boolean;
}

/** One survivor as saved: where they are, who they follow, how hurt. */
export interface RunSurvivorSave {
  name: string;
  x: number;
  y: number;
  hp: number;
  weapon: string;
  leader: number;
  homeX: number;
  homeY: number;
  look: number;
}

/** A body left by the horde, kept so the street still tells the story on Resume. */
export interface RunRemainSave {
  x: number;
  y: number;
  angle: number;
  r: number;
  kind: string;
  seed: number;
}

/** Level-up cards that were waiting for a choice when the run was saved. */
export interface RunPendingSave {
  slot: number;
  options: string[];
}

export interface RunSave {
  v: 2;
  seed: number;
  wave: number;
  time: number;
  kills: number;
  /** 2 for a co-op run; absent in solo and older saves */
  players?: 1 | 2;
  /** wall shop ids already bought; absent in older saves */
  soldWalls?: number[];
  /** the town's other survivors; absent in saves made before survivors */
  survivors?: RunSurvivorSave[];
  /** boarded doorways by world door index; absent in older saves */
  barricades?: { door: number; hp: number }[];
  /** furniture searched this run, and guns already picked up */
  searched?: number[];
  takenGuns?: number[];
  /** player two's loadout; absent in solo and older co-op saves */
  player2?: RunPartnerSave;
  /** waiting level-up choices, oldest first; absent in saves made before this field */
  pending?: RunPendingSave[];
  /** bodies from this run; absent in older saves */
  remains?: RunRemainSave[];
  player: {
    x: number; y: number; hp: number; maxHp: number; level: number; xp: number;
    medkits: number; flares?: number; lures?: number; cur: number;
    mats?: Record<string, number>; nailBat?: boolean;
    /** optional so saves made before stamina perks still load */
    staminaMax?: number;
    /** cash earned from kills; absent in saves made before wall shops */
    cash?: number;
    arsenal: RunWeaponSave[];
    perks: Record<string, number>;
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isWeaponSave(v: unknown): v is RunWeaponSave {
  if (!isRecord(v)) return false;
  const { id, mag, reserve } = v;
  return typeof id === 'string' && id.length > 0 && id.length <= 24 &&
    isNum(mag) && mag >= 0 && isNum(reserve) && reserve >= 0;
}

function isArsenal(v: unknown): v is RunWeaponSave[] {
  return Array.isArray(v) && v.length <= 6 && v.every(isWeaponSave);
}

function isPerks(v: unknown): v is Record<string, number> {
  if (!isRecord(v)) return false;
  const values = Object.values(v);
  return values.length <= 32 && values.every((n) => isNum(n) && n >= 0 && n <= 99);
}

function isPartnerSave(v: unknown): v is RunPartnerSave {
  if (!isRecord(v)) return false;
  const { cash, cur, arsenal, perks, level, xp, maxHp, staminaMax, hp, stamina, medkits, alive, x, y, flares } = v;
  if (!isNum(cash) || cash < 0 || !isNum(cur) || cur < 0) return false;
  if (!isArsenal(arsenal) || !isPerks(perks)) return false;
  if (level !== undefined && (!isNum(level) || level < 1)) return false;
  if (xp !== undefined && (!isNum(xp) || xp < 0)) return false;
  if (maxHp !== undefined && (!isNum(maxHp) || maxHp < 1)) return false;
  if (staminaMax !== undefined && (!isNum(staminaMax) || staminaMax < 1)) return false;
  if (hp !== undefined && (!isNum(hp) || hp < 0)) return false;
  if (stamina !== undefined && (!isNum(stamina) || stamina < 0)) return false;
  if (medkits !== undefined && (!isNum(medkits) || medkits < 0)) return false;
  if (alive !== undefined && typeof alive !== 'boolean') return false;
  if (flares !== undefined && (!isNum(flares) || flares < 0)) return false;
  // a half position cannot place the partner; require both or neither
  if ((x === undefined) !== (y === undefined)) return false;
  if (x !== undefined && !isNum(x)) return false;
  if (y !== undefined && !isNum(y)) return false;
  return true;
}

function isPendingSave(v: unknown): v is RunPendingSave {
  if (!isRecord(v)) return false;
  const { slot, options } = v;
  if (!isNum(slot) || !Number.isInteger(slot) || slot < 0 || slot > 1) return false;
  if (!Array.isArray(options) || options.length < 1 || options.length > 3) return false;
  if (!options.every((o) => typeof o === 'string' && o.length > 0 && o.length <= 24)) return false;
  return new Set(options).size === options.length;
}

function isPendingList(v: unknown): v is RunPendingSave[] {
  return Array.isArray(v) && v.length <= 64 && v.every(isPendingSave);
}

function isRemainSave(v: unknown): v is RunRemainSave {
  if (!isRecord(v)) return false;
  const { x, y, angle, r, kind, seed } = v;
  return isNum(x) && isNum(y) && isNum(angle) && isNum(r) && r > 0 && r < 200 &&
    typeof kind === 'string' && kind.length > 0 && kind.length <= 24 && isNum(seed);
}

function isRemainList(v: unknown): v is RunRemainSave[] {
  return Array.isArray(v) && v.length <= 90 && v.every(isRemainSave);
}

/** True only for a complete run save. Partial or edited data must not reach Resume. */
export function isRunSave(v: unknown): v is RunSave {
  if (!isRecord(v) || v.v !== 2) return false;
  const { seed, wave, time, kills, players, soldWalls, player2, pending, remains, player } = v;
  if (!isNum(seed) || !isNum(wave) || wave < 1 || !isNum(time) || time < 0 ||
      !isNum(kills) || kills < 0) return false;
  if (players !== undefined && players !== 1 && players !== 2) return false;
  if (soldWalls !== undefined && (!Array.isArray(soldWalls) || !soldWalls.every(isNum))) return false;
  if (player2 !== undefined && !isPartnerSave(player2)) return false;
  if (pending !== undefined && !isPendingList(pending)) return false;
  if (remains !== undefined && !isRemainList(remains)) return false;
  if (!isRecord(player)) return false;
  const { x, y, hp, maxHp, level, xp, medkits, flares, cur, cash, arsenal, perks, staminaMax } = player;
  if (!isNum(x) || !isNum(y) || !isNum(hp) || !isNum(maxHp) || !isNum(level) ||
      !isNum(xp) || !isNum(medkits) || !isNum(cur)) return false;
  if (maxHp < 1 || hp < 0 || level < 1 || xp < 0 || medkits < 0 || cur < 0) return false;
  if (staminaMax !== undefined && (!isNum(staminaMax) || staminaMax < 1)) return false;
  if (cash !== undefined && (!isNum(cash) || cash < 0)) return false;
  if (flares !== undefined && (!isNum(flares) || flares < 0)) return false;
  if (!isArsenal(arsenal) || !isPerks(perks)) return false;
  return true;
}

export function writeRun(save: RunSave): void {
  writeJSON(RUN_KEY, save);
}
export function readRun(): RunSave | null {
  const s = readJSON<unknown>(RUN_KEY);
  if (isRunSave(s)) return s;
  // A damaged optional block must not throw away a valid player one run.
  // Try every combination, so a bad remains list can be dropped together
  // with a bad partner or pending block and the player still resumes.
  if (isRecord(s)) {
    const optional = ['player2', 'pending', 'remains'] as const;
    for (let mask = 1; mask < 1 << optional.length; mask++) {
      const candidate: Record<string, unknown> = { ...s };
      for (let i = 0; i < optional.length; i++) {
        if (mask & (1 << i)) delete candidate[optional[i]];
      }
      if (isRunSave(candidate)) return candidate;
    }
  }
  return null;
}
export function clearRun(): void {
  try {
    localStorage.removeItem(RUN_KEY);
  } catch {
    /* ignore */
  }
}
