import Peer, { type DataConnection } from 'peerjs';
import { sanitizeInput, type InputState } from './core';
import type { SimEvent, SimState } from './sim/types';

/* ============================================================
   online co-op — the host phone owns the simulation, the guest
   phone sends its input and draws the snapshots it gets back.
   Both phones are separate screens; neither needs a server key.
   ============================================================ */

export const ONLINE_CODE_LEN = 5;
const HOST_PREFIX = 'rotruin-';
/** A data channel queue above this is behind: another full world only adds
    latency, because the next tick carries fresher numbers anyway. */
const MAX_QUEUED_BYTES = 256 * 1024;
/** The guest never steps the sim, so its copy of the flow grid is empty. */
const EMPTY_BYTES = new Uint8Array(0);
/** snapshots between full blood lists (15 a second: one full list a second) */
const DECAL_FULL_EVERY = 15;
/** A ping every second; four silent seconds closes a link that never reported dead. */
const BEAT_MS = 1000;
const STALL_MS = 4000;
/** A link is stable once it has stayed open this long; only then reset retries. */
const STABLE_MS = 10_000;

const STUN: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];

type PeerOptions = {
  debug: number;
  config?: RTCConfiguration;
  host?: string;
  port?: number;
  path?: string;
  secure?: boolean;
  key?: string;
};

/**
 * PeerJS brokers the introduction only; game data goes phone to phone. A TURN
 * relay and a private broker are optional because the free broker has no SLA.
 */
function peerOptions(): PeerOptions {
  const env = import.meta.env;
  // With no TURN setting, leave the config out: PeerJS's own default is the
  // known-good ICE setup. A TURN build must replace it and carry the default
  // `sdpSemantics` over too.
  const opts: PeerOptions = { debug: 0 };
  const turn = (env.VITE_TURN_URL ?? '').split(',').map((s: string) => s.trim()).filter(Boolean);
  if (turn.length > 0 && env.VITE_TURN_USER && env.VITE_TURN_PASS) {
    const config = {
      iceServers: [...STUN, { urls: turn, username: env.VITE_TURN_USER, credential: env.VITE_TURN_PASS }],
      sdpSemantics: 'unified-plan'
    };
    opts.config = config as unknown as RTCConfiguration;
  }
  if (env.VITE_PEER_HOST) {
    opts.host = env.VITE_PEER_HOST;
    opts.port = Number(env.VITE_PEER_PORT) || 443;
    opts.path = env.VITE_PEER_PATH || '/';
    opts.secure = env.VITE_PEER_SECURE !== '0';
    if (env.VITE_PEER_KEY) opts.key = env.VITE_PEER_KEY;
  }
  return opts;
}

/** Keep a room code to the five characters the lobby accepts. */
export function normalizeCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, ONLINE_CODE_LEN);
}

/** A short code that is easy to read over the table and type on a phone. */
export function makeRoomCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(ONLINE_CODE_LEN);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  let code = '';
  for (const b of bytes) code += alphabet[b % alphabet.length];
  return code;
}

function hostId(code: string): string {
  return HOST_PREFIX + normalizeCode(code);
}

function errText(err: { type?: string }, fallback: string): string {
  switch (err.type) {
    case 'unavailable-id': return 'That room code is already in use. Go back and host again.';
    case 'peer-unavailable': return 'No live room has that code. Check the code and try again.';
    case 'network':
    case 'server-error':
    case 'socket-error':
    case 'socket-closed':
      return 'The link service is unreachable. Check both phones have internet.';
    case 'browser-incompatible':
      return 'This browser cannot make a direct phone link.';
    default: return fallback;
  }
}

/* ---------------- messages ---------------- */

export type HostMessage =
  | { t: 'start'; seed: number; st: SimState }
  | { t: 'state'; st: SimState; events: SimEvent[] }
  | { t: 'pause'; on: boolean }
  | { t: 'away'; on: boolean }
  | { t: 'ping' };

export type GuestMessage =
  | { t: 'input'; input: InputState }
  | { t: 'perk'; id: string }
  | { t: 'craft'; id: string }
  | { t: 'pause'; on: boolean }
  | { t: 'elevator' }
  | { t: 'floor'; floor: number }
  | { t: 'retry' }
  | { t: 'away'; on: boolean }
  | { t: 'ping' };

export interface HostCallbacks {
  /** the guest phone has finished the direct link */
  onReady: () => void;
  onInput: (input: InputState) => void;
  onPerk: (id: string) => void;
  /** the guest made something at its craft bench */
  onCraft: (id: string) => void;
  /** the guest is at the lift and wants to pick a floor */
  onElevator: () => void;
  onFloor: (floor: number) => void;
  onRetry: () => void;
  onPauseRequest: (on: boolean) => void;
  onDisconnect: () => void;
  onError: (message: string) => void;
}

export interface GuestCallbacks {
  onConnected: () => void;
  /** a live link closed and the guest is trying the same room code again */
  onReconnecting?: () => void;
  onStart: (state: SimState) => void;
  onState: (state: SimState, events: SimEvent[]) => void;
  onPause: (on: boolean) => void;
  onDisconnect: () => void;
  onError: (message: string) => void;
}

/** The guest draws but never steps, so the AI flow grid is host-only, and the
    seeded blood is rebuilt on the guest from the seed. */
/** How far from the guest's survivor the host still sends moving things. It
    covers a landscape phone screen with room to spare and the minimap's
    1500 px enemy range; zombies further out only matter to the host. */
export const INTEREST_R = 1800;

export function hostSnapshot(st: SimState): SimState {
  const base = { ...st, flow: EMPTY_BYTES, flow2: undefined, decals: st.decals.slice(st.ambient ?? 0) };
  const g = st.players[1];
  // a dead guest watches the host, so it gets the whole picture; one who is
  // only down still looks out from where they fell
  if (!g || (!g.alive && !((g.downT ?? 0) > 0))) return base;
  const r2 = INTEREST_R * INTEREST_R;
  const near = (x: number, y: number): boolean => (x - g.x) * (x - g.x) + (y - g.y) * (y - g.y) < r2;
  return {
    ...base,
    // bosses always travel: the guest's boss bar and warnings follow them
    enemies: st.enemies.filter((e) => e.boss || near(e.x, e.y)),
    projectiles: st.projectiles.filter((q) => near(q.x, q.y)),
    grenades: st.grenades.filter((q) => near(q.x, q.y)),
    clouds: st.clouds.filter((q) => near(q.x, q.y))
  };
}

/* ---------------- wire packing ----------------
   A late-game snapshot carries ~150 enemies, and binary serialisation writes
   every key name of every object: more than half of each enemy was its own
   field names. Lists whose objects all share one key set travel as columns
   (the keys once, then a row of values per object). Everything else is sent
   untouched. The guest unpacks before anything reads the state. */

interface Packed { __cols: string[]; rows: unknown[][] }
/** A list whose objects come in a few shapes: one column block per shape,
    with each row's place in the original list. */
interface Grouped { __groups: { cols: string[]; idx: number[]; rows: unknown[][] }[]; n: number }
const PACK_MIN = 3;

function sameKeys(list: unknown[]): string[] | null {
  if (list.length < PACK_MIN) return null;
  const first = list[0];
  if (!first || typeof first !== 'object' || Array.isArray(first)) return null;
  const keys = Object.keys(first);
  for (let i = 1; i < list.length; i++) {
    const o = list[i];
    if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
    const k = Object.keys(o);
    if (k.length !== keys.length) return null;
    for (let j = 0; j < keys.length; j++) if (k[j] !== keys[j]) return null;
  }
  return keys;
}

function groupKeys(list: unknown[]): Grouped | null {
  if (list.length < PACK_MIN) return null;
  const groups = new Map<string, { cols: string[]; idx: number[]; rows: unknown[][] }>();
  for (let i = 0; i < list.length; i++) {
    const o = list[i];
    if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
    const cols = Object.keys(o);
    const sig = cols.join('\u0001');
    let g = groups.get(sig);
    if (!g) {
      if (groups.size >= 6) return null;
      g = { cols, idx: [], rows: [] };
      groups.set(sig, g);
    }
    g.idx.push(i);
    g.rows.push(cols.map((c) => (o as Record<string, unknown>)[c]));
  }
  return { __groups: [...groups.values()], n: list.length };
}

/** The snapshot as it goes on the wire. */
export function packSnapshot(st: SimState): Record<string, unknown> {
  const out: Record<string, unknown> = { __packed: 1 };
  for (const [key, value] of Object.entries(st)) {
    if (Array.isArray(value)) {
      const cols = sameKeys(value);
      if (cols) {
        const rows = value.map((o) => cols.map((c) => (o as Record<string, unknown>)[c]));
        out[key] = { __cols: cols, rows } satisfies Packed;
        continue;
      }
      const grouped = groupKeys(value);
      if (grouped) {
        out[key] = grouped;
        continue;
      }
    }
    out[key] = value;
  }
  return out;
}

/** Host side of the blood stream. Blood is paint: the whole list goes once
    a second (and after any world change), and in between only the marks the
    guest has not had yet. A dropped full send is simply retried next time. */
export class DecalSender {
  private base: Set<object> | null = null;
  private seed = -1;
  private tick = 0;

  wire(snap: SimState): { wire: Record<string, unknown>; full: boolean; snap: SimState } {
    const full = !this.base || this.seed !== snap.seed || this.tick + 1 >= DECAL_FULL_EVERY;
    if (full) return { wire: packSnapshot(snap), full, snap };
    const base = this.base!;
    const wire = packSnapshot({ ...snap, decals: snap.decals.filter((d) => !base.has(d)) });
    wire.decalTail = 1;
    return { wire, full, snap };
  }

  /** The message went out: a full send becomes the new base. */
  sent(out: { full: boolean; snap: SimState }): void {
    if (out.full) {
      this.base = new Set(out.snap.decals);
      this.seed = out.snap.seed;
      this.tick = 0;
    } else {
      this.tick++;
    }
  }

  reset(): void {
    this.base = null;
  }
}

/** Guest side: keep the last full list and add each tail to it. */
export class DecalReceiver {
  private base: SimState['decals'] = [];

  read(raw: unknown): SimState {
    const tail = !!(raw as Record<string, unknown> | null)?.decalTail;
    const st = unpackSnapshot(raw);
    delete (st as unknown as Record<string, unknown>).decalTail;
    if (tail) {
      const all = this.base.concat(st.decals ?? []);
      st.decals = all.length > 321 ? all.slice(all.length - 321) : all;
    } else {
      this.base = st.decals ?? [];
    }
    return st;
  }
}

/** Back from the wire. A snapshot from an older host passes through as is. */
export function unpackSnapshot(raw: unknown): SimState {
  if (!raw || typeof raw !== 'object' || !(raw as Record<string, unknown>).__packed) return raw as SimState;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (key === '__packed') continue;
    const g = value as Grouped | null;
    if (g && typeof g === 'object' && Array.isArray(g.__groups) && typeof g.n === 'number') {
      const list: unknown[] = new Array(g.n);
      for (const grp of g.__groups) {
        for (let r = 0; r < grp.rows.length; r++) {
          const o: Record<string, unknown> = {};
          for (let i = 0; i < grp.cols.length; i++) o[grp.cols[i]] = grp.rows[r][i];
          list[grp.idx[r]] = o;
        }
      }
      out[key] = list;
      continue;
    }
    const p = value as Packed | null;
    if (p && typeof p === 'object' && Array.isArray(p.__cols) && Array.isArray(p.rows)) {
      out[key] = p.rows.map((row) => {
        const o: Record<string, unknown> = {};
        for (let i = 0; i < p.__cols.length; i++) o[p.__cols[i]] = row[i];
        return o;
      });
      continue;
    }
    out[key] = value;
  }
  return out as unknown as SimState;
}

/* ---------------- host phone ---------------- */

export class OnlineHost {
  readonly code: string;
  private peer: Peer;
  private conn: DataConnection | null = null;
  private opened = false;
  private lastRecv = 0;
  private beatT: ReturnType<typeof setInterval> | null = null;
  private selfAway = false;
  private peerAway = false;

  private decals = new DecalSender();

  constructor(code: string, private cb: HostCallbacks) {
    this.code = normalizeCode(code);
    this.peer = new Peer(hostId(this.code), peerOptions());
    this.peer.on('connection', (conn) => this.accept(conn));
    this.peer.on('error', (err) => this.cb.onError(errText(err, 'Could not open the room.')));
    this.peer.on('disconnected', () => {
      try { this.peer.reconnect(); } catch { /* the error path reports it */ }
    });
  }

  get connected(): boolean {
    return !!this.conn && this.opened;
  }

  private accept(conn: DataConnection): void {
    if (this.conn) {
      // a half-dead link may still be in the slot; a live one keeps it
      if (this.conn.open) {
        try { conn.close(); } catch { /* already gone */ }
        return;
      }
      try { this.conn.close(); } catch { /* already gone */ }
      this.stopBeat();
      this.conn = null;
      this.opened = false;
    }
    this.conn = conn;
    conn.on('open', () => {
      if (this.conn !== conn) return;
      this.opened = true;
      this.peerAway = false;
      this.startBeat();
      if (this.selfAway) this.send({ t: 'away', on: true });
      this.cb.onReady();
    });
    conn.on('data', (raw) => {
      if (this.conn !== conn) return;
      this.lastRecv = performance.now();
      this.message(raw);
    });
    conn.on('close', () => {
      if (this.conn !== conn) return;
      this.stopBeat();
      this.opened = false;
      this.conn = null;
      this.cb.onDisconnect();
    });
    conn.on('error', (err) => {
      if (this.conn !== conn) return;
      this.cb.onError(errText(err as { type?: string }, 'The guest link failed.'));
      this.fail();
    });
  }

  private message(raw: unknown): void {
    if (!raw || typeof raw !== 'object') return;
    const m = raw as Partial<GuestMessage>;
    if (m.t === 'away' && typeof m.on === 'boolean') {
      this.peerAway = m.on;
      if (!m.on) this.lastRecv = performance.now();
    } else if (m.t === 'input') {
      const input = sanitizeInput(m.input);
      if (input) this.cb.onInput(input);
    }
    else if (m.t === 'perk' && typeof m.id === 'string') this.cb.onPerk(m.id);
    else if (m.t === 'craft' && typeof m.id === 'string') this.cb.onCraft(m.id);
    else if (m.t === 'pause' && typeof m.on === 'boolean') this.cb.onPauseRequest(m.on);
    else if (m.t === 'elevator') this.cb.onElevator();
    else if (m.t === 'floor' && typeof m.floor === 'number' && Number.isFinite(m.floor)) this.cb.onFloor(Math.floor(m.floor));
    else if (m.t === 'retry') this.cb.onRetry();
  }

  /** Tell the partner when this page is hidden, so it waits instead of dropping. */
  setAway(on: boolean): void {
    if (this.selfAway === on) return;
    this.selfAway = on;
    if (!on) this.lastRecv = performance.now();
    this.send({ t: 'away', on });
  }

  /** Tell the guest that the run exists and send the first full state. */
  start(seed: number, st: SimState): boolean {
    this.decals.reset();
    return this.send({ t: 'start', seed, st: packSnapshot(hostSnapshot(st)) as unknown as SimState });
  }

  /** The host owns the only simulation; this is the guest's whole view. */
  /** True when the snapshot went out; a dropped one leaves the events with
      the caller, so they ride on the next snapshot instead of vanishing. */
  sendState(st: SimState, events: SimEvent[]): boolean {
    const conn = this.conn;
    if (!conn || !this.opened) return false;
    // drop a frame rather than queue seconds of stale worlds on a slow link
    const dc = conn.dataChannel;
    if (dc && dc.bufferedAmount > MAX_QUEUED_BYTES) return false;
    const out = this.decals.wire(hostSnapshot(st));
    const ok = this.send({ t: 'state', st: out.wire as unknown as SimState, events });
    if (ok) this.decals.sent(out);
    return ok;
  }

  sendPause(on: boolean): void {
    this.send({ t: 'pause', on });
  }

  destroy(): void {
    this.stopBeat();
    try { this.conn?.close(); } catch { /* already gone */ }
    try { this.peer.destroy(); } catch { /* already gone */ }
    this.conn = null;
    this.opened = false;
  }

  /** A dead link can stay half-open on a sleeping phone; a ping finds it. */
  private startBeat(): void {
    this.stopBeat();
    this.lastRecv = performance.now();
    this.beatT = setInterval(() => {
      if (!this.opened || !this.conn || this.selfAway || this.peerAway) return;
      if (performance.now() - this.lastRecv > STALL_MS) {
        this.fail();
        return;
      }
      try { this.conn.send({ t: 'ping' }); } catch { /* close/fail reports it */ }
    }, BEAT_MS);
  }

  private stopBeat(): void {
    if (this.beatT !== null) clearInterval(this.beatT);
    this.beatT = null;
  }

  private fail(): void {
    this.stopBeat();
    const conn = this.conn;
    this.opened = false;
    this.conn = null;
    try { conn?.close(); } catch { /* already gone */ }
    this.cb.onDisconnect();
  }

  private send(m: HostMessage): boolean {
    if (!this.conn || !this.opened) return false;
    try {
      this.conn.send(m);
      return true;
    } catch {
      this.cb.onError('The phone link dropped a message.');
      this.fail();
      return false;
    }
  }
}

/* ---------------- guest phone ---------------- */

export class OnlineGuest {
  private decals = new DecalReceiver();
  private peer: Peer;
  private conn: DataConnection | null = null;
  private opened = false;
  private destroyed = false;
  private tries = 0;
  private everOpened = false;
  private noticed = false;
  private lastRecv = 0;
  private openedAt = 0;
  private selfAway = false;
  private peerAway = false;
  private retryT: ReturnType<typeof setTimeout> | null = null;
  private attemptT: ReturnType<typeof setTimeout> | null = null;
  private beatT: ReturnType<typeof setInterval> | null = null;
  private readonly code: string;

  constructor(code: string, private cb: GuestCallbacks) {
    this.code = normalizeCode(code);
    this.peer = new Peer(peerOptions());
    this.peer.on('open', () => {
      this.tries = 0;
      this.connect();
    });
    this.peer.on('error', (err) => {
      const type = (err as { type?: string }).type;
      if (type !== 'peer-unavailable') {
        this.cb.onError(errText(err, 'Could not join the room.'));
        return;
      }
      // PeerJS leaves the pending connection open for this error, so the
      // attempt has to be closed here or the retry chain never advances
      if (!this.everOpened) this.cb.onError(errText(err, 'Could not join the room.'));
      const conn = this.conn;
      if (!conn) {
        if (this.retryT === null) this.retry();
        return;
      }
      this.opened = false;
      this.conn = null;
      if (this.attemptT !== null) clearTimeout(this.attemptT);
      this.attemptT = null;
      this.stopBeat();
      try { conn.close(); } catch { /* already gone */ }
      this.retry();
    });
    this.peer.on('disconnected', () => {
      try { this.peer.reconnect(); } catch { /* the error path reports it */ }
    });
  }

  private connect(): void {
    if (this.destroyed || this.conn) return;
    // binary packs the whole state and splits it into 16 KB chunks on its
    // own; the JSON channel rejects anything over one chunk
    let conn: DataConnection;
    try {
      conn = this.peer.connect(hostId(this.code), { reliable: true, serialization: 'binary' });
    } catch {
      this.retry();
      return;
    }
    this.conn = conn;
    if (this.attemptT !== null) clearTimeout(this.attemptT);
    // a slow mobile handshake must finish before the next try
    this.attemptT = setTimeout(() => {
      this.attemptT = null;
      if (this.conn !== conn) return;
      this.opened = false;
      this.conn = null;
      this.stopBeat();
      try { conn.close(); } catch { /* already gone */ }
      this.retry();
    }, 5000);
    conn.on('open', () => {
      if (this.conn !== conn) return;
      if (this.attemptT !== null) clearTimeout(this.attemptT);
      this.attemptT = null;
      this.opened = true;
      this.everOpened = true;
      this.noticed = false;
      this.openedAt = performance.now();
      this.peerAway = false;
      this.startBeat();
      if (this.selfAway) this.send({ t: 'away', on: true });
      this.cb.onConnected();
    });
    conn.on('data', (raw) => {
      if (this.conn !== conn) return;
      this.lastRecv = performance.now();
      this.message(raw);
    });
    conn.on('close', () => {
      if (this.conn !== conn) return;
      if (this.attemptT !== null) clearTimeout(this.attemptT);
      this.attemptT = null;
      this.stopBeat();
      this.opened = false;
      this.conn = null;
      this.retry();
    });
    conn.on('error', (err) => {
      if (this.conn !== conn) return;
      this.cb.onError(errText(err as { type?: string }, 'The host link failed.'));
      if (this.attemptT !== null) clearTimeout(this.attemptT);
      this.attemptT = null;
      this.stopBeat();
      this.opened = false;
      this.conn = null;
      try { conn.close(); } catch { /* already gone */ }
      this.retry();
    });
  }

  /** A dead link can stay half-open on a sleeping phone; a ping finds it. */
  private startBeat(): void {
    this.stopBeat();
    this.lastRecv = performance.now();
    this.beatT = setInterval(() => {
      if (!this.opened || !this.conn || this.selfAway || this.peerAway) return;
      if (performance.now() - this.lastRecv > STALL_MS) {
        const conn = this.conn;
        this.opened = false;
        this.conn = null;
        this.stopBeat();
        try { conn.close(); } catch { /* already gone */ }
        this.retry();
        return;
      }
      try { this.conn.send({ t: 'ping' }); } catch { /* close/error reports it */ }
    }, BEAT_MS);
  }

  private stopBeat(): void {
    if (this.beatT !== null) clearInterval(this.beatT);
    this.beatT = null;
  }

  /** A closed link gets six tries at the same room before it gives up. */
  private retry(): void {
    if (this.destroyed || this.retryT !== null) return;
    this.stopBeat();
    // a link that stayed up resets the budget; a link that flaps does not
    if (this.openedAt > 0 && performance.now() - this.openedAt >= STABLE_MS) {
      this.tries = 0;
      this.openedAt = 0;
    }
    if (this.tries >= 6) {
      this.cb.onDisconnect();
      return;
    }
    this.tries++;
    // one notice per drop, not one per attempt; an initial bad code has no
    // lost link to announce
    if (this.everOpened && !this.noticed) {
      this.noticed = true;
      this.cb.onReconnecting?.();
    }
    this.retryT = setTimeout(() => {
      this.retryT = null;
      if (this.destroyed) return;
      if (!this.peer.open) {
        try { this.peer.reconnect(); } catch { /* the next try reports it */ }
      }
      this.connect();
    }, Math.min(400 * 2 ** (this.tries - 1), 5000));
  }

  private message(raw: unknown): void {
    if (!raw || typeof raw !== 'object') return;
    const m = raw as Partial<HostMessage>;
    if (m.t === 'away' && typeof m.on === 'boolean') {
      this.peerAway = m.on;
      if (!m.on) this.lastRecv = performance.now();
    } else if (m.t === 'start' && m.st) {
      this.cb.onStart(this.decals.read(m.st));
    } else if (m.t === 'state' && m.st) {
      this.cb.onState(this.decals.read(m.st), m.events ?? []);
    }
    else if (m.t === 'pause' && typeof m.on === 'boolean') this.cb.onPause(m.on);
  }

  /** Tell the partner when this page is hidden, so it waits instead of dropping. */
  setAway(on: boolean): void {
    if (this.selfAway === on) return;
    this.selfAway = on;
    if (!on) this.lastRecv = performance.now();
    this.send({ t: 'away', on });
  }

  sendInput(input: InputState): void {
    // Stale input is worthless: the host applies the next message anyway. Drop
    // it instead of growing a queue the host will read seconds late.
    const dc = this.conn?.dataChannel;
    if (dc && dc.bufferedAmount > MAX_QUEUED_BYTES) return;
    this.send({ t: 'input', input });
  }

  sendCraft(id: string): void {
    this.send({ t: 'craft', id });
  }

  sendPerk(id: string): void {
    this.send({ t: 'perk', id });
  }

  requestPause(on: boolean): void {
    this.send({ t: 'pause', on });
  }

  requestRetry(): void {
    this.send({ t: 'retry' });
  }

  requestElevator(): void {
    this.send({ t: 'elevator' });
  }

  sendFloor(floor: number): void {
    this.send({ t: 'floor', floor });
  }

  destroy(): void {
    this.destroyed = true;
    this.stopBeat();
    if (this.retryT !== null) clearTimeout(this.retryT);
    this.retryT = null;
    if (this.attemptT !== null) clearTimeout(this.attemptT);
    this.attemptT = null;
    try { this.conn?.close(); } catch { /* already gone */ }
    try { this.peer.destroy(); } catch { /* already gone */ }
    this.conn = null;
    this.opened = false;
  }

  private send(m: GuestMessage): boolean {
    if (!this.conn || !this.opened) return false;
    try {
      this.conn.send(m);
      return true;
    } catch {
      this.cb.onError('The phone link dropped a message.');
      this.stopBeat();
      this.opened = false;
      const conn = this.conn;
      this.conn = null;
      try { conn?.close(); } catch { /* already gone */ }
      this.retry();
      return false;
    }
  }
}
