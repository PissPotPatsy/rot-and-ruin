/* Batch interior audit for seed 424242. Two batches cover every enterable
   street building in the town: the commercial/civic row first, then the clinic
   and all five houses. Each building is checked for room programs, role
   furniture, furniture overlaps, walls, every doorway (front and inner) and
   both jambs, a real walk from the street through the front door to all free
   floor in every room, ambient gore only in prior gore rooms, and a fresh kill
   in every room that leaves blood and a body only there and does not strand
   the player. Every building gets one main-room, one back-room and one
   fresh-gore still rendered by the shipped renderer at 1440x900. */

import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_SETTINGS, type Settings } from '../src/core';
import { PLAYER_R, STEP } from '../src/sim/config';
import { createState, getWorld } from '../src/sim/state';
import { walkinSeed } from '../src/sim/walkin';
import { killEnemy } from '../src/sim/act';
import { spawnEnemy } from '../src/sim/spawn';
import { INTERIOR_FURNITURE } from '../src/sim/furniture';
import { blocked } from '../src/sim/world';
import { Renderer } from '../src/render/renderer';
import { makeCanvas } from './headless';
import type { SimState, World, WorldRect } from '../src/sim/types';
import { cornersOf, framesOverlap, insideRect, isRotated, localSize, trigOf } from '../src/sim/geom';

const SEED = 424242;
const W = 1440;
const H = 900;
const settings: Settings = { ...DEFAULT_SETTINGS, quality: 'high', sound: false, volume: 0 };

type Shape = { x: number; y: number; w: number; h: number; angle?: number; rw?: number; rh?: number; rotCos?: number; rotSin?: number };
type RoomBox = Shape & { name: string; kind: string };

const GORE_PROPS = new Set(['body', 'crawler', 'bones', 'guts', 'bloodstain', 'drag', 'bodybag']);

/** Independent minimum pieces for each room role used by these six buildings. */
const BATCH_MIN: Record<string, [string, number][]> = {
  entry: [['table', 1], ['cabinet', 1], ['plant', 1], ['bin', 1]],
  living: [['sofa', 1], ['tv', 1], ['table', 1], ['chair', 1], ['bin', 1]],
  kitchen: [['counter', 1], ['stove', 1], ['fridge', 1], ['sink', 1], ['table', 1], ['chair', 1], ['cabinet', 1], ['bin', 1], ['plant', 1]],
  bedroom: [['bed', 1], ['wardrobe', 1], ['desk', 1], ['chair', 1], ['cabinet', 1], ['bin', 1]],
  waiting: [['bench', 1], ['sofa', 1], ['plant', 1]],
  exam: [['gurney', 1], ['desk', 1], ['chair', 1], ['cabinet', 1]],
  treatment: [['gurney', 1], ['cabinet', 1], ['sink', 1], ['iv', 1], ['chair', 1]],
  reception: [['desk', 1], ['chair', 1], ['bench', 1], ['plant', 1]],
  office: [['desk', 1], ['chair', 1], ['cabinet', 1], ['shelf', 1], ['bin', 1], ['plant', 1]],
  meeting: [['table', 1], ['chair', 2], ['cabinet', 1]],
  storage: [['shelf', 2], ['locker', 1], ['crate', 1]],
  stock: [['shelf', 2], ['locker', 1], ['crate', 1]],
  stairwell: [['bench', 1], ['cabinet', 1], ['plant', 1], ['bin', 1], ['shelf', 1], ['chair', 1]],
  bath: [['bathtub', 1], ['toilet', 1], ['sink', 1], ['cabinet', 1], ['shelf', 1], ['bin', 1], ['chair', 1], ['plant', 1]],
  shop: [['counter', 1], ['shelf', 2], ['fridge', 1], ['cabinet', 1]],
  break: [['table', 1], ['chair', 2], ['fridge', 1], ['counter', 1], ['bin', 1], ['plant', 1], ['shelf', 1], ['tv', 1], ['cabinet', 1]],
  diner: [['counter', 1], ['table', 1], ['chair', 1], ['bin', 1]],
  prep: [['counter', 1], ['stove', 1], ['fridge', 1], ['sink', 1]],
  warehouse: [['shelf', 2], ['locker', 1], ['crate', 2]]
};

const BATCH_TOTAL: Record<string, number> = {
  entry: 12, living: 12, kitchen: 9, bedroom: 6, waiting: 14, exam: 14, treatment: 14,
  reception: 14, office: 16, meeting: 14, storage: 14, stock: 14, stairwell: 6,
  bath: 8, shop: 18, break: 15, diner: 14, prep: 11, warehouse: 15
};

const BASE_ROOMS: Record<string, string[]> = {
  house: ['entry', 'living', 'kitchen', 'bedroom', 'bedroom', 'bath'],
  clinic: ['waiting', 'exam', 'exam', 'treatment', 'break', 'bath'],
  shop: ['shop', 'stock', 'break', 'bath'],
  office: ['reception', 'office', 'meeting', 'storage', 'break', 'bath'],
  diner: ['diner', 'prep', 'stock', 'bath'],
  warehouse: ['warehouse', 'storage', 'office', 'break', 'bath']
};

const HALL_ROLE: Record<string, string> = {
  house: 'entry', clinic: 'waiting', shop: 'shop', office: 'reception',
  diner: 'diner', warehouse: 'warehouse'
};

interface Target {
  name: string;
  use: string;
  x: number;
  y: number;
  out: string;
  backOut?: string;
  goreOut?: string;
  publicStyle: string;
  backStyle: string;
}

const BATCH1_TARGETS: Target[] = [
  { name: 'Diner', use: 'diner', x: 3980, y: 4650, out: 'shots/interior-diner.png', publicStyle: 'diner', backStyle: 'prep', goreOut: 'shots/interior-diner-gore.png' },
  { name: 'General Store', use: 'shop', x: 2900, y: 5080, out: 'shots/interior-general-store.png', publicStyle: 'shop', backStyle: 'stock', goreOut: 'shots/interior-general-store-gore.png' },
  { name: 'Supermarket', use: 'shop', x: 4600, y: 4650, out: 'shots/interior-supermarket.png', publicStyle: 'shop', backStyle: 'stock', goreOut: 'shots/interior-supermarket-gore.png' },
  { name: 'Town Hall', use: 'office', x: 4000, y: 2920, out: 'shots/interior-town-hall.png', publicStyle: 'reception', backStyle: 'office', goreOut: 'shots/interior-town-hall-gore.png' },
  { name: 'Fire Dept', use: 'warehouse', x: 2800, y: 1800, out: 'shots/interior-fire-dept.png', publicStyle: 'warehouse', backStyle: 'storage', goreOut: 'shots/interior-fire-dept-gore.png' },
  { name: 'Car Wash', use: 'shop', x: 3990, y: 5400, out: 'shots/interior-car-wash.png', publicStyle: 'shop', backStyle: 'stock', goreOut: 'shots/interior-car-wash-gore.png' }
];

const BATCH2_TARGETS: Target[] = [
  { name: 'Clinic', use: 'clinic', x: 2329, y: 3000, out: 'shots/interior2-clinic.png', backOut: 'shots/interior2-clinic-back.png', goreOut: 'shots/interior2-clinic-gore.png', publicStyle: 'waiting', backStyle: 'exam' },
  { name: 'House North-West', use: 'house', x: 940, y: 1680, out: 'shots/interior2-house-nw.png', backOut: 'shots/interior2-house-nw-back.png', goreOut: 'shots/interior2-house-nw-gore.png', publicStyle: 'living', backStyle: 'kitchen' },
  { name: 'House South-West', use: 'house', x: 1848, y: 6065, out: 'shots/interior2-house-sw.png', backOut: 'shots/interior2-house-sw-back.png', goreOut: 'shots/interior2-house-sw-gore.png', publicStyle: 'living', backStyle: 'kitchen' },
  { name: 'House East', use: 'house', x: 6015, y: 1197, out: 'shots/interior2-house-east.png', backOut: 'shots/interior2-house-east-back.png', goreOut: 'shots/interior2-house-east-gore.png', publicStyle: 'living', backStyle: 'kitchen' },
  { name: 'House Central', use: 'house', x: 3980, y: 2300, out: 'shots/interior2-house-central.png', backOut: 'shots/interior2-house-central-back.png', goreOut: 'shots/interior2-house-central-gore.png', publicStyle: 'living', backStyle: 'kitchen' },
  { name: 'House South', use: 'house', x: 5000, y: 6100, out: 'shots/interior2-house-south.png', backOut: 'shots/interior2-house-south-back.png', goreOut: 'shots/interior2-house-south-gore.png', publicStyle: 'living', backStyle: 'kitchen' }
];

function overlaps(a: Shape, b: Shape, pad = 0): boolean {
  return framesOverlap(a, b, pad);
}

function inside(a: Shape, b: Shape, tol = 0): boolean {
  if (!isRotated(a) && !isRotated(b)) {
    return a.x >= b.x - tol && a.y >= b.y - tol && a.x + a.w <= b.x + b.w + tol && a.y + a.h <= b.y + b.h + tol;
  }
  // every corner of a must sit inside b's turned local frame
  const { c, s } = trigOf(b);
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  const bs = localSize(b);
  const hw = bs.w / 2 + tol;
  const hh = bs.h / 2 + tol;
  for (const p of cornersOf(a)) {
    const dx = p.x - cx;
    const dy = p.y - cy;
    const lx = dx * c + dy * s;
    const ly = -dx * s + dy * c;
    if (Math.abs(lx) > hw || Math.abs(ly) > hh) return false;
  }
  return true;
}

function centreIn(q: WorldRect, room: RoomBox): boolean {
  const x = q.x + q.w / 2;
  const y = q.y + q.h / 2;
  if (isRotated(room)) return insideRect(room, x, y, 0.001);
  return x > room.x && x < room.x + room.w && y > room.y && y < room.y + room.h;
}

function roomAt(rooms: RoomBox[], x: number, y: number): RoomBox | undefined {
  return rooms.find((r) => isRotated(r)
    ? insideRect(r, x, y, 0.0001)
    : (x > r.x && x < r.x + r.w && y > r.y && y < r.y + r.h));
}

function piecesIn(world: World, room: RoomBox): WorldRect[] {
  return world.rects.filter((q) => INTERIOR_FURNITURE.has(q.kind) && centreIn(q, room));
}

function goreIn(world: World, room: RoomBox): string[] {
  return world.props.filter((p) => GORE_PROPS.has(p.kind) &&
    (isRotated(room)
      ? insideRect(room, p.x, p.y, 0.0001)
      : (p.x > room.x && p.x < room.x + room.w && p.y > room.y && p.y < room.y + room.h)))
    .map((p) => p.kind);
}

function clearPoint(
  world: World, room: RoomBox, reach?: (x: number, y: number) => boolean
): { x: number; y: number } | null {
  let best: { x: number; y: number } | null = null;
  let bestD = Infinity;
  if (isRotated(room)) {
    const lw = room.rw!, lh = room.rh!;
    const { c, s } = trigOf(room);
    const cx = room.x + room.w / 2;
    const cy = room.y + room.h / 2;
    const pad = Math.min(48, Math.max(14, Math.min(lw, lh) * 0.24));
    const step = 12;
    for (let ly = -lh / 2 + pad; ly <= lh / 2 - pad; ly += step) {
      for (let lx = -lw / 2 + pad; lx <= lw / 2 - pad; lx += step) {
        const x = cx + lx * c - ly * s;
        const y = cy + lx * s + ly * c;
        if (blocked(world, x, y, PLAYER_R)) continue;
        if (reach && !reach(x, y)) continue;
        const d = lx * lx + ly * ly;
        if (d < bestD) { bestD = d; best = { x, y }; }
      }
    }
    return best;
  }
  const pad = Math.min(48, Math.max(14, Math.min(room.w, room.h) * 0.24));
  const step = 12;
  const cx = room.x + room.w / 2;
  const cy = room.y + room.h / 2;
  for (let y = room.y + pad; y <= room.y + room.h - pad; y += step) {
    for (let x = room.x + pad; x <= room.x + room.w - pad; x += step) {
      if (blocked(world, x, y, PLAYER_R)) continue;
      if (reach && !reach(x, y)) continue;
      const d = (x - cx) * (x - cx) + (y - cy) * (y - cy);
      if (d < bestD) { bestD = d; best = { x, y }; }
    }
  }
  return best;
}

function standPoint(world: World, room: RoomBox, towardX: number, towardY: number): { x: number; y: number } | null {
  let best: { x: number; y: number } | null = null;
  let bestD = Infinity;
  if (isRotated(room)) {
    const lw = room.rw!, lh = room.rh!;
    const { c, s } = trigOf(room);
    const cx = room.x + room.w / 2;
    const cy = room.y + room.h / 2;
    const pad = Math.min(40, Math.max(14, Math.min(lw, lh) * 0.18));
    for (let ly = -lh / 2 + pad; ly <= lh / 2 - pad; ly += 8) {
      for (let lx = -lw / 2 + pad; lx <= lw / 2 - pad; lx += 8) {
        const x = cx + lx * c - ly * s;
        const y = cy + lx * s + ly * c;
        if (blocked(world, x, y, PLAYER_R)) continue;
        const d = (x - towardX) * (x - towardX) + (y - towardY) * (y - towardY);
        if (d < bestD) { bestD = d; best = { x, y }; }
      }
    }
    return best;
  }
  const pad = Math.min(40, Math.max(14, Math.min(room.w, room.h) * 0.18));
  for (let y = room.y + pad; y <= room.y + room.h - pad; y += 8) {
    for (let x = room.x + pad; x <= room.x + room.w - pad; x += 8) {
      if (blocked(world, x, y, PLAYER_R)) continue;
      const d = (x - towardX) * (x - towardX) + (y - towardY) * (y - towardY);
      if (d < bestD) { bestD = d; best = { x, y }; }
    }
  }
  return best;
}

function doorLane(d: Shape): Shape {
  // Clear the whole opening and both jambs, matching the generator. For a
  // turned door the lane is built in the door's local frame and turned with it.
  const ang = d.angle ?? 0;
  if ((ang !== 0 && d.rw !== undefined && d.rh !== undefined) || isRotated(d)) {
    const lw = d.rw ?? d.w;
    const lh = d.rh ?? d.h;
    const horiz = lw > lh;
    const laneW = horiz ? lw : lw + 96;
    const laneH = horiz ? lh + 96 : lh;
    const cx = d.x + d.w / 2;
    const cy = d.y + d.h / 2;
    const c = Math.cos(ang);
    const sn = Math.sin(ang);
    const aw = Math.abs(laneW * c) + Math.abs(laneH * sn);
    const ah = Math.abs(laneW * sn) + Math.abs(laneH * c);
    return { x: cx - aw / 2, y: cy - ah / 2, w: aw, h: ah, angle: ang, rw: laneW, rh: laneH, rotCos: c, rotSin: sn };
  }
  return d.w > d.h
    ? { x: d.x, y: d.y - 48, w: d.w, h: d.h + 96 }
    : { x: d.x - 48, y: d.y, w: d.w + 96, h: d.h };
}

function inRoom(room: RoomBox, x: number, y: number): boolean {
  return isRotated(room)
    ? insideRect(room, x, y, 0.0001)
    : (x > room.x && x < room.x + room.w && y > room.y && y < room.y + room.h);
}

function decalsIn(st: SimState, room: RoomBox): number {
  return st.decals.filter((d) => inRoom(room, d.x, d.y)).length;
}

function remainsIn(st: SimState, room: RoomBox): number {
  return st.remains.filter((r) => inRoom(room, r.x, r.y)).length;
}

type DoorRect = Shape & { side?: number };

/**
 * Every doorway must cut its wall cleanly, open into the rooms on both sides
 * over the whole opening and both jambs, and the front door must open fully
 * into the expected public hall. All inner doors must join the hall to a room,
 * and every room must have one. Every vector is derived in the door's local
 * frame and turned by its yaw, so rotated doors get the same full-span proof.
 */
function checkDoorways(
  world: World, rooms: RoomBox[], doorsHere: DoorRect[], fd: DoorRect,
  fail: (scope: string, detail: string) => void, scope: string
): RoomBox | null {
  if (!fd || (fd.side !== 0 && fd.side !== 1 && fd.side !== 2 && fd.side !== 3)) {
    fail(scope, 'front door has no inward direction');
    return null;
  }
  const fa = fd.angle ?? 0;
  const fc = Math.cos(fa);
  const fs = Math.sin(fa);
  const fux = fd.side === 1 ? -1 : fd.side === 3 ? 1 : 0;
  const fuy = fd.side === 0 ? 1 : fd.side === 2 ? -1 : 0;
  const inX = fux * fc - fuy * fs;
  const inY = fux * fs + fuy * fc;
  const flw = fd.rw ?? fd.w;
  const flh = fd.rh ?? fd.h;
  const frontHoriz = flw > flh;
  const frontAlongX = frontHoriz ? fc : -fs;
  const frontAlongY = frontHoriz ? fs : fc;
  const frontHalf = (frontHoriz ? flw : flh) / 2 - 8;
  const fx = fd.x + fd.w / 2;
  const fy = fd.y + fd.h / 2;
  let doorRoom: RoomBox | null = null;
  for (const k of [-1, 0, 1]) {
    const px = fx + frontAlongX * k * frontHalf;
    const py = fy + frontAlongY * k * frontHalf;
    if (blocked(world, px, py, 1)) {
      fail(scope, `front door opening is closed by a wall/furniture at ${px | 0},${py | 0}`);
    }
  }
  for (const depth of [24, 40]) {
    for (const k of [-1, 0, 1]) {
      const px = fx + inX * depth + frontAlongX * k * frontHalf;
      const py = fy + inY * depth + frontAlongY * k * frontHalf;
      const room = roomAt(rooms, px, py);
      if (k === 0 && depth === 24) doorRoom = room ?? null;
      if (!room) {
        fail(scope, `front door ${k === 0 ? 'center' : 'jamb'} at depth ${depth} lands outside every room`);
      } else if (room !== rooms[0]) {
        fail(scope, `front door ${k === 0 ? 'center' : 'jamb'} lands in ${room.kind}, not the ${rooms[0].kind} hall`);
      }
      if (blocked(world, px, py, PLAYER_R)) {
        fail(scope, `front door ${k === 0 ? 'center' : 'jamb'} at depth ${depth} is not walkable`);
      }
    }
  }

  const inner = doorsHere.filter((d) => !(d.x === fd.x && d.y === fd.y && d.w === fd.w && d.h === fd.h));
  const connected = new Set<RoomBox>();
  for (const d of inner) {
    const ang = d.angle ?? 0;
    const c = Math.cos(ang);
    const sn = Math.sin(ang);
    const lw = d.rw ?? d.w;
    const lh = d.rh ?? d.h;
    const horiz = lw > lh;
    const span = horiz ? lw : lh;
    const half = span / 2 - 8;
    const cx = d.x + d.w / 2;
    const cy = d.y + d.h / 2;
    const axisX = horiz ? c : -sn;
    const axisY = horiz ? sn : c;
    const nX = horiz ? -sn : c;
    const nY = horiz ? c : sn;
    const label = `inner door ${cx | 0},${cy | 0}`;
    for (const k of [-1, 0, 1]) {
      const px = cx + axisX * k * half;
      const py = cy + axisY * k * half;
      if (blocked(world, px, py, 1)) {
        fail(scope, `${label} opening is closed by a wall/furniture at ${px | 0},${py | 0}`);
      }
    }
    const sides: (RoomBox | undefined)[] = [];
    for (const side of [-1, 1]) {
      let sideRoom: RoomBox | undefined;
      for (const depth of [24, 40]) {
        for (const k of [-1, 0, 1]) {
          const px = cx + nX * side * depth + axisX * k * half;
          const py = cy + nY * side * depth + axisY * k * half;
          const room = roomAt(rooms, px, py);
          if (!room) {
            fail(scope, `${label} side ${side > 0 ? 'A' : 'B'} at depth ${depth} lands outside every room`);
            continue;
          }
          if (!sideRoom) sideRoom = room;
          else if (sideRoom !== room) {
            fail(scope, `${label} spans ${sideRoom.kind} and ${room.kind} on the same side`);
          }
          if (blocked(world, px, py, PLAYER_R)) {
            fail(scope, `${label} side ${side > 0 ? 'A' : 'B'} at depth ${depth} is not walkable`);
          }
        }
      }
      sides.push(sideRoom);
    }
    const a = sides[0];
    const c2 = sides[1];
    if (!a || !c2) {
      fail(scope, `${label} does not open into two rooms`);
    } else if (a === c2) {
      fail(scope, `${label} opens into ${a.kind} on both sides`);
    } else if (a === rooms[0] && c2 !== rooms[0]) {
      connected.add(c2);
    } else if (c2 === rooms[0] && a !== rooms[0]) {
      connected.add(a);
    } else {
      fail(scope, `${label} joins ${a.kind} and ${c2.kind} without the ${rooms[0].kind} hall`);
    }
  }
  for (let i = 1; i < rooms.length; i++) {
    if (!connected.has(rooms[i])) {
      fail(scope, `${rooms[i].kind} at ${rooms[i].x | 0},${rooms[i].y | 0} has no inner doorway from the ${rooms[0].kind} hall`);
    }
  }
  return doorRoom;
}

/**
 * Pick a real street point: sampled on a street centreline/lane (never rail or
 * path), outside every building and clear for the player body. The flood then
 * starts there and must pass through the actual front opening into every room.
 */
function streetStart(world: World, d: { x: number; y: number; w: number; h: number }): { x: number; y: number } | null {
  const dcx = d.x + d.w / 2;
  const dcy = d.y + d.h / 2;
  let best: { x: number; y: number } | null = null;
  let bestD = Infinity;
  for (const road of world.roads ?? []) {
    if (road.kind === 'rail' || road.kind === 'path') continue;
    const pts = road.closed ? [...road.points, road.points[0]] : road.points;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const c = pts[i + 1];
      const dx = c.x - a.x;
      const dy = c.y - a.y;
      const len = Math.hypot(dx, dy);
      if (len < 1) continue;
      const nx = -dy / len;
      const ny = dx / len;
      const lateral = [0, -(road.w / 2 - 18), road.w / 2 - 18];
      for (let at = 0; at <= len; at += 24) {
        const t = at / len;
        const bx = a.x + dx * t;
        const by = a.y + dy * t;
        for (const off of lateral) {
          const x = Math.round(bx + nx * off);
          const y = Math.round(by + ny * off);
          if (world.rects.some((q) => q.kind === 'building' && insideRect(q, x, y))) continue;
          if (blocked(world, x, y, PLAYER_R)) continue;
          const dist = Math.hypot(x - dcx, y - dcy);
          if (dist < bestD) {
            bestD = dist;
            best = { x, y };
          }
        }
      }
    }
  }
  return best;
}

/**
 * Walking flood from a real street point to the front door and into every room.
 * A 1px grid carries the real PLAYER_R; every 4px floor probe point must be in
 * the reached component, with no percentage allowance, so a furniture split
 * or stranded bay cannot pass.
 */
function canWalkFromDoor(world: World, b: WorldRect, rooms: RoomBox[]): {
  ok: boolean; missing: string[]; ratios: number[]; start: string | null;
  reaches: (x: number, y: number) => boolean;
} {
  const d = b.door;
  const never = (): boolean => false;
  if (!d) return { ok: false, missing: ['no front door'], ratios: [], start: null, reaches: never };
  const fa = d.angle ?? 0;
  const fc = Math.cos(fa);
  const fs = Math.sin(fa);
  const fux = d.side === 1 ? -1 : d.side === 3 ? 1 : 0;
  const fuy = d.side === 0 ? 1 : d.side === 2 ? -1 : 0;
  const inX = fux * fc - fuy * fs;
  const inY = fux * fs + fuy * fc;
  const dcx = d.x + d.w / 2;
  const dcy = d.y + d.h / 2;
  const start = streetStart(world, d);
  if (!start) {
    return { ok: false, missing: ['no walkable point on a real street near the front door'], ratios: rooms.map(() => 0), start: null, reaches: never };
  }
  // 1px cells match the engine's continuous collision closely enough to see a
  // narrow-but-real 28px squeeze; cells use the real PLAYER_R (13px). Cover the
  // street point as well as the building so the flood cannot start inside a
  // neighbouring building or a pocket beside the pavement.
  const step = 1;
  const margin = 52;
  const x0 = Math.min(b.x - margin, start.x - 8);
  const y0 = Math.min(b.y - margin, start.y - 8);
  const x1 = Math.max(b.x + b.w + margin, start.x + 8);
  const y1 = Math.max(b.y + b.h + margin, start.y + 8);
  const cols = Math.max(1, Math.ceil((x1 - x0) / step));
  const rows = Math.max(1, Math.ceil((y1 - y0) / step));
  const free = (cx: number, cy: number): boolean => {
    if (cx < 0 || cy < 0 || cx >= cols || cy >= rows) return false;
    return !blocked(world, x0 + cx * step, y0 + cy * step, PLAYER_R);
  };
  const seen = new Uint8Array(cols * rows);
  const queue = new Int32Array(cols * rows);
  let head = 0;
  let tail = 0;
  const sCx = Math.round((start.x - x0) / step);
  const sCy = Math.round((start.y - y0) / step);
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      const cx = sCx + dx;
      const cy = sCy + dy;
      if (!free(cx, cy)) continue;
      const idx = cy * cols + cx;
      if (seen[idx]) continue;
      seen[idx] = 1;
      queue[tail++] = idx;
    }
  }
  while (head < tail) {
    const idx = queue[head++];
    const cx = idx % cols;
    const cy = (idx / cols) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (!free(nx, ny)) continue;
      const ni = ny * cols + nx;
      if (seen[ni]) continue;
      seen[ni] = 1;
      queue[tail++] = ni;
    }
  }
  const nearSeen = (px: number, py: number): boolean => {
    const cx = Math.round((px - x0) / step);
    const cy = Math.round((py - y0) / step);
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
        if (seen[ny * cols + nx]) return true;
      }
    }
    return false;
  };
  const missing: string[] = [];
  const ratios: number[] = [];
  if (tail === 0) missing.push('street point is not on the floor grid');
  const thresholdX = dcx + inX * 28;
  const thresholdY = dcy + inY * 28;
  if (!nearSeen(thresholdX, thresholdY)) missing.push('front threshold');
  for (const room of rooms) {
    let freeCells = 0;
    let seenCells = 0;
    let seenNearCentre = false;
    const sampleMissed: string[] = [];
    const centreRadius = Math.min(48, Math.max(24, Math.min(room.w, room.h) * 0.25));
    const cx0 = room.x + room.w / 2;
    const cy0 = room.y + room.h / 2;
    let cxMin = Math.max(0, Math.floor((room.x + 4 - x0) / step));
    let cxMax = Math.min(cols - 1, Math.ceil((room.x + room.w - 4 - x0) / step));
    let cyMin = Math.max(0, Math.floor((room.y + 4 - y0) / step));
    let cyMax = Math.min(rows - 1, Math.ceil((room.y + room.h - 4 - y0) / step));
    const insideRoomCell = (cx: number, cy: number): boolean => {
      const px = x0 + cx * step;
      const py = y0 + cy * step;
      if (isRotated(room)) {
        const { c, s } = trigOf(room);
        const dx = px - (room.x + room.w / 2);
        const dy = py - (room.y + room.h / 2);
        return Math.abs(dx * c + dy * s) < room.rw! / 2 - 4 &&
          Math.abs(-dx * s + dy * c) < room.rh! / 2 - 4;
      }
      return px > room.x + 4 && px < room.x + room.w - 4 &&
        py > room.y + 4 && py < room.y + room.h - 4;
    };
    // Probe standable floor every 4px on the 1px flood grid. Any free probe
    // outside the street-reached component fails: there is no percentage
    // allowance, so a furniture-run bay or split room cannot pass. The 4px
    // probe ignores only sub-player pixel slivers between round geometry.
    const probe = 4;
    for (let cy = cyMin; cy <= cyMax; cy += probe) {
      for (let cx = cxMin; cx <= cxMax; cx += probe) {
        if (!insideRoomCell(cx, cy) || !free(cx, cy)) continue;
        freeCells++;
        if (!seen[cy * cols + cx]) {
          if (sampleMissed.length < 3) sampleMissed.push(`${x0 + cx * step},${y0 + cy * step}`);
          continue;
        }
        seenCells++;
        if (Math.hypot(x0 + cx * step - cx0, y0 + cy * step - cy0) <= centreRadius) {
          seenNearCentre = true;
        }
      }
    }
    const ratio = freeCells > 0 ? seenCells / freeCells : 1;
    ratios.push(ratio);
    if (freeCells > 0 && !seenNearCentre) {
      missing.push(`${room.kind}: no reachable floor near the room centre`);
    }
    const unreachable = freeCells - seenCells;
    if (unreachable > 0) {
      missing.push(`${room.kind}: ${unreachable}/${freeCells} sampled floor points unreachable at ${sampleMissed.join(' ')}`);
    }
  }
  const reaches = (px: number, py: number): boolean => {
    const cx = Math.round((px - x0) / step);
    const cy = Math.round((py - y0) / step);
    if (cx < 0 || cy < 0 || cx >= cols || cy >= rows) return false;
    return seen[cy * cols + cx] === 1;
  };
  return {
    ok: missing.length === 0 && tail > 0,
    missing, ratios, start: `${start.x},${start.y}`,
    reaches
  };
}

function findTarget(world: World, target: Target): WorldRect | null {
  return world.rects.find((q) => q.kind === 'building' && q.interior && q.use === target.use &&
    Math.abs(q.x - target.x) < 8 && Math.abs(q.y - target.y) < 8) ?? null;
}

function renderStill(
  renderer: Renderer,
  canvas: unknown,
  st: SimState,
  world: World,
  point: { x: number; y: number },
  out: string
): number {
  const p = st.players[0];
  p.x = point.x;
  p.y = point.y;
  p.angle = 0;
  p.hp = 1000;
  st.events.length = 0;
  renderer.resize();
  renderer.camX = p.x + 70;
  renderer.camY = p.y;
  for (let i = 0; i < 4; i++) renderer.render(st, world, p, settings, STEP, STEP);
  // shots/ is ignored by git, so a fresh checkout (CI) does not have it yet
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, (canvas as { toBuffer: (m: string) => Buffer }).toBuffer('image/png'));
  return renderer.zoom;
}

function runBatch(targets: Target[], batch: string): boolean {
  const world = getWorld(SEED);
  const canvas = makeCanvas(W, H);
  const renderer = new Renderer(canvas as unknown as HTMLCanvasElement);
  const failures: string[] = [];
  const fail = (scope: string, detail: string): void => { failures.push(`${scope}: ${detail}`); };
  const cases: Record<string, unknown>[] = [];
  const goreShots: Record<string, unknown>[] = [];

  for (const target of targets) {
    const b = findTarget(world, target);
    if (!b || !b.rooms || !b.door) {
      fail(target.name, `building not found or has no rooms/door at ${target.x},${target.y}`);
      continue;
    }
    const rooms: RoomBox[] = b.rooms.map((r) => ({
      name: r.style, kind: r.style, x: r.x, y: r.y, w: r.w, h: r.h,
      angle: r.angle, rw: r.rw, rh: r.rh,
      rotCos: r.angle ? Math.cos(r.angle) : undefined, rotSin: r.angle ? Math.sin(r.angle) : undefined
    }));
    const expected = rooms.some((r) => r.kind === 'stairwell')
      ? [...(BASE_ROOMS[target.use] ?? []), 'stairwell']
      : (BASE_ROOMS[target.use] ?? []);
    const gotSorted = rooms.map((r) => r.kind).sort().join('|');
    const expSorted = expected.slice().sort().join('|');
    if (gotSorted !== expSorted) fail(target.name, `rooms ${gotSorted} != expected ${expSorted}`);
    const hallRole = HALL_ROLE[target.use];
    if (!rooms[0] || rooms[0].kind !== hallRole) {
      fail(target.name, `first room is ${rooms[0]?.kind ?? 'missing'}, expected public hall ${hallRole}`);
    }

    const fd = b.door;
    const doorsHere: DoorRect[] = (world.doors ?? []).filter((d) => {
      const cx = d.x + d.w / 2;
      const cy = d.y + d.h / 2;
      return cx > b.x - 16 && cx < b.x + b.w + 16 && cy > b.y - 16 && cy < b.y + b.h + 16 &&
        overlaps(d, b, 24);
    });
    if (!doorsHere.some((d) => d.x === fd.x && d.y === fd.y && d.w === fd.w && d.h === fd.h)) {
      doorsHere.push(fd);
    }
    const doorRoom = checkDoorways(world, rooms, doorsHere, fd, fail, target.name);
    if (!doorRoom || doorRoom !== rooms[0]) {
      fail(target.name, `front door center ${(fd.x + fd.w / 2) | 0},${(fd.y + fd.h / 2) | 0} opens into ${doorRoom?.kind ?? 'no room'} instead of hall ${rooms[0]?.kind}`);
    }
    const lanes = doorsHere.map(doorLane);
    const roomInfo: Record<string, unknown>[] = [];
    let totalPieces = 0;

    for (const room of rooms) {
      const pieces = piecesIn(world, room);
      totalPieces += pieces.length;
      const kinds: Record<string, number> = {};
      for (const q of pieces) kinds[q.kind] = (kinds[q.kind] ?? 0) + 1;
      for (const [kind, count] of BATCH_MIN[room.kind] ?? []) {
        if ((kinds[kind] ?? 0) < count) fail(target.name, `${room.kind}: missing ${kind} ${kinds[kind] ?? 0}/${count}`);
      }
      const total = BATCH_TOTAL[room.kind] ?? 3;
      if (pieces.length < total) fail(target.name, `${room.kind}: only ${pieces.length} pieces, need ${total}`);
      for (const q of pieces) {
        if (!inside(q, room, 0.75)) fail(target.name, `${room.kind}: ${q.kind} at ${q.x | 0},${q.y | 0} is outside the room`);
        if (world.rects.some((w) => w.kind === 'wall' && overlaps(q, w, 0))) {
          fail(target.name, `${room.kind}: ${q.kind} is inside a wall`);
        }
        if (lanes.some((lane) => overlaps(q, lane, 0))) {
          fail(target.name, `${room.kind}: ${q.kind} blocks a doorway lane`);
        }
      }
      for (let i = 0; i < pieces.length; i++) {
        for (let j = i + 1; j < pieces.length; j++) {
          if (overlaps(pieces[i], pieces[j], 0)) {
            fail(target.name, `${room.kind}: ${pieces[i].kind} overlaps ${pieces[j].kind}`);
          }
        }
      }
      const gore = goreIn(world, room);
      roomInfo.push({
        style: room.kind,
        rect: `${Math.round(room.x)},${Math.round(room.y)},${Math.round(room.w)}x${Math.round(room.h)}`,
        pieces: pieces.length, kinds, gore: gore.length, goreKinds: [...new Set(gore)].sort(),
        doorRoom: room === doorRoom, clear: !!clearPoint(world, room), floorReach: null
      });
    }

    // Prior gore must sit inside a room, never in a wall or outside the rooms.
    for (const p of world.props) {
      if (!GORE_PROPS.has(p.kind)) continue;
      if (!insideRect(b, p.x, p.y)) continue;
      if (!roomAt(rooms, p.x, p.y)) {
        fail(target.name, `prior gore ${p.kind} at ${p.x | 0},${p.y | 0} lies outside every room`);
      }
    }

    const walk = canWalkFromDoor(world, b, rooms);
    if (!walk.ok) fail(target.name, `walk from street door failed: ${walk.missing.join('; ')}`);
    for (let i = 0; i < roomInfo.length; i++) {
      roomInfo[i].floorReach = walk.ratios[i] === undefined ? null : Math.round(walk.ratios[i] * 1000) / 10;
    }

    // Ambient half: a room with no prior gore prop must have no ambient blood
    // marks; marks in a wall/outside the rooms are also wrong.
    const st = createState(SEED, 1);
    for (const room of rooms) {
      const gore = goreIn(world, room);
      const marks = decalsIn(st, room);
      if (gore.length === 0 && marks > 0) {
        fail(target.name, `${room.kind}: clean room has ${marks} ambient blood marks`);
      }
    }
    const outsideMarks = st.decals.filter((d) => insideRect(b, d.x, d.y) &&
      !roomAt(rooms, d.x, d.y)).length;
    if (outsideMarks > 0) fail(target.name, `${outsideMarks} ambient blood marks lie outside every room`);

    // Fresh kill in every room: blood and body must land only in that room,
    // and the player must still be able to stand and walk out.
    const killRows: Record<string, unknown>[] = [];
    for (const room of rooms) {
      const pt = clearPoint(world, room, walk.reaches);
      if (!pt) {
        fail(target.name, `${room.kind}: no reachable clear floor for a kill`);
        continue;
      }
      const beforeDecals = rooms.map((r) => decalsIn(st, r));
      const beforeRemains = rooms.map((r) => remainsIn(st, r));
      const e = spawnEnemy(st, 'shambler', pt.x, pt.y);
      killEnemy(st, e, 0);
      const idx = rooms.indexOf(room);
      const afterDecals = rooms.map((r) => decalsIn(st, r));
      const afterRemains = rooms.map((r) => remainsIn(st, r));
      if (afterDecals[idx] <= beforeDecals[idx]) fail(target.name, `${room.kind}: fresh kill left no blood`);
      if (afterRemains[idx] <= beforeRemains[idx]) fail(target.name, `${room.kind}: fresh kill left no body`);
      for (let i = 0; i < rooms.length; i++) {
        if (i === idx) continue;
        if (afterDecals[i] > beforeDecals[i]) fail(target.name, `${room.kind}: blood leaked into ${rooms[i].kind}`);
        if (afterRemains[i] > beforeRemains[i]) fail(target.name, `${room.kind}: body leaked into ${rooms[i].kind}`);
      }
      const standAfter = clearPoint(world, room, walk.reaches);
      const stranded = !standAfter || blocked(world, pt.x, pt.y, PLAYER_R) || blocked(world, standAfter.x, standAfter.y, PLAYER_R);
      if (stranded) fail(target.name, `${room.kind}: fresh kill leaves no clear standing floor`);
      killRows.push({
        style: room.kind,
        blood: afterDecals[idx] - beforeDecals[idx],
        bodies: afterRemains[idx] - beforeRemains[idx],
        standingFloor: !stranded
      });
    }
    // The gore itself must not block the street-to-room walk.
    const walkAfter = canWalkFromDoor(world, b, rooms);
    if (!walkAfter.ok) fail(target.name, `fresh gore blocks the walk: ${walkAfter.missing.join('; ')}`);
    // Some room should carry the horde's prior gore site.
    if (!rooms.some((r) => goreIn(world, r).length > 0)) fail(target.name, 'no prior gore site in any room');

    const publicRoom = rooms.find((r) => r.kind === target.publicStyle) ?? rooms[0];
    const publicPt = standPoint(world, publicRoom, publicRoom.x + publicRoom.w / 2 - 70, publicRoom.y + publicRoom.h / 2);
    if (!publicPt) fail(target.name, `${publicRoom.kind}: no standing point for picture`);
    else {
      const stShot = createState(SEED, 1);
      const zoom = renderStill(renderer, canvas, stShot, world, publicPt, target.out);
      cases.push({
        out: target.out, name: target.name, use: target.use, seed: SEED, batch,
        building: `${b.x},${b.y},${b.w}x${b.h}`, floors: b.floors,
        doorRoom: doorRoom?.kind ?? null, door: `${fd.x},${fd.y},${fd.w}x${fd.h}`,
        focusRoom: publicRoom.kind, point: `${publicPt.x},${publicPt.y}`, zoom,
        walkable: walk.ok, walkStart: walk.start, totalPieces, rooms: roomInfo, killRows,
        innerDoors: doorsHere.length - 1
      });
    }

    const backRoom = rooms.find((r) => r.kind === target.backStyle) ??
      rooms.slice().sort((a, b2) => piecesIn(world, b2).length - piecesIn(world, a).length)[0];
    if (backRoom) {
      const backOut = target.backOut ?? target.out.replace(/\.png$/, `-${backRoom.kind}.png`);
      const backPt = standPoint(world, backRoom, backRoom.x + backRoom.w / 2 - 70, backRoom.y + backRoom.h / 2);
      if (!backPt) fail(target.name, `${backRoom.kind}: no standing point for back-room picture`);
      else {
        const stShot = createState(SEED, 1);
        const zoom = renderStill(renderer, canvas, stShot, world, backPt, backOut);
        cases.push({
          out: backOut, name: target.name, use: target.use, seed: SEED, batch,
          building: `${b.x},${b.y},${b.w}x${b.h}`, floors: b.floors,
          doorRoom: doorRoom?.kind ?? null, focusRoom: backRoom.kind,
          point: `${backPt.x},${backPt.y}`, zoom, walkable: walk.ok,
          totalPieces, rooms: roomInfo, killRows, innerDoors: doorsHere.length - 1
        });
      }
    }

    if (target.goreOut) {
      // Fresh-kill still: choose a clean room with a clear floor, prefer a
      // back room over the public room, kill one shambler and aim the camera
      // at the fresh body and blood.
      const cleanCandidates = rooms.slice()
        .map((r) => ({ r, pt: clearPoint(world, r, walk.reaches), gore: goreIn(world, r).length }))
        .filter((x) => x.pt && x.gore === 0)
        .sort((a, b2) => (b2.r.w * b2.r.h) - (a.r.w * a.r.h));
      const clean = cleanCandidates.find((x) => x.r !== publicRoom) ?? cleanCandidates[0];
      if (!clean || !clean.pt) {
        fail(target.name, 'no clean room for a fresh gore picture');
      } else {
        const stShot = createState(SEED, 1);
        const e = spawnEnemy(stShot, 'shambler', clean.pt.x, clean.pt.y);
        killEnemy(stShot, e, 0);
        const stand = standPoint(world, clean.r, clean.pt.x - 70, clean.pt.y) ?? clean.pt;
        const zoom = renderStill(renderer, canvas, stShot, world, stand, target.goreOut);
        goreShots.push({
          out: target.goreOut, name: target.name, seed: SEED, batch,
          room: clean.r.kind,
          roomRect: `${Math.round(clean.r.x)},${Math.round(clean.r.y)},${Math.round(clean.r.w)}x${Math.round(clean.r.h)}`,
          bodyAt: `${clean.pt.x},${clean.pt.y}`, standAt: `${stand.x},${stand.y}`,
          blood: decalsIn(stShot, clean.r), bodies: remainsIn(stShot, clean.r), zoom
        });
      }
    }
  }

  const ok = failures.length === 0;
  console.log(JSON.stringify({ batch, ok, canvas: `${W}x${H}`, seed: SEED, cases, goreShots, failures }, null, 2));
  return ok;
}

export function interiorBatch(): boolean {
  return runBatch(BATCH1_TARGETS, 'first');
}

export function interiorBatch2(): boolean {
  return runBatch(BATCH2_TARGETS, 'second');
}

/** Every home in the fixed town, not a sample: the same street-to-room flood
    and full front-door span proof. Stills are skipped so the gate can cover
    all 30 homes quickly. Every town home is single-storey by design (enforced
    by townAudit); if a two-storey home is added, the upper-room check below
    runs for it, and the all-house upper walk proof must be extended. */
export function houseWalkAudit(): boolean {
  const world = getWorld(SEED);
  const houses = world.rects.filter((q) => q.kind === 'building' && q.use === 'house' && q.interior);
  const failures: string[] = [];
  const fail = (scope: string, detail: string): void => { failures.push(`${scope}: ${detail}`); };
  if (houses.length < 30) fail('all houses', `only ${houses.length} enterable homes, density floor 30`);
  const upperExpected = ['stairwell', 'bedroom', 'bedroom', 'bath', 'office', 'storage'];
  for (const b of houses) {
    const scope = `house ${b.x | 0},${b.y | 0}`;
    if (!b.rooms || !b.door) {
      fail(scope, 'missing rooms or front door');
      continue;
    }
    const rooms: RoomBox[] = b.rooms.map((r) => ({
      name: r.style, kind: r.style, x: r.x, y: r.y, w: r.w, h: r.h,
      angle: r.angle, rw: r.rw, rh: r.rh,
      rotCos: r.angle ? Math.cos(r.angle) : undefined, rotSin: r.angle ? Math.sin(r.angle) : undefined
    }));
    const expected = rooms.some((r) => r.kind === 'stairwell')
      ? [...BASE_ROOMS.house, 'stairwell']
      : BASE_ROOMS.house;
    const gotSorted = rooms.map((r) => r.kind).sort().join('|');
    const expSorted = expected.slice().sort().join('|');
    if (gotSorted !== expSorted) fail(scope, `rooms ${gotSorted} != expected ${expSorted}`);
    if (!rooms[0] || rooms[0].kind !== 'entry') fail(scope, `first room is ${rooms[0]?.kind ?? 'missing'}, expected entry hall`);
    const fd = b.door;
    const doorsHere: DoorRect[] = (world.doors ?? []).filter((d) => {
      const cx = d.x + d.w / 2;
      const cy = d.y + d.h / 2;
      return cx > b.x - 16 && cx < b.x + b.w + 16 && cy > b.y - 16 && cy < b.y + b.h + 16 &&
        overlaps(d, b, 24);
    });
    if (!doorsHere.some((d) => d.x === fd.x && d.y === fd.y && d.w === fd.w && d.h === fd.h)) doorsHere.push(fd);
    const doorRoom = checkDoorways(world, rooms, doorsHere, fd, fail, scope);
    if (!doorRoom || doorRoom !== rooms[0]) {
      fail(scope, `front door opens into ${doorRoom?.kind ?? 'no room'} instead of entry hall`);
    }
    const walk = canWalkFromDoor(world, b, rooms);
    if (!walk.ok) fail(scope, `street-to-room walk failed: ${walk.missing.join('; ')}`);
    if (b.floors === 2) {
      const upperSeed = walkinSeed(SEED, (b as { walkinId?: number }).walkinId ?? 0, 1);
      const upper = getWorld(upperSeed);
      if (!upper.walkin) {
        fail(scope, 'two-storey house has no upper floor');
      } else {
        const upperRooms = upper.walkin.rooms.map((r) => r.kind).sort().join('|');
        if (upperRooms !== upperExpected.slice().sort().join('|')) {
          fail(scope, `upper rooms ${upperRooms} != expected ${upperExpected.slice().sort().join('|')}`);
        }
      }
    }
  }
  const ok = failures.length === 0;
  console.log(JSON.stringify({ batch: 'all-houses', ok, seed: SEED, houses: houses.length, failures }, null, 2));
  return ok;
}
