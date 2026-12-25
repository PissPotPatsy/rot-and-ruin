import { restoreBarricades } from './barricade';
import { GUN_SLOTS } from './act';
import { clamp, writeRun } from '../core';
import type { RunPartnerSave, RunPendingSave, RunSave, RunWeaponSave } from '../core';
import { DOWN_TIME, ENEMIES, FLARE_MAX, LURE_MAX, PERKS_BY_ID, WEAPONS, WORLD_H, WORLD_W } from './config';
import { applySoldWalls, createState, getWorld, starterArsenal, tickPhase } from './state';
import type { PlayerState, SimState, WeaponSlot } from './types';

/** Keep only the partner state that would be lost on Resume. */
export function capturePartner(st: SimState): RunPartnerSave | undefined {
  const p = st.players[1];
  if (!p) return undefined;
  return {
    cash: p.cash,
    cur: p.cur,
    level: p.level,
    xp: p.xp,
    arsenal: p.arsenal.map((w) => ({ id: w.id, mag: w.mag, reserve: w.reserve })),
    perks: { ...p.perks },
    maxHp: p.maxHp,
    staminaMax: p.staminaMax,
    hp: p.hp,
    stamina: p.stamina,
    medkits: p.medkits,
    alive: p.alive,
    downT: p.downT || undefined,
    downs: p.downs || undefined,
    x: p.x,
    y: p.y,
    flares: p.flares,
    lures: p.lures,
    mats: p.mats ? { ...p.mats } : undefined,
    nailBat: p.nailBat || undefined
  };
}

/** Clamp a player position to the walkable world box. */
function placeAt(p: PlayerState, x: number, y: number): void {
  p.x = clamp(x, 20, WORLD_W - 20);
  p.y = clamp(y, 20, WORLD_H - 20);
}

/** Build the run save from live state. The game and the headless test share it. */
export function buildRunSave(st: SimState): RunSave {
  const p = st.players[0];
  return {
    v: 2,
    seed: st.seed,
    wave: st.wave,
    time: st.time,
    kills: st.kills,
    players: st.players.length === 2 ? 2 : 1,
    remains: st.remains.slice(-60).map((r) => ({
      x: r.x, y: r.y, angle: r.angle, r: r.r, kind: r.kind, seed: r.seed
    })),
    soldWalls: st.weaponWalls.filter((w) => w.sold).map((w) => w.id),
    searched: st.searched && st.searched.length > 0 ? [...st.searched] : undefined,
    survivors: st.survivors
      ? st.survivors.filter((s) => s.alive).map((s) => ({
        name: s.name, x: s.x, y: s.y, hp: s.hp, weapon: s.weapon, leader: s.leader,
        homeX: s.homeX, homeY: s.homeY, look: s.look
      }))
      : undefined,
    takenGuns: (st.floorWeapons ?? []).filter((f) => f.taken).map((f) => f.id),
    barricades: st.barricades && st.barricades.length > 0
      ? st.barricades.map((b) => ({ door: b.door, hp: Math.round(b.hp) }))
      : undefined,
    player2: capturePartner(st),
    pending: st.pending.length > 0
      ? st.pending.map((q) => ({ slot: q.slot, options: [...q.options] }))
      : undefined,
    player: {
      x: p.x, y: p.y, hp: p.hp, maxHp: p.maxHp, staminaMax: p.staminaMax,
      level: p.level, xp: p.xp, medkits: p.medkits, flares: p.flares, lures: p.lures, cash: p.cash, cur: p.cur,
      mats: p.mats ? { ...p.mats } : undefined, nailBat: p.nailBat || undefined,
      arsenal: p.arsenal.map((w) => ({ id: w.id, mag: w.mag, reserve: w.reserve })),
      perks: { ...p.perks }
    }
  };
}

/** Write the run save from live state. */
export function persistRun(st: SimState): void {
  writeRun(buildRunSave(st));
}

/** Drop unknown weapons and bad numbers. An empty result gets the starter kit. */
function cleanArsenal(list: RunWeaponSave[]): { slots: WeaponSlot[]; repaired: boolean } {
  const slots: WeaponSlot[] = [];
  for (const w of list) {
    if (!Object.prototype.hasOwnProperty.call(WEAPONS, w.id)) continue;
    const def = WEAPONS[w.id as WeaponSlot['id']];
    if (!def) continue;
    slots.push({
      id: w.id as WeaponSlot['id'],
      mag: Number.isFinite(w.mag) ? Math.max(0, Math.floor(w.mag)) : 0,
      reserve: Number.isFinite(w.reserve) ? Math.max(0, Math.floor(w.reserve)) : 0
    });
    if (slots.length >= 6) break;
  }
  // older saves could carry every gun; keep the first two
  let guns = 0;
  for (let i = 0; i < slots.length; i++) {
    const def = WEAPONS[slots[i].id];
    if (def.melee || def.thrown) continue;
    if (++guns > GUN_SLOTS) slots.splice(i--, 1);
  }
  if (slots.length === 0) return { slots: starterArsenal(), repaired: true };
  return { slots, repaired: false };
}

function cleanPerks(perks: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(perks)) {
    if (Number.isFinite(value) && value > 0) out[key] = Math.min(99, Math.floor(value));
  }
  return out;
}

/** Drop choices for absent players, unknown perks or perks already at max. */
function cleanPending(list: RunPendingSave[] | undefined, players: PlayerState[]): SimState['pending'] {
  const out: SimState['pending'] = [];
  if (!Array.isArray(list)) return out;
  for (const q of list) {
    if (!q || !Number.isInteger(q.slot) || q.slot < 0 || q.slot >= players.length) continue;
    const p = players[q.slot];
    if (!p) continue;
    const options: string[] = [];
    for (const id of q.options) {
      const perk = PERKS_BY_ID[id];
      if (!perk || options.includes(id)) continue;
      if ((p.perks[id] || 0) >= perk.max) continue;
      options.push(id);
      if (options.length >= 3) break;
    }
    if (options.length > 0) out.push({ slot: q.slot, options });
    if (out.length >= 64) break;
  }
  return out;
}

/** Rebuild a run from a save. The game and the headless test share it. */
export function resumeRun(save: RunSave): SimState {
  const st = createState(save.seed, clamp(Math.floor(save.players ?? 1), 1, 2));
  if (save.remains) {
    st.remains = save.remains
      .filter((r) => Object.prototype.hasOwnProperty.call(ENEMIES, r.kind))
      .map((r) => ({ x: r.x, y: r.y, angle: r.angle, r: r.r, kind: r.kind as keyof typeof ENEMIES, seed: r.seed }));
  }
  applySoldWalls(st, save.soldWalls ?? []);
  if (Array.isArray(save.survivors)) restoreSurvivors(st, save.survivors);
  if (Array.isArray(save.barricades)) {
    st.barricades = restoreBarricades(getWorld(save.seed), save.barricades);
    for (const b of st.barricades) b.id = st.nextId++;
  }
  if (Array.isArray(save.searched)) st.searched = save.searched.filter((n) => Number.isInteger(n) && n >= 0);
  if (Array.isArray(save.takenGuns)) {
    const taken = new Set(save.takenGuns);
    for (const f of st.floorWeapons ?? []) if (taken.has(f.id)) f.taken = true;
  }
  const p = st.players[0];
  placeAt(p, save.player.x, save.player.y);
  p.maxHp = Math.max(1, Math.floor(save.player.maxHp));
  p.hp = clamp(save.player.hp, 1, p.maxHp);
  p.level = Math.max(1, Math.floor(save.player.level));
  p.xp = Math.max(0, Math.floor(save.player.xp));
  p.medkits = clamp(Math.floor(save.player.medkits), 0, 5);
  p.flares = clamp(Math.floor(Number.isFinite(save.player.flares) ? save.player.flares! : p.flares), 0, FLARE_MAX);
  if (Number.isFinite(save.player.lures)) p.lures = clamp(Math.floor(save.player.lures!), 0, LURE_MAX);
  restoreMats(p, save.player.mats, save.player.nailBat);
  p.cash = Math.max(0, Math.floor(save.player.cash ?? 0));
  const clean = cleanArsenal(save.player.arsenal);
  p.arsenal = clean.slots;
  p.cur = clean.repaired
    ? Math.max(0, p.arsenal.findIndex((w) => w.id === 'pistol'))
    : clamp(Math.floor(save.player.cur), 0, p.arsenal.length - 1);
  p.perks = cleanPerks(save.player.perks);
  const staminaPerk = p.perks.stamina ?? 0;
  p.staminaMax = Math.max(1, Math.floor(Number.isFinite(save.player.staminaMax)
    ? save.player.staminaMax!
    : 100 + staminaPerk * 22));
  p.stamina = Math.min(p.stamina, p.staminaMax);
  const p2 = st.players[1];
  if (p2) restorePartner(p2, save.player2);
  st.pending = cleanPending(save.pending, st.players);
  st.paused = st.pending.length > 0;
  st.wave = Math.max(1, Math.floor(save.wave));
  st.time = Math.max(0, save.time);
  tickPhase(st);
  st.kills = Math.max(0, Math.floor(save.kills));
  st.waveT = 20;
  return st;
}

/** Restore a partner block. Older co-op saves have none, so P2 keeps the starter kit. */
export function restorePartner(p: PlayerState, save?: RunPartnerSave): void {
  if (!save) return;
  const clean = cleanArsenal(Array.isArray(save.arsenal) ? save.arsenal : []);
  if (!clean.repaired) p.arsenal = clean.slots;
  p.cash = Math.max(0, Math.floor(Number.isFinite(save.cash) ? save.cash : 0));
  p.level = Math.max(1, Math.floor(Number.isFinite(save.level) ? save.level! : p.level));
  p.xp = Math.max(0, Math.floor(Number.isFinite(save.xp) ? save.xp! : p.xp));
  p.cur = clean.repaired
    ? Math.max(0, p.arsenal.findIndex((w) => w.id === 'pistol'))
    : clamp(Number.isFinite(save.cur) ? save.cur : 0, 0, p.arsenal.length - 1);
  p.perks = save.perks && typeof save.perks === 'object' ? cleanPerks(save.perks) : {};
  const vitality = p.perks.vitality ?? 0;
  const stamina = p.perks.stamina ?? 0;
  p.maxHp = Math.max(1, Math.floor(Number.isFinite(save.maxHp) ? save.maxHp! : 100 + vitality * 18));
  p.staminaMax = Math.max(1, Math.floor(Number.isFinite(save.staminaMax) ? save.staminaMax! : 100 + stamina * 22));
  // a downed partner comes back where it fell; partner saves made before
  // positions existed keep the spawn point from createState
  if (Number.isFinite(save.x) && Number.isFinite(save.y)) placeAt(p, save.x!, save.y!);
  p.alive = save.alive !== false;
  p.hp = clamp(Number.isFinite(save.hp) ? Math.floor(save.hp!) : p.hp, 0, p.maxHp);
  p.stamina = clamp(Number.isFinite(save.stamina) ? Math.floor(save.stamina!) : p.stamina, 0, p.staminaMax);
  p.medkits = clamp(Number.isFinite(save.medkits) ? Math.floor(save.medkits!) : p.medkits, 0, 5);
  p.flares = clamp(Math.floor(Number.isFinite(save.flares) ? save.flares! : p.flares), 0, FLARE_MAX);
  if (Number.isFinite(save.lures)) p.lures = clamp(Math.floor(save.lures!), 0, LURE_MAX);
  restoreMats(p, save.mats, save.nailBat);
  if (Number.isFinite(save.downs)) p.downs = clamp(Math.floor(save.downs!), 0, 99);
  if (!p.alive && Number.isFinite(save.downT)) p.downT = clamp(save.downT!, 0, DOWN_TIME);
  if (!p.alive) p.hp = 0;
  else p.hp = Math.max(1, p.hp);
}

/** Materials come back only as small whole counts of known names. */
function restoreMats(p: PlayerState, mats: unknown, bat: unknown): void {
  if (mats && typeof mats === 'object') {
    const out: NonNullable<PlayerState['mats']> = {};
    for (const k of ['scrap', 'tape', 'cloth', 'chem', 'parts', 'nails'] as const) {
      const v = (mats as Record<string, unknown>)[k];
      if (typeof v === 'number' && Number.isFinite(v)) out[k] = clamp(Math.floor(v), 0, 12);
    }
    p.mats = out;
  }
  if (bat === true) p.nailBat = true;
}

/** Survivors come back only with known guns, sane numbers and a real leader. */
function restoreSurvivors(st: SimState, list: unknown[]): void {
  const out: NonNullable<SimState['survivors']> = [];
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    if (!num(r.x) || !num(r.y) || !num(r.hp) || r.hp <= 0) continue;
    const weapon = typeof r.weapon === 'string' && ['pistol', 'smg', 'shotgun', 'rifle'].includes(r.weapon)
      ? r.weapon as WeaponSlot['id'] : 'pistol';
    const leader = num(r.leader) && r.leader >= 0 && r.leader < st.players.length ? Math.floor(r.leader) : -1;
    const x = clamp(r.x, 20, WORLD_W - 20);
    const y = clamp(r.y, 20, WORLD_H - 20);
    out.push({
      id: st.nextId++,
      name: typeof r.name === 'string' ? r.name.slice(0, 12) : 'SURVIVOR',
      x, y, vx: 0, vy: 0, r: 14, angle: 0,
      hp: clamp(r.hp, 1, 90), maxHp: 90,
      weapon, fireCd: 0.5, leader,
      homeX: num(r.homeX) ? r.homeX : x, homeY: num(r.homeY) ? r.homeY : y,
      alive: true, walkPhase: 0, recoil: 0, invuln: 0, dodgeT: 0, dodgeDir: 0, meleeT: 0,
      arsenal: [{ id: weapon, mag: 0, reserve: 0 }], cur: 0,
      look: num(r.look) ? Math.floor(r.look) % 4 : 0
    });
  }
  st.survivors = out;
}
