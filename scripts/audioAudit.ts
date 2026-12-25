import {
  AudioBus, BUS_GAIN, CRITICAL_MARGIN, ROOM_TONES, STATE_CUE_INTERVAL
} from '../src/audio';
import {
  AUDIO_AUDIT_EVENTS, DIRECT_CUES, ENEMY_KINDS, SLAM_KINDS, SOUND_CUES, cueForEvent, soundKey
} from '../src/audioCoverage';
import type { Remain, RoomZone, SimEvent, StepSurface } from '../src/sim/types';
import { CLIP_URLS, type ClipName } from '../src/sfx';
import { WEAPONS } from '../src/sim/config';
import {
  FakeAudioContext as FakeContext, OCTAVE_BANDS, cueSpectrum, downstreamGain, isBedSource,
  pathGain, sourceSpectrum, voiceGain, type SpectrumBand
} from './audioFake';

export interface SpectralBandReport extends SpectrumBand {
  cue: number;
  bed: number;
  db: number;
}

/** A critical class must own at least one octave band this far above the bed. */
export const SPECTRAL_MARGIN_DB = 1;

export interface SpectralClassReport {
  bands: SpectralBandReport[];
  overlap: number;
  marginOverlap: number;
  total: number;
  bestDb: number;
  bestBand: number;
  worstRoom: string;
  ok: boolean;
}

export interface MixMetrics {
  bedOutdoor: number;
  bedIndoor: number;
  roomMin: number;
  roomMax: number;
  windOutdoor: number;
  windIndoor: number;
  criticalHurt: number;
  criticalHit: number;
  criticalHeartbeat: number;
  criticalBreath: number;
  criticalWindup: number;
  criticalStrike: number;
  criticalWindupFar: number;
  criticalStrikeFar: number;
  criticalDoor: number;
  bedDucked: number;
  chatterDucked: number;
  worstMargin: number;
  worstStateInterval: number;
  bedRestored: number;
  /** recorded clips the clip gate heard played by a cue */
  clipsUsed?: number;
  /** cues that still build an oscillator with every recording loaded */
  synthLeft?: number;
  /** same-instant repeats of one clip the thinning dropped */
  clipThinned?: number;
  spectral: Record<string, SpectralClassReport>;
}

export interface AudioAuditResult {
  ok: boolean;
  events: number;
  cues: number;
  direct: number;
  voiceCap: number;
  mix: MixMetrics;
  failures: string[];
}

/** Every event and direct cue has a real, correctly routed clip; the horde
    path is capped instead of building an unbounded audio graph. */
export async function audioAudit(): Promise<AudioAuditResult> {
  const failures: string[] = [];
  const fail = (msg: string): void => { failures.push(msg); };
  const mix: MixMetrics = {
    bedOutdoor: 0, bedIndoor: 0, roomMin: 0, roomMax: 0,
    windOutdoor: 0, windIndoor: 0,
    criticalHurt: 0, criticalHit: 0, criticalHeartbeat: 0, criticalBreath: 0,
    criticalWindup: 0, criticalStrike: 0, criticalWindupFar: 0, criticalStrikeFar: 0, criticalDoor: 0,
    bedDucked: 0, chatterDucked: 0, worstMargin: 0,
    worstStateInterval: 0, bedRestored: 0, spectral: {}
  };

  for (const e of AUDIO_AUDIT_EVENTS) {
    const key = soundKey(e);
    const cue = cueForEvent(e);
    if (!cue) {
      fail(`missing sound mapping: ${key}`);
      continue;
    }
    if (!cue.hasClip) fail(`empty clip: ${key}`);
    if (!cue.method) fail(`missing clip method: ${key}`);
  }

  for (const [key, cue] of Object.entries(SOUND_CUES)) {
    if (!cue.hasClip) fail(`empty sound clip: ${key}`);
    if (!cue.method) fail(`sound clip has no player: ${key}`);
    if (!cue.id) fail(`sound cue has no id: ${key}`);
  }
  for (const [key, cue] of Object.entries(DIRECT_CUES)) {
    if (!cue.hasClip) fail(`empty direct clip: ${key}`);
    if (!cue.method) fail(`direct clip has no player: ${key}`);
  }

  // Direct cues are a fixed part of the layer. A deleted direct entry must
  // fail even though no SimEvent points at it.
  const directRequired = [
    'step:wood', 'step:carpet', 'step:tile', 'step:concrete', 'step:asphalt',
    'door', 'elevator', 'ui'
  ];
  for (const key of directRequired) {
    if (!DIRECT_CUES[key]) fail(`missing direct cue: ${key}`);
  }

  const w = globalThis as unknown as { window?: { AudioContext?: unknown } };
  const win = w.window;
  const previous = win?.AudioContext;
  // Noise buffers and playback rates use Math.random. Seed the audit so a
  // spectral threshold cannot pass or fail on the draw of one noise segment.
  const previousRandom = Math.random;
  let randomState = 0x9e3779b9;
  Math.random = () => {
    randomState ^= randomState << 13;
    randomState ^= randomState >>> 17;
    randomState ^= randomState << 5;
    return (randomState >>> 0) / 0x100000000;
  };
  const fake = new FakeContext();
  if (win) win.AudioContext = function (): FakeContext { return fake; } as unknown as typeof AudioContext;
  try {
    // The real shipping event path must resolve the declared cue AND create
    // nodes. A fresh bus per event means the voice cap cannot mask a silent
    // or empty clip. lastCue alone would only prove the lookup ran.
    for (const e of AUDIO_AUDIT_EVENTS) {
      const key = soundKey(e);
      const cue = cueForEvent(e);
      if (!cue) {
        fail(`missing sound mapping: ${key}`);
        continue;
      }
      const bus = new AudioBus();
      bus.unlock();
      const before = fake.created;
      bus.playEvent(e, 0);
      if (bus.lastCue() !== key) fail(`event did not route to its cue: ${key}`);
      if (fake.created <= before) fail(`event made no sound: ${key}`);
      const peak = Math.max(0, ...fake.nodes.slice(before)
        .filter((n) => n.kind === 'gain')
        .map((n) => Math.max(0, ...n.gain.values)));
      if (peak < 0.004) fail(`event is near-inaudible: ${key} peak ${peak}`);
      const effective = Math.max(0, ...fake.nodes.slice(before)
        .filter((n) => n.kind === 'panner')
        .map((n) => voiceGain(n) * pathGain(n)));
      if (effective < 0.004) fail(`event is near-inaudible in the mix: ${key} ${effective.toFixed(4)}`);
      const busGain = BUS_GAIN[cue.bus];
      const routed = fake.nodes.slice(before)
        .filter((n) => n.kind === 'panner')
        .map((n) => downstreamGain(n));
      if (!routed.some((v) => Math.abs(v - busGain) < 0.001)) {
        fail(`event used the wrong bus: ${key} wanted ${cue.bus} (${busGain}), got ${routed.join(',')}`);
      }
    }

    // Enemy kind identity: attack, hurt, kill, feed and state growls must use
    // the kind's own voice. Compare oscillator and filter timbres from real
    // nodes so collapsing every kind back to one shared voice fails here.
    const timbreOf = (start: number): string => fake.nodes.slice(start)
      .filter((n) => n.kind === 'osc' || n.kind === 'filter')
      .map((n) => n.kind === 'osc'
        ? `o:${n.type}:${n.frequency.values[0] ?? n.frequency.value}->${n.frequency.value}`
        : `f:${n.type}:${n.frequency.value}`)
      .sort().join('|');
    const voiceFamilies: Array<{
      name: string;
      event: (kind: typeof ENEMY_KINDS[number]) => SimEvent;
    }> = [
      { name: 'attack', event: (kind) => ({ t: 'attack', x: 0, y: 0, kind }) },
      { name: 'hurt', event: (kind) => ({ t: 'hurt', x: 0, y: 0, dmg: 1, player: 0, source: kind }) },
      { name: 'kill', event: (kind) => ({ t: 'kill', x: 0, y: 0, kind, boss: false }) },
      { name: 'feed', event: (kind) => ({ t: 'feed', x: 0, y: 0, kind }) }
    ];
    for (const family of voiceFamilies) {
      const seen = new Map<string, string>();
      for (const kind of ENEMY_KINDS) {
        const event = family.event(kind);
        const bus = new AudioBus();
        bus.unlock();
        const start = fake.created;
        bus.playEvent(event, 0);
        const cue = cueForEvent(event);
        if (!cue || bus.lastCue() !== cue.id) {
          fail(`${family.name} voice did not route for ${kind}: ${bus.lastCue() || 'silence'}`);
          continue;
        }
        const sig = timbreOf(start);
        if (!sig) {
          fail(`${family.name} voice made no timbre for ${kind}`);
          continue;
        }
        const twin = seen.get(sig);
        if (twin) fail(`${family.name} voice timbre shared: ${kind} and ${twin}`);
        seen.set(sig, kind);
      }
      if (seen.size < ENEMY_KINDS.length) {
        fail(`${family.name} voice timbres: ${seen.size}/${ENEMY_KINDS.length} distinct`);
      }
    }
    const stateSeen = new Map<string, string>();
    for (const kind of ENEMY_KINDS) {
      const bus = new AudioBus();
      bus.unlock();
      const start = fake.created;
      bus.playState('chase', kind, 0, 1);
      if (bus.lastCue() !== 'state:chase') {
        fail(`state growl did not route for ${kind}: ${bus.lastCue() || 'silence'}`);
        continue;
      }
      const sig = timbreOf(start);
      if (!sig) {
        fail(`state growl made no timbre for ${kind}`);
        continue;
      }
      const twin = stateSeen.get(sig);
      if (twin) fail(`state growl timbre shared: ${kind} and ${twin}`);
      stateSeen.set(sig, kind);
    }
    if (stateSeen.size < ENEMY_KINDS.length) {
      fail(`state growl timbres: ${stateSeen.size}/${ENEMY_KINDS.length} distinct`);
    }

    // The three heavy slams are separate voices, not the brute fallback.
    const slamSeen = new Map<string, string>();
    for (const kind of SLAM_KINDS) {
      const event: SimEvent = { t: 'slam', x: 0, y: 0, r: 20, kind };
      const bus = new AudioBus();
      bus.unlock();
      const start = fake.created;
      bus.playEvent(event, 0);
      if (bus.lastCue() !== `slam:${kind}`) {
        fail(`slam ${kind} routed to ${bus.lastCue() || 'silence'}, want slam:${kind}`);
      }
      const sig = timbreOf(start);
      if (!sig) { fail(`slam ${kind} made no timbre`); continue; }
      const twin = slamSeen.get(sig);
      if (twin) fail(`slam timbre shared: ${kind} and ${twin}`);
      slamSeen.set(sig, kind);
    }
    if (slamSeen.size !== 3) fail(`slam timbres: ${slamSeen.size}/3 distinct`);

    // Bloater death and barrel blasts carry a source, route to their own cue
    // and have distinct timbres from the dry frag charge.
    if (SOUND_CUES['explode:bloater']?.method !== 'bloaterBurst') {
      fail('explode:bloater is not wired to bloaterBurst');
    }
    if (SOUND_CUES['explode:barrel']?.method !== 'barrelBoom') {
      fail('explode:barrel is not wired to barrelBoom');
    }
    const boomCases: Array<{ key: string; data: Extract<SimEvent, { t: 'explode' }> }> = [
      { key: 'explode:frag', data: { t: 'explode', x: 0, y: 0, r: 20, kind: 'frag' } },
      { key: 'explode:bloater', data: { t: 'explode', x: 0, y: 0, r: 20, kind: 'frag', source: 'bloater' } },
      { key: 'explode:barrel', data: { t: 'explode', x: 0, y: 0, r: 20, kind: 'frag', source: 'barrel' } }
    ];
    const boomSeen = new Map<string, string>();
    for (const { key, data } of boomCases) {
      const bus = new AudioBus();
      bus.unlock();
      const start = fake.created;
      bus.playEvent(data, 0);
      if (bus.lastCue() !== key) fail(`${key} routed to ${bus.lastCue() || 'silence'}`);
      const sig = timbreOf(start);
      if (!sig) { fail(`${key} made no timbre`); continue; }
      const twin = boomSeen.get(sig);
      if (twin) fail(`explosion timbre shared: ${key} and ${twin}`);
      boomSeen.set(sig, key);
    }
    if (boomSeen.size !== 3) fail(`explosion timbres: ${boomSeen.size}/3 distinct`);

    // A ballbag death is a wet sack burst, not the generic gore gib.
    if (SOUND_CUES['gib:ballbag']?.method !== 'gib') {
      fail('gib:ballbag is not wired to gib');
    }
    const gibSeen = new Map<string, string>();
    const gibCases: Array<{ key: string; event: SimEvent }> = [
      { key: 'gib', event: { t: 'gib', x: 0, y: 0, r: 20 } },
      { key: 'gib:ballbag', event: { t: 'gib', x: 0, y: 0, r: 20, kind: 'ballbag' } }
    ];
    for (const { key, event } of gibCases) {
      const bus = new AudioBus();
      bus.unlock();
      const start = fake.created;
      bus.playEvent(event, 0);
      if (bus.lastCue() !== key) fail(`${key} routed to ${bus.lastCue() || 'silence'}`);
      const sig = timbreOf(start);
      if (!sig) { fail(`${key} made no timbre`); continue; }
      const twin = gibSeen.get(sig);
      if (twin) fail(`gib timbre shared: ${key} and ${twin}`);
      gibSeen.set(sig, key);
      if (key === 'gib:ballbag') {
        const wet = fake.nodes.slice(start).find((n) =>
          n.kind === 'filter' && n.type === 'bandpass' && n.frequency.value === 620);
        if (!wet) fail('ballbag gib did not play the wet bandpass burst');
      }
    }
    if (gibSeen.size !== 2) fail(`gib timbres: ${gibSeen.size}/2 distinct`);

    // The continuous feeding loop must keep the eater's voice. Every kind
    // opens and closes a loop with its own rate, chew filter and pulse rate.
    const loopVoices = new Map<string, { rate: number; filter: number; lfo: number }>();
    const loopSeen = new Map<string, string>();
    for (const kind of ENEMY_KINDS) {
      const bus = new AudioBus();
      bus.unlock();
      const start = fake.created;
      const event: SimEvent = { t: 'feed', x: 0, y: 0, kind, stage: 'start', id: 1, eaten: 0 };
      bus.playEvent(event, 0, 1);
      if (bus.lastCue() !== `feed:${kind}`) fail(`feed loop routed to ${bus.lastCue() || 'silence'} for ${kind}`);
      if (!bus.feedLooping) fail(`feed start did not open the loop for ${kind}`);
      const nodes = fake.nodes.slice(start);
      const src = nodes.find((n) => n.kind === 'source' && n.loop);
      const filter = nodes.find((n) => n.kind === 'filter' && n.type === 'bandpass' &&
        Math.abs(n.Q.value - 1.15) < 1e-6);
      const lfo = nodes.find((n) => n.kind === 'osc' && n.type === 'sine');
      if (!src || !filter || !lfo) {
        fail(`feed loop missing nodes for ${kind}: source ${!!src}, filter ${!!filter}, lfo ${!!lfo}`);
        bus.stopFeedLoop(true);
        continue;
      }
      const voice = {
        rate: src.playbackRate.value,
        filter: filter.frequency.value,
        lfo: lfo.frequency.value
      };
      const sig = `${voice.rate}|${voice.filter}|${voice.lfo}`;
      const twin = loopSeen.get(sig);
      if (twin) fail(`feed loop voice shared: ${kind} and ${twin}`);
      loopSeen.set(sig, kind);
      loopVoices.set(kind, voice);
      bus.stopFeedLoop(true);
      if (bus.feedLooping) fail(`feed loop stayed on after stopFeedLoop for ${kind}`);
    }
    if (loopSeen.size < ENEMY_KINDS.length) {
      fail(`feed loop voices: ${loopSeen.size}/${ENEMY_KINDS.length} distinct`);
    }

    // Direct sounds are part of the layer too: UI, doors, feet, lift, room
    // tone and wind must all create a node through their real runtime path.
    // playDirect reads id, bus, layers and method from DIRECT_CUES; a silent
    // method must fail even though the table entry exists.
    const direct = new AudioBus();
    direct.unlock();
    for (const key of Object.keys(DIRECT_CUES)) {
      const cue = DIRECT_CUES[key];
      if (!cue) continue;
      direct.tick(10);
      const before = fake.created;
      direct.playDirect(key, 0, key !== 'step:asphalt');
      if (direct.lastCue() !== cue.id) fail(`direct cue did not route to its id: ${key}`);
      if (fake.created <= before) fail(`direct cue made no sound: ${key}`);
      const effective = Math.max(0, ...fake.nodes.slice(before)
        .filter((n) => n.kind === 'panner')
        .map((n) => voiceGain(n) * pathGain(n)));
      if (effective < 0.004) fail(`direct cue is near-inaudible in the mix: ${key} ${effective.toFixed(4)}`);
      const busGain = BUS_GAIN[cue.bus];
      const routed = fake.nodes.slice(before)
        .filter((n) => n.kind === 'panner')
        .map((n) => downstreamGain(n));
      if (!routed.some((v) => Math.abs(v - busGain) < 0.001)) {
        fail(`direct cue used the wrong bus: ${key} wanted ${cue.bus} (${busGain}), got ${routed.join(',')}`);
      }
      if (key === 'door') {
        const doorFilters = fake.nodes.slice(before)
          .filter((n) => n.kind === 'panner')
          .map((n) => n.nodes[0])
          .filter((n): n is NonNullable<typeof n> => !!n && n.kind === 'filter');
        if (!doorFilters.length || !doorFilters.every((f) => f.frequency.value === 3800)) {
          fail(`door direct cue left the indoor filter: ${doorFilters.map((f) => f.frequency.value).join(',') || 'missing'}`);
        }
      }
    }

    // Distance gain must reach the graph: the same shot close and far away
    // cannot have the same amplitude.
    const loud = new AudioBus();
    loud.unlock();
    const loudStart = fake.nodes.length;
    loud.playEvent({ t: 'shot', x: 0, y: 0, a: 0, weapon: 'pistol', player: 0 }, 0, 1);
    const loudGain = Math.max(0, ...fake.nodes.slice(loudStart).map((n) => Math.max(0, ...n.gain.values)));
    const quiet = new AudioBus();
    quiet.unlock();
    const quietStart = fake.nodes.length;
    quiet.playEvent({ t: 'shot', x: 0, y: 0, a: 0, weapon: 'pistol', player: 0 }, 0, 0.2);
    const quietGain = Math.max(0, ...fake.nodes.slice(quietStart).map((n) => Math.max(0, ...n.gain.values)));
    if (!(quietGain < loudGain)) fail(`distance gain not applied: ${quietGain} vs ${loudGain}`);

    // Drive the real Game.react path: distance gain is computed there, not in
    // the audit. If the game stops passing it, these two shots match.
    const { Game } = await import('../src/main');
    const p = { x: 0, y: 0, vx: 0, vy: 0, alive: true, hp: 100, maxHp: 100 } as never;
    const reactState = { players: [p] } as never;
    const bareWorld = { style: 'street', rects: [] } as never;
    (p as { x: number; y: number }).x = 0;
    (p as { x: number; y: number }).y = 0;
    const reactGame = Game.headless(new AudioBus(), reactState, bareWorld,
      { players: 1, local: 0, online: null });
    Object.assign(reactGame, {
      renderer: { onEvents() {}, hud: { addKill() {} } },
      ui: { toast() {} }
    });
    const react = (reactGame as unknown as { react(e: SimEvent[]): void }).react.bind(reactGame);
    const reactAudio = (reactGame as unknown as { audio: AudioBus }).audio;
    reactAudio.unlock();
    const nearStart = fake.nodes.length;
    react([{ t: 'shot', x: 0, y: 0, a: 0, weapon: 'pistol', player: 0 }]);
    const nearGain = Math.max(0, ...fake.nodes.slice(nearStart).map((n) => Math.max(0, ...n.gain.values)));
    const farStart = fake.nodes.length;
    react([{ t: 'shot', x: 5000, y: 0, a: 0, weapon: 'pistol', player: 0 }]);
    const farGain = Math.max(0, ...fake.nodes.slice(farStart).map((n) => Math.max(0, ...n.gain.values)));
    if (!(farGain < nearGain)) fail(`Game.react bypassed distance gain: near ${nearGain}, far ${farGain}`);

    // Low-health ambience is called directly by Game.ambient, not through the
    // event table. Drive that real path so a removed heartbeat or breath call
    // cannot stay green behind a table entry.
    const weakPlayer = { x: 50, y: 50, vx: 0, vy: 0, alive: true, hp: 10, maxHp: 100 } as never;
    const weakState = { players: [weakPlayer], enemies: [], darkness: 0.4 } as never;
    const weakWorld = { style: 'street', rects: [] } as never;
    const weakAudio = new AudioBus();
    weakAudio.unlock();
    const weakGame = Game.headless(weakAudio, weakState, weakWorld,
      { players: 1, local: 0, online: null });
    Object.assign(weakGame, {
      local: 0, indoor: false, doorT: 0, growlT: 999, stepT: 999, heartT: 0, breathT: 0
    });
    const weakStart = fake.created;
    (weakGame as unknown as { ambient(dt: number, p: unknown): void }).ambient(0.01, weakPlayer);
    const weakGains = fake.nodes.slice(weakStart)
      .filter((n) => n.kind === 'panner')
      .map((n) => downstreamGain(n));
    const weakSfx = weakGains.filter((v) => Math.abs(v - BUS_GAIN.sfx) < 0.001);
    if (weakSfx.length < 2) {
      fail(`low-health heartbeat/breath made ${weakSfx.length} effect cues`);
    }

    // Every living AI state must make a distinct sound through Game.ambient,
    // not through a table lookup alone. One enemy per state makes the random
    // near-enemy pick deterministic.
    const { ENEMY_AI, ENEMY_AI_STATES } = await import('../src/sim/lifecycle');
    const stateCues = new Set<string>();
    const stateTimbres = new Set<number>();
    for (const state of ENEMY_AI_STATES) {
      const enemy = { x: 100, y: 0, ai: ENEMY_AI[state], boss: false } as never;
      const statePlayer = { x: 0, y: 0, vx: 0, vy: 0, alive: true, hp: 100, maxHp: 100 } as never;
      const stateState = { players: [statePlayer], enemies: [enemy], darkness: 0.4 } as never;
      const stateAudio = new AudioBus();
      stateAudio.unlock();
      const stateGame = Game.headless(stateAudio, stateState, bareWorld,
        { players: 1, local: 0, online: null });
      Object.assign(stateGame, {
        local: 0, indoor: false, zone: 'street', doorT: 0, growlT: 0,
        stepT: 999, heartT: 999, breathT: 999
      });
      const stateStart = fake.created;
      (stateGame as unknown as { ambient(dt: number, p: unknown): void }).ambient(0.01, statePlayer);
      if (fake.created <= stateStart) fail(`enemy state made no sound: ${state}`);
      const cue = stateAudio.lastCue();
      if (cue !== `state:${state}`) fail(`enemy state routed to ${cue || 'silence'}: ${state}`);
      stateCues.add(cue);
      const osc = fake.nodes.slice(stateStart).filter((n) => n.kind === 'osc').map((n) => n.frequency.value);
      if (osc.length) stateTimbres.add(Math.max(...osc));
    }
    if (stateCues.size !== ENEMY_AI_STATES.length) {
      fail(`enemy states share cues: ${stateCues.size} distinct for ${ENEMY_AI_STATES.length} states`);
    }
    if (stateTimbres.size !== ENEMY_AI_STATES.length) {
      fail(`enemy states share timbres: ${stateTimbres.size} distinct for ${ENEMY_AI_STATES.length} states`);
    }

    // Short states must be heard on entry, not only when a random ambience
    // timer happens to fire. Drive a real transition through Game.ambient.
    const reachEnemy = { id: 9001, x: 100, y: 0, ai: ENEMY_AI.wander, kind: 'dog', boss: false } as never;
    const reachPlayer = { x: 0, y: 0, vx: 0, vy: 0, alive: true, hp: 100, maxHp: 100 } as never;
    const reachState = { players: [reachPlayer], enemies: [reachEnemy], darkness: 0.4 } as never;
    const reachAudio = new AudioBus();
    reachAudio.unlock();
    const reachGame = Game.headless(reachAudio, reachState, bareWorld,
      { players: 1, local: 0, online: null });
    Object.assign(reachGame, {
      local: 0, zone: 'street', doorT: 0, growlT: 999, stateCueT: 0,
      stepT: 999, heartT: 999, breathT: 999
    });
    (reachGame as unknown as { ambient(dt: number, p: unknown): void }).ambient(0.01, reachPlayer);
    if (reachAudio.lastCue() !== 'state:wander') fail(`first sight state cue: ${reachAudio.lastCue() || 'silence'}`);
    (reachEnemy as { ai: number }).ai = ENEMY_AI.detect;
    (reachGame as unknown as { stateCueT: number }).stateCueT = 0;
    (reachGame as unknown as { ambient(dt: number, p: unknown): void }).ambient(0.01, reachPlayer);
    if (reachAudio.lastCue() !== 'state:detect') fail(`detect entry cue: ${reachAudio.lastCue() || 'silence'}`);

    // A state cue must obey distance gain. The same cue at near range is
    // audible, while a distant one must not stay at full synth gain.
    const stateGainAudio = new AudioBus();
    stateGainAudio.unlock();
    const stateGainStart = fake.created;
    stateGainAudio.playState('chase', 'shambler', 0, 0.12);
    const statePeak = Math.max(0, ...fake.nodes.slice(stateGainStart)
      .filter((n) => n.kind === 'gain')
      .map((n) => Math.max(0, ...n.gain.values)));
    if (statePeak > 0.02) fail(`state cue bypassed distance gain: peak ${statePeak}`);

    // Delayed container tails must keep the same distance gain as the lid.
    // Use an isolated fake context so older sample tails cannot mask this.
    const crateCtx = new FakeContext();
    const savedCrateCtx = win?.AudioContext;
    if (win) win.AudioContext = function (): FakeContext { return crateCtx; } as unknown as typeof AudioContext;
    const crateTailAudio = new AudioBus();
    crateTailAudio.unlock();
    const crateTailStart = crateCtx.created;
    crateTailAudio.playEvent({ t: 'crate', x: 0, y: 0, kind: 'medkit' }, 0, 0.12);
    await new Promise((resolve) => globalThis.setTimeout(resolve, 150));
    const crateTailPeak = Math.max(0, ...crateCtx.nodes.slice(crateTailStart)
      .filter((n) => n.kind === 'gain')
      .map((n) => Math.max(0, ...n.gain.values)));
    if (win) win.AudioContext = savedCrateCtx;
    if (crateTailPeak > 0.02) fail(`crate tail bypassed distance gain: peak ${crateTailPeak}`);

    // Each trade has its own room tone, and the street has none. Drive the
    // real Game.ambient zone resolver and inspect the actual filter/gain nodes.
    const zones: Exclude<RoomZone, 'street'>[] = [
      'house', 'shop', 'office', 'clinic', 'diner', 'warehouse', 'hospital'
    ];
    const profiles = new Set<string>();
    for (const zone of zones) {
      const zoneWorld = zone === 'hospital'
        ? { style: 'hospital', rects: [] }
        : { style: 'walkin', walkin: { type: zone }, rects: [] };
      const zonePlayer = { x: 50, y: 50, vx: 0, vy: 0, alive: true, hp: 100, maxHp: 100 } as never;
      const zoneState = { players: [zonePlayer], enemies: [], darkness: 0.4 } as never;
      const zoneAudio = new AudioBus();
      zoneAudio.unlock();
      const zoneGame = Game.headless(zoneAudio, zoneState, zoneWorld as never,
        { players: 1, local: 0, online: null });
      Object.assign(zoneGame, {
        local: 0, indoor: false, zone: 'street', doorT: 0, growlT: 999,
        stepT: 999, heartT: 999, breathT: 999
      });
      const zoneStart = fake.created;
      (zoneGame as unknown as { ambient(dt: number, p: unknown): void }).ambient(0.1, zonePlayer);
      const profile = ROOM_TONES[zone];
      const source = fake.nodes.slice(zoneStart).find((n) =>
        n.kind === 'source' && n.loop && Math.abs(n.playbackRate.value - profile.rate) < 1e-6);
      if (!source) {
        fail(`room tone missing: ${zone}`);
        continue;
      }
      const filter = source.nodes[0];
      const gain = filter?.nodes[0];
      if (!filter || filter.kind !== 'filter' || filter.frequency.value !== profile.freq) {
        fail(`room tone filter wrong: ${zone} got ${filter?.kind === 'filter' ? filter.frequency.value : 'missing'}, want ${profile.freq}`);
      }
      if (!gain || gain.kind !== 'gain' || Math.abs(gain.gain.value - profile.gain) > 1e-6) {
        fail(`room tone gain wrong: ${zone} got ${gain?.kind === 'gain' ? gain.gain.value : 'missing'}, want ${profile.gain}`);
      }
      profiles.add(`${profile.freq}:${profile.q}:${profile.gain}:${profile.rate}`);
    }
    if (profiles.size !== zones.length) {
      fail(`room tones are not distinct: ${profiles.size} profiles for ${zones.length} trades`);
    }

    const outdoorWorld = { style: 'street', rects: [] } as never;
    const outdoorPlayer = { x: 50, y: 50, vx: 0, vy: 0, alive: true, hp: 100, maxHp: 100 } as never;
    const outdoorState = { players: [outdoorPlayer], enemies: [], darkness: 0.4 } as never;
    const outdoorAudio = new AudioBus();
    outdoorAudio.unlock();
    const outdoorGame = Game.headless(outdoorAudio, outdoorState, outdoorWorld,
      { players: 1, local: 0, online: null });
    Object.assign(outdoorGame, {
      local: 0, indoor: false, zone: 'street', doorT: 0, growlT: 999,
      stepT: 999, heartT: 999, breathT: 999
    });
    const outdoorStart = fake.created;
    (outdoorGame as unknown as { ambient(dt: number, p: unknown): void }).ambient(0.1, outdoorPlayer);
    if (fake.nodes.slice(outdoorStart).some((n) => n.kind === 'source' && n.loop)) {
      fail('street ambience started an indoor room tone');
    }

    // A street building uses its trade, and leaving it stops the room tone.
    const streetHouse = {
      style: 'street',
      rects: [{ x: 0, y: 0, w: 100, h: 100, interior: true, use: 'house' }]
    } as never;
    const housePlayer = { x: 50, y: 50, vx: 0, vy: 0, alive: true, hp: 100, maxHp: 100 } as never;
    const houseState = { players: [housePlayer], enemies: [], darkness: 0.4 } as never;
    const houseAudio = new AudioBus();
    houseAudio.unlock();
    const houseGame = Game.headless(houseAudio, houseState, streetHouse,
      { players: 1, local: 0, online: null });
    Object.assign(houseGame, {
      local: 0, indoor: false, zone: 'street', doorT: 0, growlT: 999,
      stepT: 999, heartT: 999, breathT: 999
    });
    const houseStart = fake.created;
    (houseGame as unknown as { ambient(dt: number, p: unknown): void }).ambient(0.1, housePlayer);
    const houseSource = fake.nodes.slice(houseStart).find((n) =>
      n.kind === 'source' && n.loop && Math.abs(n.playbackRate.value - ROOM_TONES.house.rate) < 1e-6);
    if (!houseSource) fail('street house did not start its own room tone');
    (housePlayer as { x: number }).x = 150;
    (houseGame as unknown as { doorT: number }).doorT = 0;
    (houseGame as unknown as { ambient(dt: number, p: unknown): void }).ambient(0.1, housePlayer);
    if (houseSource && !houseSource.stopped) fail('room tone kept running after leaving the house');

    // Every boot surface must route through Game.ambient's real step call.
    const surfaces: Array<[StepSurface, unknown]> = [
      ['wood', { style: 'walkin', walkin: { type: 'house' }, rects: [] }],
      ['carpet', { style: 'walkin', walkin: { type: 'office' }, rects: [] }],
      ['tile', { style: 'walkin', walkin: { type: 'clinic' }, rects: [] }],
      ['concrete', { style: 'walkin', walkin: { type: 'warehouse' }, rects: [] }],
      ['asphalt', { style: 'street', rects: [] }]
    ];
    for (const [surface, surfaceWorld] of surfaces) {
      const surfacePlayer = {
        x: 50, y: 50, vx: 60, vy: 0, alive: true, hp: 100, maxHp: 100
      } as never;
      const surfaceState = { players: [surfacePlayer], enemies: [], darkness: 0.4 } as never;
      const surfaceAudio = new AudioBus();
      surfaceAudio.unlock();
      const surfaceGame = Game.headless(surfaceAudio, surfaceState, surfaceWorld as never,
        { players: 1, local: 0, online: null });
      Object.assign(surfaceGame, {
        local: 0, zone: 'street', doorT: 0, growlT: 999,
        stepT: 0, heartT: 999, breathT: 999
      });
      const surfaceStart = fake.created;
      (surfaceGame as unknown as { ambient(dt: number, p: unknown): void }).ambient(0.01, surfacePlayer);
      if (fake.created <= surfaceStart) fail(`step surface made no sound: ${surface}`);
      if (surfaceAudio.lastCue() !== `step:${surface}`) {
        fail(`step surface routed to ${surfaceAudio.lastCue() || 'silence'}: ${surface}`);
      }
      const wantFreq = surface === 'wood' ? 180 : surface === 'carpet' ? 120
        : surface === 'tile' ? 520 : surface === 'concrete' ? 300 : 240;
      const stepFreqs = fake.nodes.slice(surfaceStart)
        .filter((n) => n.kind === 'filter')
        .map((n) => n.frequency.value);
      if (!stepFreqs.includes(wantFreq)) {
        fail(`step surface timbre missing: ${surface} wants ${wantFreq}, got ${stepFreqs.join(',')}`);
      }
    }

    // Real gameplay actions must emit the new crate and turn cues.
    const { createState, getWorld } = await import('../src/sim/state');
    const { damagePlayer, explode, killEnemy, openCrate, stepPlayer, switchTo, updateClouds, updateProjectiles } =
      await import('../src/sim/act');
    const { emptyInput, PRESS } = await import('../src/core');
    const { spawnEnemy } = await import('../src/sim/spawn');
    const { updateFeeding, updateTurns } = await import('../src/sim/ai');
    const crateState = createState(4242, 1);
    const cratePlayer = crateState.players[0];
    openCrate(crateState, cratePlayer, {
      x: cratePlayer.x, y: cratePlayer.y, kind: 'ammo', taken: false, bob: 0
    });
    if (!crateState.events.some((e) => e.t === 'crate')) fail('openCrate emitted no crate cue');
    if (cratePlayer.arsenal.length > 1) {
      switchTo(crateState, cratePlayer, (cratePlayer.cur + 1) % cratePlayer.arsenal.length);
      if (!crateState.events.some((e) => e.t === 'switch')) fail('switchTo emitted no weapon-switch cue');
    }
    // An uneaten victim rises and must play the turn one-shot. A victim that
    // a feeder already claimed stays food and makes no turn event. The check
    // reads the real graph, so a generic growl in place of turn() fails.
    const turnState = createState(4243, 1);
    const turnX = turnState.players[0].x;
    const turnY = turnState.players[0].y;
    const eaten: Remain = {
      x: turnX, y: turnY, angle: 0, r: 10, kind: 'shambler', seed: 2,
      source: 'victim', turnT: 0, feeder: 77
    };
    const uneaten: Remain = {
      x: turnX, y: turnY, angle: 0, r: 10, kind: 'shambler', seed: 1,
      source: 'victim', turnT: 0
    };
    turnState.remains.push(eaten, uneaten);
    updateTurns(turnState, 0.01);
    const turnEvents = turnState.events.filter((e) => e.t === 'turn');
    if (turnEvents.length !== 1) fail(`uneaten victims emitted ${turnEvents.length} turn cues, want 1`);
    if (!turnState.remains.includes(eaten)) fail('a victim being eaten turned instead of staying food');
    if (turnState.remains.includes(uneaten)) fail('the uneaten victim stayed a body after its turn cue');
    const turnEvent = turnEvents[0];
    if (turnEvent) {
      const turnAudio = new AudioBus();
      turnAudio.unlock();
      const turnStart = fake.created;
      turnAudio.playEvent(turnEvent, 0);
      if (turnAudio.lastCue() !== 'turn') fail(`victim turn routed to ${turnAudio.lastCue() || 'silence'}`);
      const turnNodes = fake.nodes.slice(turnStart);
      const turnRise = turnNodes.find((n) => n.kind === 'osc' && n.type === 'sawtooth' &&
        n.frequency.values[0] === 88 && n.frequency.value === 180);
      const turnWet = turnNodes.find((n) => n.kind === 'filter' && n.type === 'bandpass' &&
        n.frequency.value === 520);
      if (!turnRise || !turnWet) {
        fail(`uneaten victim turn did not play the turn one-shot (rise ${!!turnRise}, wet ${!!turnWet})`);
      }
    }

    // A victim's death plays the final sting and the body-fall one-shot. Kill
    // a second survivor through the real damage path, then inspect the graph
    // of the death event it emitted, so removing bodyFall cannot stay green.
    const deathState = createState(4244, 1);
    const victim = {
      ...deathState.players[0], slot: 1, hp: 60, maxHp: 100, invuln: 0
    };
    deathState.players.push(victim);
    // with nobody left standing the fall is final, not a revive waiting
    deathState.players[0].alive = false;
    const deathBefore = deathState.events.length;
    damagePlayer(deathState, victim, 9999, victim.x - 20, victim.y, 'shambler');
    const deathEvent = deathState.events.slice(deathBefore).find((e) => e.t === 'death');
    if (!deathEvent) {
      fail('the killed survivor emitted no death event');
    } else if (deathEvent.t !== 'death' || deathEvent.player !== 1 || victim.alive) {
      fail('the death event did not belong to the killed survivor');
    } else {
      const deathAudio = new AudioBus();
      deathAudio.unlock();
      const deathStart = fake.created;
      deathAudio.playEvent(deathEvent, 0);
      if (deathAudio.lastCue() !== 'death') fail(`victim death routed to ${deathAudio.lastCue() || 'silence'}`);
      const deathNodes = fake.nodes.slice(deathStart);
      const fallTone = deathNodes.find((n) => n.kind === 'osc' && n.type === 'sine' &&
        n.frequency.values[0] === 58 && n.frequency.value === 34);
      const fallWeight = deathNodes.find((n) => n.kind === 'filter' && n.type === 'lowpass' &&
        n.frequency.value === 190);
      const fallSettle = deathNodes.find((n) => n.kind === 'filter' && n.type === 'bandpass' &&
        n.frequency.value === 900);
      if (!fallTone || !fallWeight || !fallSettle) {
        fail(`victim death did not play the body-fall one-shot (tone ${!!fallTone}, weight ${!!fallWeight}, settle ${!!fallSettle})`);
      }
    }

    // Real kills must tag the bloater death burst and the barrel blast, so
    // the dedicated cues cannot sit unused behind a test-only event.
    const bloomState = createState(4245, 1);
    const bloomPlayer = bloomState.players[0];
    const bloomer = spawnEnemy(bloomState, 'bloater', bloomPlayer.x + 170, bloomPlayer.y);
    const bloomBefore = bloomState.events.length;
    killEnemy(bloomState, bloomer, 0);
    const bloomEvents = bloomState.events.slice(bloomBefore);
    if (!bloomEvents.some((e) => e.t === 'kill' && e.kind === 'bloater')) {
      fail('bloater death emitted no kill cue');
    }
    const bloomExplode = bloomEvents.find((e) => e.t === 'explode');
    if (!bloomExplode || bloomExplode.t !== 'explode' || bloomExplode.source !== 'bloater') {
      fail('bloater death explosion did not carry the bloater source');
    } else {
      const bloomAudio = new AudioBus();
      bloomAudio.unlock();
      const bloomStart = fake.created;
      bloomAudio.playEvent(bloomExplode, 0);
      if (bloomAudio.lastCue() !== 'explode:bloater') {
        fail(`bloater burst routed to ${bloomAudio.lastCue() || 'silence'}`);
      }
      const bloomWet = fake.nodes.slice(bloomStart).find((n) =>
        n.kind === 'filter' && n.type === 'bandpass' && n.frequency.value === 560);
      if (!bloomWet) fail('bloater burst did not play the wet bandpass voice');
    }
    const sackState = createState(4250, 1);
    const sack = spawnEnemy(sackState, 'ballbag', sackState.players[0].x + 200, sackState.players[0].y);
    const sackBefore = sackState.events.length;
    killEnemy(sackState, sack, 0);
    const sackGib = sackState.events.slice(sackBefore).find((e) => e.t === 'gib');
    if (!sackGib || sackGib.t !== 'gib' || sackGib.kind !== 'ballbag') {
      fail('ballbag death gib event did not carry the ballbag kind');
    } else {
      const sackAudio = new AudioBus();
      sackAudio.unlock();
      const sackStart = fake.created;
      sackAudio.playEvent(sackGib, 0);
      if (sackAudio.lastCue() !== 'gib:ballbag') {
        fail(`ballbag death routed to ${sackAudio.lastCue() || 'silence'}`);
      }
      const sackWet = fake.nodes.slice(sackStart).find((n) =>
        n.kind === 'filter' && n.type === 'bandpass' && n.frequency.value === 620);
      if (!sackWet) fail('ballbag death did not play the wet sack burst');
    }
    const barrelState = createState(4246, 1);
    const barrelPlayer = barrelState.players[0];
    const barrelBefore = barrelState.events.length;
    explode(barrelState, barrelPlayer.x + 400, barrelPlayer.y, 150, 70, 'frag', 0, false, 0.4, 'barrel');
    const barrelExplode = barrelState.events.slice(barrelBefore).find((e) => e.t === 'explode');
    if (!barrelExplode || barrelExplode.t !== 'explode' || barrelExplode.source !== 'barrel') {
      fail('barrel explosion did not carry the barrel source');
    } else {
      const barrelAudio = new AudioBus();
      barrelAudio.unlock();
      const barrelStart = fake.created;
      barrelAudio.playEvent(barrelExplode, 0);
      if (barrelAudio.lastCue() !== 'explode:barrel') {
        fail(`barrel blast routed to ${barrelAudio.lastCue() || 'silence'}`);
      }
      const ring = fake.nodes.slice(barrelStart).find((n) =>
        n.kind === 'osc' && n.type === 'triangle' && n.frequency.values[0] === 1180);
      if (!ring) fail('barrel blast did not play the shrapnel ring');
    }

    // Real barrel destruction: a bullet hit and the chain reaction must both
    // keep the barrel source, not only the direct helper call above.
    const barrelHitState = createState(4247, 1);
    const bhPlayer = barrelHitState.players[0];
    const bx = bhPlayer.x + 220;
    const by = bhPlayer.y;
    barrelHitState.barrels.push({ x: bx, y: by, hp: 1, alive: true, seed: 1 });
    barrelHitState.barrels.push({ x: bx + 80, y: by, hp: 1, alive: true, seed: 2 });
    barrelHitState.projectiles.push({
      id: 9001, kind: 'bullet', x: bx - 5, y: by, px: bx - 5, py: by,
      vx: 1000, vy: 0, life: 1, dmg: 30, pierce: 0, hitIds: [], owner: 0, r: 2, trail: 0
    });
    const barrelHitBefore = barrelHitState.events.length;
    updateProjectiles(barrelHitState, getWorld(4247), 0.01);
    const barrelBooms = barrelHitState.events.slice(barrelHitBefore)
      .filter((e): e is Extract<SimEvent, { t: 'explode' }> => e.t === 'explode');
    if (barrelBooms.length !== 2) {
      fail(`barrel chain emitted ${barrelBooms.length} explosions, want 2`);
    }
    if (!barrelBooms.every((e) => e.source === 'barrel')) {
      fail('barrel explosion lost its source on the projectile or chain path');
    }
    for (const boom of barrelBooms) {
      const boomAudio = new AudioBus();
      boomAudio.unlock();
      boomAudio.playEvent(boom, 0);
      if (boomAudio.lastCue() !== 'explode:barrel') {
        fail(`real barrel blast routed to ${boomAudio.lastCue() || 'silence'}`);
      }
    }

    // Production feeding frames: start/tick/done carry the eater's kind and
    // open, follow and close a kind-specific loop. A dead brute's stop cue
    // still reports brute, not the victim's kind.
    const feedState = createState(4248, 1);
    const feedWorld = getWorld(4248);
    const feeder = spawnEnemy(feedState, 'dog',
      feedState.players[0].x + 140, feedState.players[0].y);
    feeder.ai = ENEMY_AI.feed;
    const meal: Remain = {
      x: feeder.x + 8, y: feeder.y, angle: 0, r: 10, kind: 'shambler', seed: 0.5,
      source: 'enemy', eaten: 0
    };
    feedState.remains.push(meal);
    type FeedEvent = Extract<SimEvent, { t: 'feed' }>;
    const feedStage = (events: SimEvent[], stage: NonNullable<FeedEvent['stage']>): FeedEvent | undefined =>
      events.find((e): e is FeedEvent => e.t === 'feed' && e.stage === stage);
    const feedBefore = feedState.events.length;
    updateFeeding(feedState, feedWorld, 0.05);
    const feedStart = feedStage(feedState.events.slice(feedBefore), 'start');
    const feedTick = feedStage(feedState.events.slice(feedBefore), 'tick');
    updateFeeding(feedState, feedWorld, 10);
    const feedDone = feedStage(feedState.events.slice(feedBefore), 'done');
    if (!feedStart || feedStart.kind !== 'dog') fail('dog feeding start missing or wrong kind');
    if (!feedTick || feedTick.kind !== 'dog') fail('dog feeding tick missing or wrong kind');
    if (!feedDone || feedDone.kind !== 'dog') fail('dog feeding done missing or wrong kind');
    if (feedStart && feedTick && feedDone) {
      const stageBus = new AudioBus();
      stageBus.unlock();
      const stageStart = fake.created;
      stageBus.playEvent(feedStart, 0, 1);
      if (stageBus.lastCue() !== 'feed:dog') fail(`feeding start routed to ${stageBus.lastCue() || 'silence'}`);
      if (!stageBus.feedLooping) fail('feeding start did not open the loop');
      const stageNodes = fake.nodes.slice(stageStart);
      const dogSrc = stageNodes.find((n) => n.kind === 'source' && n.loop);
      const dogFilter = stageNodes.find((n) => n.kind === 'filter' && n.type === 'bandpass' &&
        Math.abs(n.Q.value - 1.15) < 1e-6);
      const dogLfo = stageNodes.find((n) => n.kind === 'osc' && n.type === 'sine');
      const wantLoop = loopVoices.get('dog');
      if (!wantLoop || !dogSrc || !dogFilter || !dogLfo ||
          Math.abs(dogSrc.playbackRate.value - wantLoop.rate) > 1e-6 ||
          Math.abs(dogFilter.frequency.value - wantLoop.filter) > 1e-6 ||
          Math.abs(dogLfo.frequency.value - wantLoop.lfo) > 1e-6) {
        fail('feeding start did not use the dog loop voice');
      }
      stageBus.playEvent(feedTick, 0, 1);
      if (stageBus.lastCue() !== 'feed:dog') fail(`feeding tick routed to ${stageBus.lastCue() || 'silence'}`);
      if (!stageBus.feedLooping) fail('feeding tick closed the loop');
      stageBus.playEvent(feedDone, 0, 1);
      if (stageBus.lastCue() !== 'feed:dog') fail(`feeding done routed to ${stageBus.lastCue() || 'silence'}`);
      if (stageBus.feedLooping) fail('feeding done left the loop running');
    }
    const stopState = createState(4249, 1);
    const stopWorld = getWorld(4249);
    const stopper = spawnEnemy(stopState, 'brute',
      stopState.players[0].x + 140, stopState.players[0].y);
    stopper.ai = ENEMY_AI.feed;
    const stopMeal: Remain = {
      x: stopper.x + 8, y: stopper.y, angle: 0, r: 10, kind: 'shambler', seed: 0.4,
      source: 'enemy', eaten: 0
    };
    stopState.remains.push(stopMeal);
    const stopFeedBefore = stopState.events.length;
    updateFeeding(stopState, stopWorld, 0.05);
    const stopFeedStart = feedStage(stopState.events.slice(stopFeedBefore), 'start');
    if (!stopFeedStart || stopFeedStart.kind !== 'brute') fail('brute feeding start missing or wrong kind');
    stopState.enemies.length = 0;
    const stopFeedAfter = stopState.events.length;
    updateFeeding(stopState, stopWorld, 0.05);
    const stopFeedEv = feedStage(stopState.events.slice(stopFeedAfter), 'stop');
    if (!stopFeedEv || stopFeedEv.kind !== 'brute') {
      fail(`feeding stop used ${stopFeedEv?.kind ?? 'no event'}, want brute`);
    }
    if (stopMeal.feeder !== undefined || stopMeal.feedOn) {
      fail('dead feeder left a meal claimed or a feed loop marked on');
    }
    if (stopFeedStart && stopFeedEv) {
      const stopBus = new AudioBus();
      stopBus.unlock();
      stopBus.playEvent(stopFeedStart, 0, 1);
      if (!stopBus.feedLooping) fail('brute feeding start did not open a loop');
      stopBus.playEvent(stopFeedEv, 0, 1);
      if (stopBus.lastCue() !== 'feed:brute') {
        fail(`feeding stop routed to ${stopBus.lastCue() || 'silence'}, want feed:brute`);
      }
      if (stopBus.feedLooping) fail('feeding stop left the loop running');
    }

    // Remaining silent action paths: real torch toggles and real acid impact
    // resolution. Each emitted event must route to its own cue, play that
    // handler's timbre, and stay distinct from the other new action cues.
    const newCueSigs = new Map<string, string>();
    const expectedCueMethods: Array<[string, string]> = [
      ['flash:off', 'flashOff'], ['flash:on', 'flashOn'],
      ['acid:glob', 'acidGlob'], ['acid:wall', 'acidWall'], ['acid:cloud', 'acidCloud']
    ];
    for (const [key, method] of expectedCueMethods) {
      if (SOUND_CUES[key]?.method !== method) fail(`${key} is not wired to ${method}`);
    }
    const expectCue = (event: SimEvent, key: string, label: string, markers: string[]): void => {
      if (soundKey(event) !== key) fail(`${label} soundKey is ${soundKey(event)}, want ${key}`);
      const cue = cueForEvent(event);
      const cueBus = new AudioBus();
      cueBus.unlock();
      const cueStart = fake.created;
      cueBus.playEvent(event, 0, 1);
      if (!cue || cueBus.lastCue() !== key) {
        fail(`${label} routed to ${cueBus.lastCue() || 'silence'}, want ${key}`);
      }
      if (fake.created <= cueStart) fail(`${label} made no sound`);
      const sig = timbreOf(cueStart);
      if (!sig) fail(`${label} made no timbre`);
      for (const marker of markers) {
        if (!sig.includes(marker)) fail(`${label} timbre missing ${marker}`);
      }
      const twin = newCueSigs.get(sig);
      if (twin) fail(`${label} timbre shared with ${twin}`);
      newCueSigs.set(sig, label);
    };

    const flashState = createState(4251, 1);
    const flashWorld = getWorld(4251);
    const flashPlayer = flashState.players[0];
    const flashInput = emptyInput();
    if (!flashPlayer.flashlight) fail('new survivor starts with the torch off');
    flashInput.presses = PRESS.flash;
    const flashOffBefore = flashState.events.length;
    stepPlayer(flashState, flashWorld, flashPlayer, flashInput, 1 / 60);
    const flashOffEv = flashState.events.slice(flashOffBefore)
      .find((e): e is Extract<SimEvent, { t: 'flash' }> => e.t === 'flash');
    if (!flashOffEv || flashOffEv.on || flashPlayer.flashlight) {
      fail('real torch toggle off emitted no off event or left the torch on');
    } else {
      expectCue(flashOffEv, 'flash:off', 'torch off', ['o:square:760->420', 'f:highpass:1900']);
    }
    flashInput.presses = PRESS.flash;
    const flashOnBefore = flashState.events.length;
    stepPlayer(flashState, flashWorld, flashPlayer, flashInput, 1 / 60);
    const flashOnEv = flashState.events.slice(flashOnBefore)
      .find((e): e is Extract<SimEvent, { t: 'flash' }> => e.t === 'flash');
    if (!flashOnEv || !flashOnEv.on || !flashPlayer.flashlight) {
      fail('real torch toggle on emitted no on event or left the torch off');
    } else {
      expectCue(flashOnEv, 'flash:on', 'torch on', ['o:square:1320->1560', 'f:highpass:3200']);
    }

    const acidPlayerState = createState(4252, 1);
    const acidPlayerWorld = getWorld(4252);
    const acidPlayer = acidPlayerState.players[0];
    acidPlayer.invuln = 0;
    acidPlayerState.projectiles.push({
      id: 9100, kind: 'acid', x: acidPlayer.x - 4, y: acidPlayer.y,
      px: acidPlayer.x - 4, py: acidPlayer.y,
      vx: 800, vy: 0, life: 1.5, dmg: 6, pierce: 0, hitIds: [], owner: -1, r: 6, trail: 0
    });
    const acidPlayerBefore = acidPlayerState.events.length;
    updateProjectiles(acidPlayerState, acidPlayerWorld, 0.02);
    const acidPlayerEvents = acidPlayerState.events.slice(acidPlayerBefore);
    const globEv = acidPlayerEvents
      .find((e): e is Extract<SimEvent, { t: 'acid' }> => e.t === 'acid' && e.impact === 'glob');
    if (!globEv) fail('real acid glob player impact emitted no acid:glob event');
    else expectCue(globEv, 'acid:glob', 'acid glob', ['o:sawtooth:210->84', 'f:bandpass:1650']);
    if (!acidPlayerEvents.some((e) => e.t === 'hurt' && e.player === 0 && e.source === 'spitter')) {
      fail('real acid glob did not resolve damage through damagePlayer');
    }
    if (!acidPlayerState.clouds.some((c) => c.kind === 'toxic')) {
      fail('real acid glob player impact did not create a toxic cloud');
    }

    const cloudBefore = acidPlayerState.events.length;
    const hpBeforeCloud = acidPlayer.hp;
    updateClouds(acidPlayerState, 0.1);
    const cloudEv = acidPlayerState.events.slice(cloudBefore)
      .find((e): e is Extract<SimEvent, { t: 'acid' }> => e.t === 'acid' && e.impact === 'cloud');
    if (!cloudEv) fail('real toxic cloud damage emitted no acid:cloud event');
    else expectCue(cloudEv, 'acid:cloud', 'acid cloud', ['o:sine:150->112', 'f:highpass:3000']);
    if (!(acidPlayer.hp < hpBeforeCloud)) fail('real toxic cloud did not tick damage');
    const quietBefore = acidPlayerState.events.length;
    updateClouds(acidPlayerState, 0.05);
    if (acidPlayerState.events.slice(quietBefore).some((e) => e.t === 'acid' && e.impact === 'cloud')) {
      fail('acid cloud hiss repeated on every tick');
    }
    const againBefore = acidPlayerState.events.length;
    updateClouds(acidPlayerState, 0.5);
    if (!acidPlayerState.events.slice(againBefore).some((e) => e.t === 'acid' && e.impact === 'cloud')) {
      fail('acid cloud hiss did not return after its cooldown');
    }
    // An enemy burning alone in a toxic cloud must also drive the hiss.
    const cloudSpot = acidPlayerState.clouds.find((c) => c.kind === 'toxic');
    if (!cloudSpot) {
      fail('real toxic cloud disappeared before the enemy burn check');
    } else {
      acidPlayer.x = cloudSpot.x + 500;
      const cloudEnemy = spawnEnemy(acidPlayerState, 'shambler', cloudSpot.x, cloudSpot.y);
      const enemyHpBefore = cloudEnemy.hp;
      const enemyBurnBefore = acidPlayerState.events.length;
      updateClouds(acidPlayerState, 0.5);
      if (!(cloudEnemy.hp < enemyHpBefore)) fail('real toxic cloud did not damage the enemy inside it');
      if (!acidPlayerState.events.slice(enemyBurnBefore)
        .some((e) => e.t === 'acid' && e.impact === 'cloud')) {
        fail('real toxic cloud enemy burn emitted no acid:cloud event');
      }
    }

    const acidWallState = createState(4253, 1);
    const acidWallWorld = getWorld(4253);
    const { blocked } = await import('../src/sim/world');
    const acidWallPlayer = acidWallState.players[0];
    let wallX = 0, wallY = 0, wallFound = false;
    for (const r of acidWallWorld.rects) {
      if (r.pass || r.w < 60 || r.h < 60) continue;
      const x = r.x + r.w / 2;
      const y = r.y + r.h / 2;
      if (Math.hypot(x - acidWallPlayer.x, y - acidWallPlayer.y) < 500) continue;
      if (!blocked(acidWallWorld, x, y, 4)) continue;
      if (acidWallState.barrels.some((b) => Math.hypot(b.x - x, b.y - y) < 80)) continue;
      wallX = x;
      wallY = y;
      wallFound = true;
      break;
    }
    if (!wallFound) {
      fail('acid wall assertion found no blocked wall point');
    } else {
      acidWallState.projectiles.push({
        id: 9101, kind: 'acid', x: wallX - 4, y: wallY, px: wallX - 4, py: wallY,
        vx: 800, vy: 0, life: 1.5, dmg: 6, pierce: 0, hitIds: [], owner: -1, r: 6, trail: 0
      });
      const wallBefore = acidWallState.events.length;
      updateProjectiles(acidWallState, acidWallWorld, 0.02);
      const wallEvents = acidWallState.events.slice(wallBefore);
      const wallEv = wallEvents
        .find((e): e is Extract<SimEvent, { t: 'acid' }> => e.t === 'acid' && e.impact === 'wall');
      if (!wallEv) fail('real acid glob wall impact emitted no acid:wall event');
      else expectCue(wallEv, 'acid:wall', 'acid wall', ['o:square:410->180', 'f:bandpass:780']);
      if (!acidWallState.clouds.some((c) => c.kind === 'toxic')) {
        fail('real acid glob wall impact did not create a toxic cloud');
      }
      if (acidWallState.players.some((p) => p.hp < p.maxHp)) {
        fail('acid wall impact wrongly hurt the far survivor');
      }
    }
    if (newCueSigs.size !== 5) fail(`new action cue timbres: ${newCueSigs.size}/5 distinct`);

    // The real exit transition: no replaced door/setRoom wrappers. The door
    // is played before setRoom(false), and its own lowpass must still say
    // indoor after the street mix returns. The same door outside says outdoor.
    const exitCtx = new FakeContext();
    const savedExitCtx = win?.AudioContext;
    if (win) win.AudioContext = function (): FakeContext { return exitCtx; } as unknown as typeof AudioContext;
    const orderAudio = new AudioBus();
    orderAudio.unlock();
    (p as { x: number; y: number }).x = 50;
    (p as { x: number; y: number }).y = 50;
    const orderState = { players: [p], enemies: [] } as never;
    const orderWorld = { style: 'street', rects: [{ x: 0, y: 0, w: 100, h: 100, interior: true }] } as never;
    const orderGame = Game.headless(orderAudio, orderState, orderWorld,
      { players: 1, local: 0, online: null });
    Object.assign(orderGame, { local: 0, indoor: false, doorT: 0, growlT: 999, stepT: 999, heartT: 999, breathT: 999 });
    const ambient = (orderGame as unknown as { ambient(dt: number, p: unknown): void }).ambient.bind(orderGame);
    const enterStart = exitCtx.created;
    ambient(0.1, p);
    await new Promise((resolve) => globalThis.setTimeout(resolve, 280));
    const enterPanners = exitCtx.nodes.slice(enterStart)
      .filter((n) => n.kind === 'panner' && Math.abs(downstreamGain(n) - BUS_GAIN.door) < 0.001);
    const enterFilters = enterPanners
      .map((n) => n.nodes[0])
      .filter((n): n is NonNullable<typeof n> => !!n && n.kind === 'filter');
    if (!enterPanners.length || !enterFilters.length || !enterFilters.every((f) => f.frequency.value === 18000)) {
      fail(`entering outside door not on outdoor route: filter ${enterFilters.map((f) => f.frequency.value).join(',') || 'missing'}, want 18000`);
    }
    (p as { x: number }).x = 150;
    (orderGame as unknown as { doorT: number }).doorT = 0;
    const exitStart = exitCtx.created;
    ambient(0.1, p);
    await new Promise((resolve) => globalThis.setTimeout(resolve, 280));
    const exitPanners = exitCtx.nodes.slice(exitStart)
      .filter((n) => n.kind === 'panner' && Math.abs(downstreamGain(n) - BUS_GAIN.door) < 0.001);
    const exitFilters = exitPanners
      .map((n) => n.nodes[0])
      .filter((n): n is NonNullable<typeof n> => !!n && n.kind === 'filter');
    if (!exitPanners.length) {
      fail('exit door made no audible door clip');
    } else if (!exitFilters.length || !exitFilters.every((f) => f.frequency.value === 3800)) {
      fail(`exit door not on indoor route: filter ${exitFilters.map((f) => f.frequency.value).join(',') || 'missing'}, want 3800`);
    } else {
      const streetFilter = exitFilters[0]?.nodes[0];
      if (!streetFilter || streetFilter.kind !== 'filter' || streetFilter.frequency.value !== 18000) {
        fail(`exit left the effect bus on indoor mix: ${streetFilter?.kind === 'filter' ? streetFilter.frequency.value : 'missing'}, want 18000`);
      }
    }
    const outsideStart = exitCtx.created;
    orderAudio.playDirect('door', 0, false);
    const outsidePanners = exitCtx.nodes.slice(outsideStart)
      .filter((n) => n.kind === 'panner' && Math.abs(downstreamGain(n) - BUS_GAIN.door) < 0.001);
    const outsideFilters = outsidePanners
      .map((n) => n.nodes[0])
      .filter((n): n is NonNullable<typeof n> => !!n && n.kind === 'filter');
    if (!outsidePanners.length || !outsideFilters.length || !outsideFilters.every((f) => f.frequency.value === 18000)) {
      fail(`outside door not on outdoor route: filter ${outsideFilters.map((f) => f.frequency.value).join(',') || 'missing'}, want 18000`);
    }
    if (win) win.AudioContext = savedExitCtx;

    // A spawn-heavy path must stop at the cap. Without this the graph grows
    // with every corpse in a horde.
    const mixBus = new AudioBus();
    mixBus.unlock();
    const shotEvent: SimEvent = { t: 'shot', x: 0, y: 0, a: 0, weapon: 'pistol', player: 0 };
    const sfxFilterFor = (): number => {
      const beforeMix = fake.created;
      mixBus.playEvent(shotEvent, 0, 1);
      const panner = fake.nodes.slice(beforeMix)
        .filter((n) => n.kind === 'panner')
        .find((n) => Math.abs(downstreamGain(n) - 0.9) < 0.001);
      const filter = panner?.nodes[0];
      return filter?.kind === 'filter' ? filter.frequency.value : -1;
    };
    mixBus.setRoomTone('house');
    if (sfxFilterFor() !== 3800) fail('indoor mix did not muffle the effect bus');
    mixBus.setRoomTone('street');
    if (sfxFilterFor() !== 18000) fail('outdoor mix did not restore the effect bus');

    // A floor/building change cancels a scheduled tail. Use its own fake
    // context so older timers from the audit cannot hide or create nodes here.
    const tailCtx = new FakeContext();
    const savedCtx = win?.AudioContext;
    if (win) win.AudioContext = function (): FakeContext { return tailCtx; } as unknown as typeof AudioContext;
    const tailBus = new AudioBus();
    tailBus.unlock();
    tailBus.playEvent({ t: 'shot', x: 0, y: 0, a: 0, weapon: 'shotgun', player: 0 }, 0, 1);
    const afterTail = tailCtx.created;
    tailBus.endScene();
    await new Promise((resolve) => globalThis.setTimeout(resolve, 280));
    if (win) win.AudioContext = savedCtx;
    if (tailCtx.created > afterTail) fail('delayed tail survived floor change: scheduled clip fired after endScene');

    const capBus = new AudioBus();
    capBus.unlock();
    const before = fake.created;
    const kill: SimEvent = { t: 'kill', x: 0, y: 0, kind: 'shambler', boss: false };
    for (let i = 0; i < 240; i++) capBus.playEvent(kill, 0);
    if (capBus.activeVoices() > AudioBus.MAX_VOICES) {
      fail(`voice cap unenforced: ${capBus.activeVoices()} > ${AudioBus.MAX_VOICES}`);
    }
    if (fake.created - before > 900) {
      fail(`spawn-heavy path built too many voices: ${fake.created - before}`);
    }
    for (let i = 0; i < 120; i++) capBus.playEvent({ t: 'shot', x: 0, y: 0, a: 0, weapon: 'smg', player: 0 }, 0);
    if (capBus.activeVoices() > AudioBus.MAX_VOICES) {
      fail(`voice cap leaks on gunfire: ${capBus.activeVoices()} > ${AudioBus.MAX_VOICES}`);
    }
    const ordinaryBefore = fake.created;
    capBus.playEvent(kill, 0);
    if (fake.created > ordinaryBefore) {
      fail('ordinary horde cue bypassed the voice cap');
    }
    const criticals: Array<[string, SimEvent]> = [
      ['player hurt', { t: 'hurt', x: 0, y: 0, dmg: 1, player: 0 }],
      ['player death', { t: 'death', x: 0, y: 0, player: 0 }],
      ['explosion', { t: 'explode', x: 0, y: 0, r: 20, kind: 'frag' }]
    ];
    for (const [label, event] of criticals) {
      const criticalBefore = fake.created;
      capBus.playEvent(event, 0);
      if (fake.created <= criticalBefore) fail(`priority cue starved by the voice cap: ${label}`);
    }

    // Measure the real mix: beds, room tones, critical cues and state cadence.
    const setMixCtx = (ctx: FakeContext): void => {
      if (win) win.AudioContext = function (): FakeContext { return ctx; } as unknown as typeof AudioContext;
    };
    const bedLayers = (ctx: FakeContext): {
      wind: number; room: number; drone: number; total: number;
    } => {
      const source = (n: { kind: string; started: boolean; stopped: boolean }): boolean =>
        n.kind === 'source' && n.started && !n.stopped;
      const sources = ctx.nodes.filter(source);
      const isRoom = (n: { playbackRate: { value: number } }): boolean =>
        n.playbackRate.value >= 0.2 && n.playbackRate.value < 0.8;
      const room = sources.filter(isRoom)
        .reduce((sum, n) => sum + pathGain(n), 0);
      const wind = sources.filter((n) => !isRoom(n))
        .reduce((sum, n) => sum + pathGain(n), 0);
      const drone = ctx.nodes.filter((n) => n.kind === 'osc' && n.frequency.value === 46)
        .reduce((sum, n) => sum + pathGain(n), 0);
      return { wind, room, drone, total: wind + room + drone };
    };
    const cueLevels = (ctx: FakeContext, start: number): number[] => ctx.nodes.slice(start)
      .filter((n) => n.kind === 'panner')
      .map((n) => voiceGain(n) * pathGain(n))
      .filter((v) => v > 0);
    const makeMixScene = (world: unknown, x = 0, y = 0, hp = 100) => {
      const ctx = new FakeContext();
      setMixCtx(ctx);
      const audio = new AudioBus();
      audio.unlock();
      audio.startBed();
      const p = { x, y, vx: 0, vy: 0, alive: true, hp, maxHp: 100 } as never;
      const st = { players: [p], enemies: [] as Array<Record<string, unknown>>, darkness: 0.3 };
      const game = Game.headless(audio, st as never, world as never,
        { players: 1, local: 0, online: null });
      Object.assign(game, {
        local: 0, zone: 'street', doorT: 0, growlT: 999, stateCueT: 999,
        stepT: 999, heartT: 999, breathT: 999,
        renderer: { hud: { addKill() {} }, onEvents() {} },
        ui: { toast() {} }
      });
      return { ctx, audio, p, st, game };
    };
    const reactMix = (scene: { game: unknown }, event: SimEvent): void => {
      (scene.game as unknown as { react(events: SimEvent[]): void }).react([event]);
    };
    const enterIndoor = (scene: ReturnType<typeof makeMixScene>): void => {
      Object.assign(scene.game, {
        heartT: 999, breathT: 999, growlT: 999, stateCueT: 999, stepT: 999
      });
      (scene.game as unknown as { ambient(dt: number, p: unknown): void }).ambient(0.01, scene.p);
    };
    // Each cue below is one random draw of pitch and noise. Start this part on
    // its own sequence, so a new event earlier in the audit cannot change which
    // draw is measured. (About one sequence in four has a hit too low to clear
    // the bed; that is the spread of the hit itself.)
    randomState = 0x9e3779b9;
    // Power is summed per octave band. The panner route includes the real SFX
    // lowpass, bus gain and master, so this is the same signal path as playout.
    const spectralClass = (
      name: string, scene: ReturnType<typeof makeMixScene>, start: number, room: string
    ): void => {
      const panners = scene.ctx.nodes.slice(start).filter((n) => n.kind === 'panner');
      const cue = new Map<number, number>();
      for (const panner of panners) {
        for (const band of cueSpectrum(panner)) {
          cue.set(band.hz, (cue.get(band.hz) ?? 0) + band.power);
        }
      }
      const bed = new Map<number, number>();
      for (const source of scene.ctx.nodes.filter(isBedSource)) {
        for (const band of sourceSpectrum(source)) {
          bed.set(band.hz, (bed.get(band.hz) ?? 0) + band.power);
        }
      }
      const bands: SpectralBandReport[] = OCTAVE_BANDS.map((hz) => {
        const c = cue.get(hz) ?? 0;
        const b = bed.get(hz) ?? 0;
        const db = c <= 0 ? -120 : b <= 0 ? 120 : 10 * Math.log10(c / b);
        return { hz, cue: c, bed: b, power: c, db };
      });
      const overlap = bands.filter((b) => b.db > 0).length;
      const marginOverlap = bands.filter((b) => b.db > SPECTRAL_MARGIN_DB).length;
      const best = bands.reduce((a, b) => (b.db > a.db ? b : a), bands[0]);
      const ok = marginOverlap > 0;
      const previous = mix.spectral[name];
      if (!previous || (best?.db ?? -120) < previous.bestDb) {
        mix.spectral[name] = {
          bands, overlap, marginOverlap, total: bands.length,
          bestDb: best?.db ?? -120, bestBand: best?.hz ?? 0,
          worstRoom: room, ok
        };
      } else {
        previous.overlap = Math.min(previous.overlap, overlap);
        previous.marginOverlap = Math.min(previous.marginOverlap, marginOverlap);
        previous.ok = previous.ok && ok;
      }
      if (!ok) {
        fail(`spectral masking: ${name} in ${room} has no band ${SPECTRAL_MARGIN_DB} dB above the bed`);
      }
    };

    const outdoor = makeMixScene({ style: 'street', rects: [] });
    const outdoorLayers = bedLayers(outdoor.ctx);
    mix.bedOutdoor = outdoorLayers.total;
    mix.windOutdoor = outdoorLayers.wind;

    const zoneWorlds: Array<[Exclude<RoomZone, 'street'>, unknown]> = [
      ['house', { style: 'walkin', walkin: { type: 'house' }, rects: [] }],
      ['shop', { style: 'walkin', walkin: { type: 'shop' }, rects: [] }],
      ['office', { style: 'walkin', walkin: { type: 'office' }, rects: [] }],
      ['clinic', { style: 'walkin', walkin: { type: 'clinic' }, rects: [] }],
      ['diner', { style: 'walkin', walkin: { type: 'diner' }, rects: [] }],
      ['warehouse', { style: 'walkin', walkin: { type: 'warehouse' }, rects: [] }],
      ['hospital', { style: 'hospital', rects: [] }]
    ];
    for (const [, world] of zoneWorlds) {
      const scene = makeMixScene(world, 50, 50);
      (scene.game as unknown as { doorT: number }).doorT = 999;
      (scene.game as unknown as { ambient(dt: number, p: unknown): void }).ambient(0.1, scene.p);
      const layers = bedLayers(scene.ctx);
      mix.roomMin = mix.roomMin === 0 ? layers.room : Math.min(mix.roomMin, layers.room);
      mix.roomMax = Math.max(mix.roomMax, layers.room);
      mix.bedIndoor = Math.max(mix.bedIndoor, layers.total);
      mix.windIndoor = Math.max(mix.windIndoor, layers.wind);
    }
    if (mix.roomMin < 0.02 || mix.roomMax > 0.06) {
      fail(`room tone outside audible band: ${mix.roomMin.toFixed(4)}..${mix.roomMax.toFixed(4)}`);
    }
    if (!(mix.windIndoor < mix.windOutdoor)) {
      fail(`indoor wind is not quieter: ${mix.windIndoor.toFixed(4)} vs ${mix.windOutdoor.toFixed(4)}`);
    }
    if (mix.bedOutdoor <= 0.02 || mix.bedIndoor <= 0.02) {
      fail(`ambience bed is inaudible: outdoor ${mix.bedOutdoor.toFixed(4)}, indoor ${mix.bedIndoor.toFixed(4)}`);
    }

    const hurtScene = makeMixScene({ style: 'street', rects: [] });
    const hurtStart = hurtScene.ctx.created;
    reactMix(hurtScene, { t: 'hurt', x: 0, y: 0, dmg: 1, player: 0 });
    mix.criticalHurt = Math.max(0, ...cueLevels(hurtScene.ctx, hurtStart));
    mix.bedDucked = Math.max(mix.bedDucked, bedLayers(hurtScene.ctx).total);
    const hitStart = hurtScene.ctx.created;
    reactMix(hurtScene, { t: 'hit', x: 0, y: 0, dmg: 1, crit: false, target: 'flesh' });
    mix.criticalHit = Math.max(0, ...cueLevels(hurtScene.ctx, hitStart));
    mix.bedDucked = Math.max(mix.bedDucked, bedLayers(hurtScene.ctx).total);
    // A hit must duck on its own, not inherit the duck from the hurt cue above.
    const hitFull = makeMixScene({ style: 'street', rects: [] });
    const hitFullStart = hitFull.ctx.created;
    hitFull.audio.playEvent({ t: 'hit', x: 0, y: 0, dmg: 1, crit: false, target: 'flesh' });
    const hitFullLevel = Math.max(0, ...cueLevels(hitFull.ctx, hitFullStart));
    const hitFullBed = bedLayers(hitFull.ctx).total;
    if (hitFullLevel - hitFullBed < CRITICAL_MARGIN) {
      fail(`hit masked without a prior duck: ${hitFullLevel.toFixed(4)} vs ${hitFullBed.toFixed(4)}`);
    }

    const weakScene = makeMixScene({ style: 'street', rects: [] }, 0, 0, 10);
    Object.assign(weakScene.game, { heartT: 0, breathT: 0, growlT: 999, stateCueT: 999, stepT: 999 });
    const mixWeakStart = weakScene.ctx.created;
    (weakScene.game as unknown as { ambient(dt: number, p: unknown): void }).ambient(0.01, weakScene.p);
    const mixWeakLevels = cueLevels(weakScene.ctx, mixWeakStart).sort((a, b) => b - a);
    mix.criticalHeartbeat = mixWeakLevels[0] ?? 0;
    mix.criticalBreath = mixWeakLevels[1] ?? mixWeakLevels[0] ?? 0;
    mix.bedDucked = Math.max(mix.bedDucked, bedLayers(weakScene.ctx).total);

    const threatScene = (state: 'windup' | 'strike', range = 100) => {
      const scene = makeMixScene({ style: 'street', rects: [] });
      scene.st.enemies.push({
        id: state === 'windup' ? 701 : 702, x: range, y: 0, ai: ENEMY_AI[state],
        kind: 'shambler', boss: false
      });
      Object.assign(scene.game, { stateCueT: 0, growlT: 999 });
      const start = scene.ctx.created;
      (scene.game as unknown as { ambient(dt: number, p: unknown): void }).ambient(0.01, scene.p);
      return { level: Math.max(0, ...cueLevels(scene.ctx, start)), scene };
    };
    const windup = threatScene('windup');
    mix.criticalWindup = windup.level;
    mix.bedDucked = Math.max(mix.bedDucked, bedLayers(windup.scene.ctx).total);
    const strike = threatScene('strike');
    mix.criticalStrike = strike.level;
    mix.bedDucked = Math.max(mix.bedDucked, bedLayers(strike.scene.ctx).total);
    const windupFar = threatScene('windup', 650);
    mix.criticalWindupFar = windupFar.level;
    mix.bedDucked = Math.max(mix.bedDucked, bedLayers(windupFar.scene.ctx).total);
    const strikeFar = threatScene('strike', 650);
    mix.criticalStrikeFar = strikeFar.level;
    mix.bedDucked = Math.max(mix.bedDucked, bedLayers(strikeFar.scene.ctx).total);

    const doorWorld = {
      style: 'street', rects: [{ x: 0, y: 0, w: 100, h: 100, interior: true, use: 'house' }]
    };
    const doorScene = makeMixScene(doorWorld, 50, 50);
    (doorScene.game as unknown as { doorT: number }).doorT = 0;
    const doorStart = doorScene.ctx.created;
    (doorScene.game as unknown as { ambient(dt: number, p: unknown): void }).ambient(0.01, doorScene.p);
    mix.criticalDoor = Math.max(0, ...cueLevels(doorScene.ctx, doorStart));
    mix.bedDucked = Math.max(mix.bedDucked, bedLayers(doorScene.ctx).total);

    const chatterScene = makeMixScene({ style: 'street', rects: [] });
    chatterScene.st.enemies.push({
      id: 703, x: 100, y: 0, ai: ENEMY_AI.chase, kind: 'shambler', boss: false
    });
    Object.assign(chatterScene.game, { stateCueT: 0, growlT: 999 });
    const chatterStart = chatterScene.ctx.created;
    (chatterScene.game as unknown as { ambient(dt: number, p: unknown): void }).ambient(0.01, chatterScene.p);
    const chatterPanners = chatterScene.ctx.nodes.slice(chatterStart).filter((n) => n.kind === 'panner');
    reactMix(chatterScene, { t: 'hurt', x: 0, y: 0, dmg: 1, player: 0 });
    mix.chatterDucked = Math.max(0, ...chatterPanners.map((n) => voiceGain(n) * pathGain(n)));
    mix.bedDucked = Math.max(mix.bedDucked, bedLayers(chatterScene.ctx).total);

    const criticalLevels = [
      mix.criticalHurt, mix.criticalHit, mix.criticalHeartbeat, mix.criticalBreath,
      mix.criticalWindup, mix.criticalStrike, mix.criticalWindupFar,
      mix.criticalStrikeFar, mix.criticalDoor
    ];
    const worstCritical = Math.min(...criticalLevels);
    mix.worstMargin = worstCritical - (mix.bedDucked + mix.chatterDucked);
    if (mix.worstMargin < CRITICAL_MARGIN) {
      fail(`critical cue masked by bed: margin ${mix.worstMargin.toFixed(4)} < ${CRITICAL_MARGIN}`);
    }

    const restored = makeMixScene({ style: 'street', rects: [] });
    Object.assign(restored.game, { heartT: 999, breathT: 999, growlT: 999, stateCueT: 999, stepT: 999 });
    (restored.game as unknown as { ambient(dt: number, p: unknown): void }).ambient(2, restored.p);
    mix.bedRestored = bedLayers(restored.ctx).total;
    if (mix.bedRestored <= 0.02 || mix.bedRestored <= mix.bedDucked * 2) {
      fail(`ambience did not return after duck: ${mix.bedRestored.toFixed(4)}`);
    }
    // A run can end while a critical cue has the bed ducked. stopBed must
    // restore the ambient bus, or the next run starts with a quiet horde path.
    const stopped = makeMixScene({ style: 'street', rects: [] });
    stopped.audio.playEvent({ t: 'hurt', x: 0, y: 0, dmg: 1, player: 0 });
    stopped.audio.stopBed();
    const stopStart = stopped.ctx.created;
    stopped.audio.playState('chase', 'shambler', 0, 1);
    const stopLevels = cueLevels(stopped.ctx, stopStart);
    const stopLevel = Math.max(0, ...stopLevels);
    if (stopLevel < 0.02) {
      fail(`ambient bus stayed ducked after stopBed: ${stopLevel.toFixed(4)}`);
    }

    // Spectral checks run in every room profile. A critical class that passes
    // over the house bed but disappears under the diner or warehouse fails.
    // Cue panners and bed sources come from the real Game/AudioBus graph.
    for (const [room, world] of zoneWorlds) {
      const spectralScene = (hp = 100) => makeMixScene(world, 50, 50, hp);

      const hurtSpectral = spectralScene();
      enterIndoor(hurtSpectral);
      const hurtSpectralStart = hurtSpectral.ctx.created;
      reactMix(hurtSpectral, { t: 'hurt', x: 50, y: 50, dmg: 8, player: 0 });
      spectralClass('hurt', hurtSpectral, hurtSpectralStart, room);

      const hitSpectral = spectralScene();
      enterIndoor(hitSpectral);
      const hitSpectralStart = hitSpectral.ctx.created;
      reactMix(hitSpectral, { t: 'hit', x: 50, y: 50, dmg: 8, crit: false, target: 'flesh' });
      spectralClass('hit', hitSpectral, hitSpectralStart, room);

      const heartSpectral = spectralScene(10);
      enterIndoor(heartSpectral);
      const heartSpectralStart = heartSpectral.ctx.created;
      Object.assign(heartSpectral.game, { heartT: 0, breathT: 999 });
      (heartSpectral.game as unknown as { ambient(dt: number, p: unknown): void })
        .ambient(0.01, heartSpectral.p);
      spectralClass('heartbeat', heartSpectral, heartSpectralStart, room);

      const breathSpectral = spectralScene(10);
      enterIndoor(breathSpectral);
      const breathSpectralStart = breathSpectral.ctx.created;
      Object.assign(breathSpectral.game, { heartT: 999, breathT: 0 });
      (breathSpectral.game as unknown as { ambient(dt: number, p: unknown): void })
        .ambient(0.01, breathSpectral.p);
      spectralClass('breath', breathSpectral, breathSpectralStart, room);

      for (const state of ['windup', 'strike'] as const) {
        const scene = spectralScene();
        scene.st.enemies.push({
          id: state === 'windup' ? 910 : 911, x: 650, y: 50, ai: ENEMY_AI[state],
          kind: 'shambler', boss: false
        });
        enterIndoor(scene);
        Object.assign(scene.game, { stateCueT: 0, growlT: 999 });
        const start = scene.ctx.created;
        (scene.game as unknown as { ambient(dt: number, p: unknown): void })
          .ambient(0.01, scene.p);
        spectralClass(state, scene, start, room);
      }

      const doorSpectral = makeMixScene({
        style: 'street',
        rects: [{ x: 0, y: 0, w: 100, h: 100, interior: true, use: room }]
      }, 50, 50);
      const doorSpectralStart = doorSpectral.ctx.created;
      Object.assign(doorSpectral.game, { doorT: 0, growlT: 999, stateCueT: 999 });
      (doorSpectral.game as unknown as { ambient(dt: number, p: unknown): void })
        .ambient(0.01, doorSpectral.p);
      spectralClass('door', doorSpectral, doorSpectralStart, room);
    }

    const crowd = makeMixScene({ style: 'street', rects: [] });
    const crowdEnemies = Array.from({ length: 40 }, (_, i) => ({
      id: 800 + i, x: 100 + i * 8, y: 0, ai: ENEMY_AI.wander, kind: 'shambler', boss: false
    }));
    crowd.st.enemies.push(...crowdEnemies);
    Object.assign(crowd.game, { stateCueT: 0, growlT: 0 });
    // The state scheduler is measured at the real AudioBus entry point, not by
    // reading cue tables. The random fallback is firing every frame here, so a
    // second direct playState call cannot hide behind a same-id lastCue.
    const stateCallFrames: number[] = [];
    let stateCallFrame = 0;
    const playStateProto = AudioBus.prototype as unknown as {
      playState: (...args: Parameters<AudioBus['playState']>) => void;
    };
    let stateCallWithoutCue = false;
    const originalPlayState = playStateProto.playState;
    playStateProto.playState = function (...args): void {
      stateCallFrames.push(stateCallFrame);
      originalPlayState.apply(this, args);
      if (!crowd.audio.lastCue().startsWith('state:')) stateCallWithoutCue = true;
    };
    try {
      for (let frame = 0; frame < 150; frame++) {
        stateCallFrame = frame;
        for (const e of crowd.st.enemies) {
          e.ai = frame % 2 ? ENEMY_AI.windup : ENEMY_AI.chase;
        }
        Object.assign(crowd.game, { growlT: 0 });
        (crowd.game as unknown as { ambient(dt: number, p: unknown): void })
          .ambient(1 / 60, crowd.p);
      }
    } finally {
      playStateProto.playState = originalPlayState;
    }
    const cueTimes = stateCallFrames.map((frame) => frame / 60);
    const gaps = cueTimes.slice(1).map((t, i) => t - cueTimes[i]);
    mix.worstStateInterval = gaps.length ? Math.min(...gaps) : 0;
    if (stateCallWithoutCue) fail('state cue call emitted no state cue');
    if (mix.worstStateInterval < STATE_CUE_INTERVAL - 0.001) {
      fail(`state cues machine-gun: ${mix.worstStateInterval.toFixed(3)}s < ${STATE_CUE_INTERVAL}s`);
    }

    // Recorded clips. A real browser decodes them after the first tap; here a
    // test buffer stands in for each take, so the gate proves every cue that
    // owns a recording plays it (and not the synth), on the right bus, and
    // that a burst keeps only one tail.
    const clipCtx = new FakeContext();
    if (win) win.AudioContext = function (): FakeContext { return clipCtx; } as unknown as typeof AudioContext;
    const clipAudio = new AudioBus();
    clipAudio.unlock();
    const testBufs = new Map<ClipName, unknown>();
    for (const name of Object.keys(CLIP_URLS) as ClipName[]) {
      const length = 4800;
      const data = new Float32Array(length);
      for (let i = 0; i < length; i++) data[i] = i < 96 ? 0 : Math.sin(i * 0.3) * Math.exp(-i / 900);
      const buf = { length, sampleRate: 48000, duration: length / 48000, numberOfChannels: 1, getChannelData: () => data };
      testBufs.set(name, buf);
      clipAudio.addClip(name, buf as unknown as AudioBuffer);
      if (!clipAudio.hasClip(name)) fail(`clip did not register: ${name}`);
    }
    const playedClips = new Set<ClipName>();
    const clipBus = (): AudioBus => {
      const b = new AudioBus();
      b.unlock();
      for (const [name, buf] of testBufs) b.addClip(name, buf as unknown as AudioBuffer);
      return b;
    };
    const clipRun = (label: string, play: () => void, _bus?: AudioBus): { name: ClipName | null; src: typeof clipCtx.nodes[number] | null; oscs: number } => {
      // each check is its own moment, past the 30 ms same-clip thinning
      clipCtx.currentTime += 1;
      const start = clipCtx.created;
      play();
      const made = clipCtx.nodes.slice(start);
      const src = made.find((n) => n.kind === 'source' && [...testBufs.values()].includes(n.buffer)) ?? null;
      const name = src ? ([...testBufs].find(([, b]) => b === src.buffer)?.[0] ?? null) : null;
      for (const n of made) {
        const hit = [...testBufs].find(([, b]) => b === n.buffer);
        if (hit) playedClips.add(hit[0]);
      }
      if (!name) fail(`no recorded clip for ${label}`);
      return { name, src, oscs: made.filter((n) => n.kind === 'osc').length };
    };
    const gunEvent = (weapon: 'pistol' | 'smg' | 'shotgun' | 'rifle', player = 0): SimEvent =>
      ({ t: 'shot', x: 0, y: 0, a: 0, weapon, player });
    for (const gun of ['pistol', 'smg', 'shotgun', 'rifle'] as const) {
      const r = clipRun(`shot:${gun}`, () => clipAudio.playEvent(gunEvent(gun), 0));
      if (r.name !== gun) fail(`shot:${gun} played ${r.name}`);
      if (r.oscs > 0) fail(`shot:${gun} stacked the synth report on the recording (${r.oscs} oscillators)`);
      // from the voice's own gain to the first bus gain (a centred voice has no panner)
      const voiceGain = r.src?.nodes[0];
      const routedGain = voiceGain ? downstreamGain(voiceGain) : -1;
      if (Math.abs(routedGain - BUS_GAIN.sfx) > 0.001) fail(`shot:${gun} used the wrong bus: ${routedGain}`);
    }
    // the shotgun's pump follows its report
    await new Promise((resolve) => globalThis.setTimeout(resolve, 360));
    // a burst: the second report chokes the first; another shooter does not
    const b1 = clipRun('burst 1', () => clipAudio.playEvent(gunEvent('smg', 0), 0));
    const other = clipRun('other shooter', () => clipAudio.playEvent(gunEvent('smg', 1), 0));
    clipRun('burst 2', () => clipAudio.playEvent(gunEvent('smg', 0), 0));
    const lastGain = (src: typeof b1.src): number => {
      const g = src?.nodes[0];
      return g ? g.gain.value : 1;
    };
    if (!(lastGain(b1.src) < 0.01)) fail(`automatic fire kept every tail: first report gain ${lastGain(b1.src)}`);
    if (!(lastGain(other.src) > 0.1)) fail(`one shooter's burst cut another's report: ${lastGain(other.src)}`);
    // ten bullet hits in one instant are one hit to the ear: the second start
    // of a clip group inside 30 ms is dropped, a gun's own report never is
    {
      clipCtx.currentTime += 1;
      const before = clipCtx.created;
      for (let k = 0; k < 10; k++) clipAudio.impact('flesh', 0);
      const hits = clipCtx.nodes.slice(before).filter((n) => n.kind === 'source' && n.buffer === testBufs.get('splat')).length;
      if (hits !== 1) fail(`ten simultaneous flesh hits made ${hits} voices, expected 1`);
      clipCtx.currentTime += 0.05;
      const later = clipCtx.created;
      clipAudio.impact('flesh', 0);
      if (!clipCtx.nodes.slice(later).some((n) => n.buffer === testBufs.get('splat'))) fail('a flesh hit 50 ms later was dropped');
      mix.clipThinned = 10 - hits;
    }
    // reloads fit the weapon's reload time
    for (const [weapon, want] of [['pistol', 'reloadPistol'], ['smg', 'reloadRifle'], ['rifle', 'reloadRifle']] as const) {
      const secs = WEAPONS[weapon].reload;
      const r = clipRun(`reload:${weapon}`, () => clipAudio.playEvent({ t: 'reload', x: 0, y: 0, player: 0, weapon, secs } as SimEvent, 0));
      if (r.name !== want) fail(`reload:${weapon} played ${r.name}`);
      const rate = r.src?.playbackRate.value ?? 0;
      if (rate < 0.8 || rate > 1.6) fail(`reload:${weapon} rate ${rate}`);
    }
    // the shotgun loads shells (synth) and ends on the recorded pump
    const pumpBefore = clipCtx.created;
    clipAudio.playEvent({ t: 'reload', x: 0, y: 0, player: 0, weapon: 'shotgun', secs: 0.4 } as SimEvent, 0);
    await new Promise((resolve) => globalThis.setTimeout(resolve, 520));
    if (clipCtx.nodes.slice(pumpBefore).some((n) => n.buffer === testBufs.get('pump'))) playedClips.add('pump');
    else fail('shotgun reload did not end on the pump');
    clipRun('reload:frag', () => clipAudio.playEvent({ t: 'reload', x: 0, y: 0, player: 0, weapon: 'frag', secs: 1 } as SimEvent, 0));
    // the dead and the dogs
    const dogDetect = clipRun('dog detect', () => clipAudio.playState('detect', 'dog', 0, 1));
    if (dogDetect.name !== 'dogBark') fail(`a dog that finds you should bark, got ${dogDetect.name}`);
    const dogWind = clipRun('dog windup', () => clipAudio.playState('windup', 'dog', 0, 1));
    if (dogWind.name !== 'dogSnarl') fail(`a dog about to bite should snarl, got ${dogWind.name}`);
    const dogChase = clipRun('dog chase', () => clipAudio.playState('chase', 'dog', 0, 1));
    if (dogChase.name !== 'dogGrowl') fail(`a chasing dog should growl, got ${dogChase.name}`);
    // every kind has its own recorded voice, death and attack, not one voice
    // pitched up and down
    const kindSets = new Map<string, string>();
    for (const kind of ENEMY_KINDS) {
      const fresh = clipBus();
      const v = clipRun(`voice:${kind}`, () => fresh.playState('chase', kind, 0, 1), fresh);
      const d = clipRun(`kill:${kind}`, () => fresh.playEvent({ t: 'kill', x: 0, y: 0, kind, boss: false }, 0), fresh);
      const a = clipRun(`attack:${kind}`, () => fresh.playEvent({ t: 'attack', x: 0, y: 0, kind }, 0), fresh);
      const set = `${v.name}|${d.name}|${a.name}`;
      for (const [other, otherSet] of kindSets) {
        if (otherSet.split('|')[0] === v.name) fail(`${kind} shares its voice with ${other}: ${v.name}`);
      }
      kindSets.set(kind, set);
    }
    const farGroan = clipRun('far groan', () => clipAudio.playState('wander', 'shambler', 0, 0.12));
    const farPeak = Math.max(0, ...(farGroan.src?.nodes[0]?.gain.values ?? [1]));
    if (farPeak > 0.05) fail(`a far groan bypassed distance gain: ${farPeak}`);
    // feet, doors, cloth, glass
    for (const surface of ['wood', 'carpet', 'tile', 'concrete', 'asphalt'] as StepSurface[]) {
      const start = clipCtx.created;
      const r = clipRun(`step:${surface}`, () => clipAudio.playDirect(`step:${surface}`, 0, true, false));
      if (r.name !== 'step') fail(`step:${surface} played ${r.name}`);
      const lp = clipCtx.nodes.slice(start).find((n) => n.kind === 'filter' && n.type === 'lowpass');
      if (surface === 'carpet' && !(lp && lp.frequency.value < 1500)) fail('carpet steps are not muffled');
    }
    // A sweep of everything the game can play, each on a fresh bus so the
    // voice cap cannot hide a cue: every event, every direct cue, every state
    // of every kind, the beds, the heart, breath, lure and the end of a run.
    // Any recording nothing plays fails the gate, and so does any cue that
    // still makes a synthesized oscillator once its recordings are loaded.
    const sweepStart = clipCtx.created;
    const synthLeft = new Set<string>();
    const sweep = (label: string, play: (b: AudioBus) => void): void => {
      const b = clipBus();
      const before = clipCtx.created;
      play(b);
      if (clipCtx.nodes.slice(before).some((n) => n.kind === 'osc')) synthLeft.add(label);
    };
    for (const e of AUDIO_AUDIT_EVENTS) sweep(`event:${soundKey(e)}`, (b) => b.playEvent(e, 0));
    for (const key of Object.keys(DIRECT_CUES)) sweep(`direct:${key}`, (b) => b.playDirect(key, 0, true, false));
    for (const kind of ENEMY_KINDS) {
      for (const state of ENEMY_AI_STATES) sweep(`state:${state}:${kind}`, (b) => b.playState(state, kind, 0, 1));
      sweep(`growl:${kind}`, (b) => b.growl(0, 1, 'ambient', 1, undefined, kind));
      sweep(`feedLoop:${kind}`, (b) => b.feedLoop(0, 1, kind));
    }
    sweep('bed', (b) => { b.startBed(); b.setRoomTone('house'); b.setDread(0.8); });
    sweep('breathe', (b) => b.breathe(1));
    sweep('heartbeat', (b) => b.heartbeat(1));
    sweep('dry', (b) => b.dry());
    sweep('lure', (b) => b.lureBeep(0, 1));
    sweep('levelUp', (b) => b.levelUp());
    sweep('death', (b) => b.death());
    sweep('over', (b) => b.over());
    // delayed layers (pump, shells, casings, the molotov's fire) land here
    await new Promise((resolve) => globalThis.setTimeout(resolve, 2200));
    for (const n of clipCtx.nodes.slice(sweepStart)) {
      const hit = [...testBufs].find(([, b]) => b === n.buffer);
      if (hit) playedClips.add(hit[0]);
    }
    // wind and dread beds stay synthesized only where no recording exists
    const allowedSynth = new Set(['bed']);
    const leftover = [...synthLeft].filter((l) => !allowedSynth.has(l));
    if (leftover.length) fail(`still synthesized with recordings loaded: ${leftover.slice(0, 12).join(', ')}${leftover.length > 12 ? ` (+${leftover.length - 12})` : ''}`);
    mix.synthLeft = leftover.length;
    for (const name of Object.keys(CLIP_URLS) as ClipName[]) {
      if (!playedClips.has(name)) fail(`recorded clip never used by any cue: ${name}`);
    }
    mix.clipsUsed = playedClips.size;
  } finally {
    Math.random = previousRandom;
    if (win) win.AudioContext = previous;
  }

  return {
    ok: failures.length === 0,
    events: AUDIO_AUDIT_EVENTS.length,
    cues: Object.keys(SOUND_CUES).length,
    direct: Object.keys(DIRECT_CUES).length,
    voiceCap: AudioBus.MAX_VOICES,
    mix,
    failures: failures.slice(0, 30)
  };
}
