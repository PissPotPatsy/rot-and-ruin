import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createState, createWalkinState, getWorld, WORLD_CACHE } from '../src/sim/state';
import { walkinSeed } from '../src/sim/walkin';
import {
  auditHospitalLabels, checkRoomLabels, mergeRoomLabels, roomLabelSelfTest,
  type RoomLabelAudit
} from './roomLabels';
import { Game } from '../src/main';
import { AudioBus } from '../src/audio';
import type { SimState, World } from '../src/sim/types';

export { checkRoomLabels, roomLabelSelfTest };
export type { RoomLabelAudit };

/** Seeds already used for the optimization before/after proof. */
export const GENERATION_SEEDS = [60606, 424242, 9090] as const;
/** Generous enough for a slow CI runner, still far below the old ~2.9s build. */
export const GENERATION_BUDGET_MS = 1500;
/** Cold street builds per seed; the gate uses the fastest to reject scheduler noise. */
export const GENERATION_COLD_RUNS = 5;
/** Seeds swept for room labels beyond the golden set; matches the interior audit. */
export const LABEL_SWEEP_SEEDS = [7, 2026, 1337, 1678387664, 11, 22, 33, 44] as const;
/** Hospital bases whose floors join the room-label audit. */
export const LABEL_HOSPITAL_BASES = [727272, 1337, 2024, 987654, 838383] as const;

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function packWorld(world: World): unknown {
  return {
    w: world.w,
    h: world.h,
    seed: world.seed,
    rects: world.rects,
    circles: world.circles,
    props: world.props,
    labels: world.labels,
    lamps: world.lamps,
    wallMarks: world.wallMarks,
    triggers: world.triggers,
    walkin: world.walkin,
    doors: world.doors,
    solid: Array.from(world.solid)
  };
}

function packState(st: SimState): unknown {
  return {
    seed: st.seed,
    players: st.players,
    enemies: st.enemies,
    decals: st.decals,
    crates: st.crates,
    pickups: st.pickups,
    ambient: st.ambient,
    wave: st.wave,
    time: st.time
  };
}

export interface GenerationDigest {
  /** One full-content SHA-256 per street or upper world. */
  worlds: Record<string, string>;
  /** Number of upper floors represented. */
  uppers: number;
  /** Fastest wall-clock milliseconds of the cold street builds for each seed. */
  streetMs: number[];
  /** Fastest cold street builds plus every upper floor build in this run. */
  buildMs: number[];
  /** Room-name label audit over every floor in the representative set. */
  labels: RoomLabelAudit;
}

/** Build the fixed representative set from a cold cache and hash all content. */
export function generationDigest(): GenerationDigest {
  WORLD_CACHE.clear();
  const worlds: Record<string, string> = {};
  const streetMs: number[] = [];
  const buildMs: number[] = [];
  let uppers = 0;
  const labels: RoomLabelAudit = { checked: 0, floors: 0, problems: 0, issues: [] };
  const mergeLabels = (a: RoomLabelAudit): void => mergeRoomLabels(labels, a);

  for (const seed of GENERATION_SEEDS) {
    // A single wall-clock sample on a shared runner ranged from 536 to 1838ms
    // for the same build. Take the fastest of five cold-cache builds: every
    // sample still rebuilds from an empty world cache, but a busy scheduler
    // sample cannot fail the gate. A real regression slows all five samples.
    let street: World | null = null;
    const samples: number[] = [];
    for (let run = 0; run < GENERATION_COLD_RUNS; run++) {
      WORLD_CACHE.clear();
      const t0 = performance.now();
      const built = getWorld(seed);
      const ms = performance.now() - t0;
      samples.push(ms);
      if (run === 0) street = built;
    }
    if (!street) throw new Error('generation produced no street world');
    // Keep the digest world in cache so its upper floors reuse the same source.
    WORLD_CACHE.set(seed, street);
    samples.sort((a, b) => a - b);
    const fastestStreetMs = samples[0];
    streetMs.push(fastestStreetMs);
    buildMs.push(fastestStreetMs);
    mergeLabels(checkRoomLabels(street, `street:${seed}`));
    const streetState = createState(seed, 2);
    worlds[`street:${seed}`] = hash({
      world: packWorld(street),
      state: packState(streetState)
    });

    for (const building of street.rects) {
      if (!building.interior || building.floors !== 2 || building.walkinId === undefined) continue;
      uppers++;
      const upperSeed = walkinSeed(seed, building.walkinId, 1);
      const upperT0 = performance.now();
      const upper = getWorld(upperSeed);
      buildMs.push(performance.now() - upperT0);
      mergeLabels(checkRoomLabels(upper, `upper:${seed}:${building.walkinId}`));
      const upperState = createWalkinState(upperSeed, [], []);
      // The upper floor is populated when the player arrives, not by the world
      // builder. Use the real Game population pass so enemies and crates are
      // part of the baseline, not an empty placeholder state.
      const upperGame = Game.headless(new AudioBus(), upperState, upper, {
        players: 2, local: 0, online: null
      }) as unknown as { populateWalkin(st: SimState): void };
      upperGame.populateWalkin(upperState);
      worlds[`upper:${seed}:${building.walkinId}`] = hash({
        world: packWorld(upper),
        state: packState(upperState)
      });
    }
  }

  // Extra street and upper floors from the wider seed sweep: a label bug on
  // a narrow room should not hide outside the three golden seeds.
  for (const seed of LABEL_SWEEP_SEEDS) {
    WORLD_CACHE.clear();
    const street = getWorld(seed);
    mergeLabels(checkRoomLabels(street, `street:${seed}`));
    for (const building of street.rects) {
      if (!building.interior || building.floors !== 2 || building.walkinId === undefined) continue;
      WORLD_CACHE.clear();
      WORLD_CACHE.set(seed, street);
      const upper = getWorld(walkinSeed(seed, building.walkinId, 1));
      mergeLabels(checkRoomLabels(upper, `upper:${seed}:${building.walkinId}`));
    }
  }

  // Hospital floors are not part of the hashed street/upper set, but their
  // room names must pass the same label check on every floor.
  auditHospitalLabels(labels, LABEL_HOSPITAL_BASES, getWorld);

  return { worlds, uppers, streetMs, buildMs, labels };
}

export interface GenerationCheckResult {
  ok: boolean;
  reason?: string;
  worlds: number;
  uppers: number;
  maxStreetMs: number;
  maxBuildMs: number;
  budgetMs: number;
  coldRuns: number;
  /** Room-name labels checked across every audited floor. */
  labels: number;
  labelFloors: number;
}

/** Compare the fixed worlds with the committed golden file and enforce the
    cold-build budget. The digest includes layout, furnishing, gore, lights,
    stair triggers and spawned enemies. */
export function checkGeneration(
  goldenPath = 'scripts/generation-golden.json'
): GenerationCheckResult {
  let golden: { worlds?: Record<string, string> } | null = null;
  try {
    golden = JSON.parse(readFileSync(goldenPath, 'utf8')) as { worlds?: Record<string, string> };
  } catch {
    golden = null;
  }
  // The maintainer flag may create a missing fixture too: a clean checkout
  // that deleted the generated golden must be able to rebuild it.
  const update = process.env.ROT_UPDATE_GOLDEN === '1';
  if (!golden && !update) {
    return { ok: false, reason: 'golden file missing or invalid', worlds: 0, uppers: 0, maxStreetMs: 0, maxBuildMs: 0, budgetMs: GENERATION_BUDGET_MS, coldRuns: GENERATION_COLD_RUNS, labels: 0, labelFloors: 0 };
  }
  if (golden && !golden.worlds && !update) {
    return { ok: false, reason: 'golden file has no worlds', worlds: 0, uppers: 0, maxStreetMs: 0, maxBuildMs: 0, budgetMs: GENERATION_BUDGET_MS, coldRuns: GENERATION_COLD_RUNS, labels: 0, labelFloors: 0 };
  }
  const selfTest = roomLabelSelfTest();
  if (selfTest) {
    return {
      ok: false,
      reason: `room label check self-test failed: ${selfTest}`,
      worlds: 0, uppers: 0, maxStreetMs: 0, maxBuildMs: 0,
      budgetMs: GENERATION_BUDGET_MS, coldRuns: GENERATION_COLD_RUNS,
      labels: 0, labelFloors: 0
    };
  }
  const actual = generationDigest();
  // An intended content change (a label anchor, a stairwell rug) needs a
  // snapshot refresh. Only an explicit maintainer flag may write the fixture;
  // the normal run still fails on any digest drift.
  if (update) {
    golden = {
      worlds: actual.worlds
    };
    writeFileSync(goldenPath, JSON.stringify({
      version: 1,
      budgetMs: GENERATION_BUDGET_MS,
      seeds: [...GENERATION_SEEDS],
      worlds: actual.worlds
    }, null, 2) + '\n');
  }
  const expected = golden?.worlds ?? {};
  const keys = Object.keys(actual.worlds).sort();
  const expectedKeys = Object.keys(expected).sort();
  const maxStreetMs = Math.max(...actual.streetMs);
  const maxBuildMs = Math.max(...actual.buildMs);
  const base = {
    worlds: keys.length,
    uppers: actual.uppers,
    maxStreetMs,
    maxBuildMs,
    budgetMs: GENERATION_BUDGET_MS,
    coldRuns: GENERATION_COLD_RUNS,
    labels: actual.labels.checked,
    labelFloors: actual.labels.floors
  };
  if (actual.labels.problems > 0) {
    return {
      ...base,
      ok: false,
      reason: `${actual.labels.problems} room label problem(s): ${actual.labels.issues.slice(0, 3).join('; ')}`
    };
  }
  if (keys.join('|') !== expectedKeys.join('|')) {
    return { ...base, ok: false, reason: `world set changed: ${keys.length} vs ${expectedKeys.length}` };
  }
  for (const key of keys) {
    if (actual.worlds[key] !== expected[key]) {
      return { ...base, ok: false, reason: `content digest changed: ${key}` };
    }
  }
  if (maxBuildMs > GENERATION_BUDGET_MS) {
    return { ...base, ok: false, reason: `cold build ${maxBuildMs.toFixed(1)}ms exceeds ${GENERATION_BUDGET_MS}ms` };
  }
  return { ...base, ok: true };
}
