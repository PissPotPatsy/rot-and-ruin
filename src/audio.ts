import { clamp } from './core';
import { cueForEvent, DIRECT_CUES, ENEMY_STATE_CUES, type SoundBus } from './audioCoverage';
import type { EnemyAIState } from './sim/lifecycle';
import type { EnemyKind, ImpactMaterial, PickupKind, RoomZone, SimEvent, SlamKind, StepSurface, WeaponId } from './sim/types';
import { WEAPONS } from './sim/config';
import { CLIP_URLS, MUSIC_URLS, type ClipName, type MusicName } from './sfx';

/* ============================================================
   audio — recorded clips for guns, reloads, the dead, dogs, feet,
   cloth, glass and doors (CC0, inlined in the build), layered with
   synthesized hits, groans and a low bed of dread. Every recorded
   cue falls back to its synthesized version until the clips decode.
   ============================================================ */

/** One decoded take and the silence an MP3 encoder left in front of it. */
interface Clip {
  readonly buf: AudioBuffer;
  readonly lead: number;
}

/** Options for one recorded voice. */
interface ClipOpts {
  rate?: number;
  /** ± fraction of random rate change, so repeats are not identical */
  jitter?: number;
  bus?: SoundBus;
  /** low-pass in Hz (carpet, distance, a wall) */
  lp?: number;
  /** a new voice with the same key fades the last one out (automatic fire) */
  choke?: string;
  /** stop the clip after this many seconds, with a short fade */
  maxDur?: number;
  priority?: number;
}


type GunId = Exclude<WeaponId, 'frag' | 'smoke' | 'molotov' | 'knife'>;

/** The real gain of each declared bus, shared by the runtime and the audit. */
export const BUS_GAIN: Record<SoundBus, number> = {
  sfx: 0.9, ambient: 0.8, ui: 0.7, door: 0.9
};

export interface RoomToneProfile {
  readonly freq: number;
  readonly q: number;
  readonly gain: number;
  readonly rate: number;
}

/** Each trade has its own air handler, fan and duct resonance. The street has
    no room tone at all, so entering any building is an audible change. */
export const ROOM_TONES: Record<Exclude<RoomZone, 'street'>, RoomToneProfile> = {
  house: { freq: 150, q: 0.6, gain: 0.09, rate: 0.38 },
  shop: { freq: 260, q: 1.1, gain: 0.08, rate: 0.55 },
  office: { freq: 210, q: 0.8, gain: 0.1, rate: 0.46 },
  clinic: { freq: 330, q: 1.4, gain: 0.085, rate: 0.6 },
  diner: { freq: 180, q: 0.7, gain: 0.11, rate: 0.42 },
  warehouse: { freq: 110, q: 0.5, gain: 0.105, rate: 0.3 },
  hospital: { freq: 240, q: 0.9, gain: 0.09, rate: 0.5 }
};

/** The shortest gap between two state cues from the horde. */
export const STATE_CUE_INTERVAL = 0.18;

/** One acoustic signature per enemy kind. Attack bites, player hurts, kills,
    feeding and AI state growls read this table, so a dog never sounds like a
    brute and every kind keeps its own register. */
interface EnemyVoiceProfile {
  /** pitch multiplier for ambient state growls */
  readonly state: number;
  /** bite/claw band-pass centre in Hz */
  readonly bite: number;
  /** throat formant / low-pass centre in Hz */
  readonly snarl: number;
  /** 0..1 body mass, drives weight and duration */
  readonly weight: number;
  /** 0..1 wet/noisy accent, drives gurgles and spray */
  readonly wet: number;
  /** base vocal pitch in Hz */
  readonly pitch: number;
}

const ENEMY_VOICES: Record<EnemyKind, EnemyVoiceProfile> = {
  shambler: { state: 1.00, bite: 620, snarl: 520, weight: 0.45, wet: 0.12, pitch: 160 },
  runner: { state: 1.25, bite: 860, snarl: 660, weight: 0.34, wet: 0.08, pitch: 204 },
  dog: { state: 1.55, bite: 1120, snarl: 820, weight: 0.22, wet: 0.10, pitch: 246 },
  brute: { state: 0.58, bite: 300, snarl: 280, weight: 0.95, wet: 0.16, pitch: 78 },
  spitter: { state: 1.10, bite: 740, snarl: 610, weight: 0.40, wet: 0.62, pitch: 182 },
  screamer: { state: 1.70, bite: 1280, snarl: 1180, weight: 0.28, wet: 0.05, pitch: 292 },
  bloater: { state: 0.72, bite: 480, snarl: 360, weight: 0.78, wet: 0.80, pitch: 118 },
  stalker: { state: 1.40, bite: 980, snarl: 900, weight: 0.30, wet: 0.20, pitch: 228 },
  ballbag: { state: 0.45, bite: 250, snarl: 190, weight: 1.00, wet: 0.55, pitch: 60 },
  skitter: { state: 1.95, bite: 1580, snarl: 1420, weight: 0.12, wet: 0.18, pitch: 336 },
  baby: { state: 2.15, bite: 1420, snarl: 1620, weight: 0.16, wet: 0.08, pitch: 382 },
  abomination: { state: 0.38, bite: 170, snarl: 132, weight: 0.98, wet: 0.38, pitch: 44 }
};

function voiceOf(kind?: EnemyKind): EnemyVoiceProfile {
  return (kind && ENEMY_VOICES[kind]) || ENEMY_VOICES.shambler;
}

/** Event pan and distance gain. The game and the frame gate share these, so a
    test cannot pass on its own copy of the spatial mix. */
export function panForEvent(dx: number): number {
  return clamp(dx / 820, -1, 1);
}

export function nearGainForEvent(dx: number, dy: number): number {
  return clamp(1 - Math.hypot(dx, dy) / 1200, 0.12, 1);
}
/** The bed and horde bus drop to this while a critical cue plays. */
export const AMBIENCE_DUCK = 0.15;
/** Minimum measured lead a critical cue must keep over the ducked bed. */
export const CRITICAL_MARGIN = 0.005;

const SHOTS: Record<GunId, { dur: number; lp: number; gain: number; thump: number; thGain: number; crack: number }> = {
  pistol: { dur: 0.12, lp: 1600, gain: 0.30, thump: 150, thGain: 0.26, crack: 0.5 },
  smg: { dur: 0.07, lp: 1900, gain: 0.20, thump: 200, thGain: 0.12, crack: 0.35 },
  shotgun: { dur: 0.22, lp: 1000, gain: 0.40, thump: 88, thGain: 0.40, crack: 0.8 },
  rifle: { dur: 0.1, lp: 2300, gain: 0.28, thump: 185, thGain: 0.20, crack: 0.9 }
};

/* Level of each recorded cue, set against the synthesized mix it replaces.
   Measured in Chrome against the synthesized cue (loudest 50 ms): guns sit
   about 1.25x above their old synth, everything else within about 1.3x, so
   the critical-cue margins over the bed still hold. */
export const CLIP_GAIN = {
  pistol: 0.72, smg: 0.3, shotgun: 1, rifle: 0.58,
  pump: 0.06, reload: 0.08, groan: 0.1, dogGrowl: 0.13, dogBark: 0.13,
  step: 0.08, cloth: 0.1, toss: 0.1, glass: 0.12, door: 0.1,
  // second pass: the voices of each kind, the player, hits, blasts, beds
  voice: 0.13, death: 0.3, attack: 0.06, pain: 0.16, playerDeath: 0.3,
  punch: 0.023, crit: 0.066, fleshHit: 0.017, splat: 0.14, gore: 0.3,
  hitWood: 0.22, hitMetal: 0.13, hitGlass: 0.11,
  fall: 0.6, swish: 0.065, dodge: 0.02, casing: 0.012, shell: 0.06,
  boom: 0.55, boomSmall: 0.4, fire: 0.3, stomp: 0.26, slime: 0.14, bubble: 0.08, eat: 0.13,
  howl: 0.15, rise: 0.16, moan: 0.13, scream: 0.27, spit: 0.1,
  click: 0.07, bong: 0.1, confirm: 0.07, tick: 0.08, flash: 0.15, dryClick: 0.09,
  gunGrab: 0.11, coins: 0.09, latch: 0.08, leather: 0.08, creak: 0.045, beep: 0.05,
  ready: 0.05, levelUp: 0.07, heart: 0.09, breath: 0.12,
  wind: 1.7, dread: 0.9, feedLoop: 1
} as const;

/** Each kind's recorded voice, levelled against the shambler's in Chrome. */
const VOICE_LEVEL: Record<EnemyKind, number> = {
  shambler: 1, runner: 1, dog: 1, brute: 0.53, spitter: 0.63, screamer: 0.8,
  bloater: 1, stalker: 1.15, ballbag: 0.58, skitter: 1.7, baby: 0.9, abomination: 0.61
};

/** Seconds within which a second start of the same clip group is dropped. */
export const CLIP_MIN_GAP = 0.03;

/** The music's own level under the master volume. */
export const MUSIC_GAIN = { menu: 0.42, game: 0.3 } as const;
/** First in-game theme after this many seconds of play, then every gap. */
export const MUSIC_FIRST = 50;
export const MUSIC_GAP: readonly [number, number] = [150, 240];

const KIND_CLIP: Record<EnemyKind, string> = {
  shambler: 'Shambler', runner: 'Runner', dog: 'Dog', brute: 'Brute', spitter: 'Spitter',
  screamer: 'Screamer', bloater: 'Bloater', stalker: 'Stalker', ballbag: 'Ballbag',
  skitter: 'Skitter', baby: 'Baby', abomination: 'Abomination'
};

/** The recorded group for one kind: v = voice, d = death, a = attack. */
export function kindClip(part: 'v' | 'd' | 'a', kind?: EnemyKind): ClipName | null {
  const k = kind ?? 'shambler';
  if (k === 'dog') return part === 'v' ? 'dogGrowl' : part === 'a' ? 'dogSnarl' : 'dDog';
  const name = `${part}${KIND_CLIP[k]}`;
  return name in CLIP_URLS ? name as ClipName : null;
}

export class AudioBus {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  /** one-shot effects and UI go through this, not straight to master */
  private sfx: GainNode | null = null;
  private sfxFilter: BiquadFilterNode | null = null;
  /** A door has its own lowpass so the exit clip stays indoor while the room
      mix returns to the street. */
  private doorFilter: BiquadFilterNode | null = null;
  private ambientBus: GainNode | null = null;
  private uiBus: GainNode | null = null;
  private indoorMix = false;
  /** last wind target, so a per-frame setRoomTone call does not rewrite it */
  private windIndoor = false;
  /** voices currently alive; the horde cannot grow the graph without bound */
  private voices = 0;
  private lastCueId = '';
  /** per-event distance gain and routing, restored after each event */
  private eventGain = 1;
  private eventBus: SoundBus = 'sfx';
  /** The declared bus of the direct cue currently playing. */
  private directBus: SoundBus = 'sfx';
  private voicePriority = 0;
  private readonly tails = new Set<ReturnType<typeof setTimeout>>();
  static readonly MAX_VOICES = 56;
  private bed: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private drone: AudioScheduledSourceNode | null = null;
  private droneGain: GainNode | null = null;
  private droneScale = 1;
  private wind: AudioBufferSourceNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  /** the recorded wind is quieter than the noise it replaces */
  private windScale = 1;
  /** the slow filter sweep on the wind; stopped with the wind */
  private windLfo: OscillatorNode | null = null;
  private lfoGain: GainNode | null = null;
  /** a quiet air-handler hum that only runs inside a building */
  private room: AudioBufferSourceNode | null = null;
  private roomFilter: BiquadFilterNode | null = null;
  private roomGain: GainNode | null = null;
  private roomOn = false;
  private roomZone: RoomZone = 'street';
  private duckT = 0;
  private ducked = false;
  private enabled = true;
  private volume = 0.8;
  /** last dread target sent to the drone, so a steady mix is not re-scheduled */
  private dread = -1;
  /** the positional rending loop owned by the corpse being eaten */
  private feedSrc: AudioBufferSourceNode | null = null;
  private feedFilter: BiquadFilterNode | null = null;
  private feedGain: GainNode | null = null;
  private feedPan: StereoPannerNode | null = null;
  private feedLfo: OscillatorNode | null = null;
  private feedLfoGain: GainNode | null = null;
  private feedOn = false;
  private feedChew = false;
  private feedKind?: EnemyKind;
  /** decoded recordings by name; empty until the first tap has decoded them */
  private readonly clips = new Map<ClipName, Clip[]>();
  private clipsLoading = false;
  /** when each clip group last started, so a crowd cannot stack one sound */
  private readonly clipAt = new Map<ClipName, number>();
  /** the last voice for each choke key, so a burst keeps only one tail */
  private readonly chokes = new Map<string, { src: AudioBufferSourceNode; g: GainNode }>();
  private musicOn = true;
  private musicEl: HTMLAudioElement | null = null;
  private musicName: MusicName | null = null;
  private musicGain: GainNode | null = null;
  private musicNode: MediaElementAudioSourceNode | null = null;
  /** seconds of play until the in-game theme comes back */
  private musicWait = MUSIC_FIRST;

  /** True while the wet rending loop is running. The frame harness reads it
      to prove the loop stops when the corpse is consumed. */
  get feedLooping(): boolean {
    return this.feedOn;
  }

  /** Current pan and loop level. The frame gate reads the real graph to prove
      the meal follows the eater and falls off with distance. */
  get feedMix(): { pan: number; gain: number } {
    return {
      pan: this.feedPan?.pan.value ?? 0,
      gain: this.feedGain?.gain.value ?? 0
    };
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
    if (!on) this.stopMusic(0.2);
    if (this.master) this.master.gain.value = on ? 0.5 * this.volume : 0;
  }

  setVolume(v: number): void {
    this.volume = clamp(v, 0, 1);
    if (this.master) this.master.gain.value = this.enabled ? 0.5 * this.volume : 0;
  }

  unlock(): void {
    if (typeof window === 'undefined') return;
    if (!this.ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      try {
        // Every recording is cut at 32 kHz, so a 32 kHz context loses nothing
        // and mixes a third fewer samples than a 48 kHz one: less work for the
        // audio thread and a third less memory for the decoded clips. A browser
        // that refuses the rate gets its own default.
        try {
          this.ctx = new AC({ sampleRate: 32000, latencyHint: 'interactive' });
        } catch {
          this.ctx = new AC();
        }
        this.master = this.ctx.createGain();
        this.master.gain.value = this.enabled ? 0.5 * this.volume : 0;
        this.master.connect(this.ctx.destination);
        // Sfx and UI share one bus. A lowpass on it is the indoor mix: the
        // same shots are duller behind a wall, and the ambience stays separate.
        this.sfxFilter = this.ctx.createBiquadFilter();
        this.sfxFilter.type = 'lowpass';
        this.sfxFilter.frequency.value = this.indoorMix ? 3800 : 18000;
        this.sfx = this.ctx.createGain();
        this.sfx.gain.value = BUS_GAIN.sfx;
        this.sfxFilter.connect(this.sfx);
        this.sfx.connect(this.master);
        this.doorFilter = this.ctx.createBiquadFilter();
        this.doorFilter.type = 'lowpass';
        this.doorFilter.frequency.value = 18000;
        this.doorFilter.connect(this.sfxFilter);
        this.ambientBus = this.ctx.createGain();
        this.ambientBus.gain.value = BUS_GAIN.ambient;
        this.ambientBus.connect(this.master);
        this.uiBus = this.ctx.createGain();
        this.uiBus.gain.value = BUS_GAIN.ui;
        this.uiBus.connect(this.master);

        const len = Math.floor(this.ctx.sampleRate * 1.2);
        this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
        const d = this.noiseBuf.getChannelData(0);
        let last = 0;
        for (let i = 0; i < len; i++) {
          const white = Math.random() * 2 - 1;
          last = last * 0.86 + white * 0.14;
          d[i] = last * 2.4;
        }
        this.bed = this.ctx.createGain();
        this.bed.gain.value = 0;
        this.bed.connect(this.master);
      } catch {
        this.ctx = null;
      }
      this.loadClips();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      // a refused resume (no gesture yet) is retried on the next tap
      this.ctx.resume().catch(() => { /* still suspended */ });
    }
  }

  /** Low wind + a sub drone, started once per run. */
  startBed(): void {
    this.unlock();
    const c = this.ctx;
    if (!c || !this.bed || !this.noiseBuf || this.wind) return;
    const src = c.createBufferSource();
    // the recorded wind when it has decoded, filtered noise until then
    const windRec = this.loopBuf('windLoop');
    src.buffer = windRec ?? this.noiseBuf;
    src.loop = true;
    const bp = c.createBiquadFilter();
    bp.type = windRec ? 'lowpass' : 'bandpass';
    bp.frequency.value = windRec ? 1400 : 380;
    bp.Q.value = windRec ? 0.5 : 0.6;
    this.windFilter = bp;
    const lfo = c.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = 0.07;
    const lfoGain = c.createGain();
    lfoGain.gain.value = 190;
    lfo.connect(lfoGain);
    lfoGain.connect(bp.frequency);
    lfo.start();
    this.windLfo = lfo;
    this.lfoGain = lfoGain;
    const windGain = c.createGain();
    this.windScale = windRec ? CLIP_GAIN.wind : 1;
    windGain.gain.value = 0.16 * this.windScale;
    src.connect(bp);
    bp.connect(windGain);
    windGain.connect(this.bed);
    src.start();
    this.wind = src;
    this.windGain = windGain;

    // Dread: a slowed, low-passed moan under everything when it has decoded;
    // a low sine until then. setDread drives its level either way.
    const dreadRec = this.loopBuf('dreadLoop');
    const og = c.createGain();
    if (dreadRec) {
      const d = c.createBufferSource();
      d.buffer = dreadRec;
      d.loop = true;
      d.playbackRate.value = 0.5;
      const lp = c.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 520;
      this.droneScale = CLIP_GAIN.dread;
      og.gain.value = 0.1 * this.droneScale;
      d.connect(lp);
      lp.connect(og);
      d.start();
      this.drone = d;
    } else {
      const osc = c.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = 46;
      this.droneScale = 1;
      og.gain.value = 0.1;
      osc.connect(og);
      osc.start();
      this.drone = osc;
    }
    og.connect(this.bed);
    this.droneGain = og;
    this.windIndoor = false;
    this.dread = -1;
    this.ducked = false;
    this.duckT = 0;

    this.bed.gain.setTargetAtTime(1, c.currentTime, 3);
  }

  stopBed(): void {
    // A death or a retry must tear the indoor bed down at once. Leaving the
    // source connected to the gain kept the old node alive under the next run.
    this.stopFeedLoop(true);
    this.clearTails();
    this.stopRoomTone(true);
    this.ducked = false;
    this.duckT = 0;
    if (this.ctx && this.ambientBus) {
      this.ambientBus.gain.setTargetAtTime(BUS_GAIN.ambient, this.ctx.currentTime, 0.04);
    }
    if (!this.ctx || !this.bed) return;
    const c = this.ctx;
    this.bed.gain.cancelScheduledValues(c.currentTime);
    this.bed.gain.setValueAtTime(0, c.currentTime);
    for (const n of [this.wind, this.drone, this.windLfo]) {
      if (!n) continue;
      try { n.stop(0); } catch { /* already stopped */ }
      try { n.disconnect(); } catch { /* already gone */ }
    }
    for (const n of [this.windFilter, this.windGain, this.lfoGain, this.droneGain]) {
      try { n?.disconnect(); } catch { /* already gone */ }
    }
    this.wind = null;
    this.windFilter = null;
    this.windGain = null;
    this.windLfo = null;
    this.lfoGain = null;
    this.drone = null;
    this.droneGain = null;
    this.dread = -1;
  }

  /** A floor or building change ends the old acoustic scene: pending tails
      must not fire into the new floor. */
  endScene(): void {
    this.stopFeedLoop(true);
    this.clearTails();
    this.stopRoomTone(true);
    this.setIndoorMix(false);
    this.ducked = false;
    this.duckT = 0;
    this.setDuck(false);
  }

  /** Restore the bed after a critical cue's duck window. Game.ambient ticks it. */
  tick(dt: number): void {
    if (!this.ducked) return;
    this.duckT -= dt;
    if (this.duckT <= 0) this.setDuck(false);
  }

  /** Drop the bed and horde bus under a critical cue. Repeated cues extend the
      window instead of stacking gain changes. */
  duck(seconds = 0.35): void {
    if (!this.ctx) return;
    this.duckT = Math.max(this.duckT, seconds);
    if (this.ducked) return;
    this.ducked = true;
    this.setDuck(true);
  }

  private setDuck(on: boolean): void {
    const c = this.ctx;
    if (!c) return;
    const level = on ? AMBIENCE_DUCK : 1;
    this.bed?.gain.setTargetAtTime(level, c.currentTime, 0.04);
    this.ambientBus?.gain.setTargetAtTime(BUS_GAIN.ambient * level, c.currentTime, 0.04);
  }

  /** A low air-handler bed under an indoor scene. Safe to call every frame. */
  setRoomTone(zone: RoomZone): void {
    const indoors = zone !== 'street';
    this.setIndoorMix(indoors);
    // Wind inside a building is muffled and lower; the room tone takes its
    // place. The street restores the full wind bed.
    if (this.windGain && this.ctx && this.windIndoor !== indoors) {
      this.windIndoor = indoors;
      this.windGain.gain.setTargetAtTime((indoors ? 0.08 : 0.16) * this.windScale, this.ctx.currentTime, 0.35);
    }
    if (!indoors) {
      if (this.roomOn || this.room) this.stopRoomTone();
      this.roomZone = 'street';
      return;
    }
    const c = this.ctx;
    // before the first gesture there is no context: leave the zone set so the
    // next call after unlock can still start the room tone
    if (!c || !this.bed || !this.noiseBuf) {
      this.roomZone = zone;
      return;
    }
    if (this.roomOn && this.roomZone === zone) return;
    this.roomZone = zone;
    const profile = ROOM_TONES[zone];
    if (!this.room) {
      const src = c.createBufferSource();
      // the wind outside, heard through the walls, when it has decoded
      src.buffer = this.loopBuf('windLoop') ?? this.noiseBuf;
      src.loop = true;
      src.playbackRate.value = profile.rate;
      const bq = c.createBiquadFilter();
      bq.type = 'bandpass';
      bq.frequency.value = profile.freq;
      bq.Q.value = profile.q;
      const gain = c.createGain();
      gain.gain.value = 0;
      src.connect(bq);
      bq.connect(gain);
      gain.connect(this.bed);
      src.start();
      this.room = src;
      this.roomFilter = bq;
      this.roomGain = gain;
    }
    this.roomOn = true;
    this.roomFilter?.frequency.setTargetAtTime(profile.freq, c.currentTime, 0.35);
    this.roomFilter?.Q.setTargetAtTime(profile.q, c.currentTime, 0.35);
    this.room?.playbackRate.setTargetAtTime(profile.rate, c.currentTime, 0.35);
    const roomScale = this.room && this.room.buffer !== this.noiseBuf ? CLIP_GAIN.wind : 1;
    this.roomGain?.gain.setTargetAtTime(profile.gain * roomScale, c.currentTime, 0.5);
  }

  /** Compatibility wrapper for the run-reset paths. */
  setRoom(on: boolean): void {
    this.setRoomTone(on ? 'house' : 'street');
  }

  private busNode(bus: SoundBus): AudioNode | null {
    if (bus === 'ui') return this.uiBus;
    if (bus === 'ambient') return this.ambientBus;
    if (bus === 'door') return this.doorFilter;
    return this.sfxFilter;
  }

  private later(fn: () => void, ms: number): void {
    const id = globalThis.setTimeout(() => {
      this.tails.delete(id);
      fn();
    }, ms);
    this.tails.add(id);
  }

  private clearTails(): void {
    for (const id of this.tails) globalThis.clearTimeout(id);
    this.tails.clear();
  }

  private withGain(gain: number, fn: () => void): void {
    const old = this.eventGain;
    this.eventGain = clamp(gain, 0.04, 1);
    try { fn(); } finally { this.eventGain = old; }
  }

  private setIndoorMix(on: boolean): void {
    if (this.indoorMix === on) return;
    this.indoorMix = on;
    const c = this.ctx;
    if (c && this.sfxFilter) {
      this.sfxFilter.frequency.setTargetAtTime(on ? 3800 : 18000, c.currentTime, 0.12);
    }
  }

  /** One-shot voice count for the cap audit and for leak checks. */
  activeVoices(): number { return this.voices; }
  lastCue(): string { return this.lastCueId; }

  private beginVoice(dur: number, priority = this.voicePriority): boolean {
    // Critical cues may use a small reserve above the normal cap. A horde can
    // fill the 56 normal voices, but never silence the player's last hit.
    const cap = AudioBus.MAX_VOICES + (priority > 0 ? 8 : 0);
    if (this.voices >= cap) return false;
    this.voices++;
    const release = (): void => { this.voices = Math.max(0, this.voices - 1); };
    globalThis.setTimeout(release, Math.max(20, (dur + 0.05) * 1000));
    return true;
  }

  stopRoomTone(immediate = false): void {
    this.roomOn = false;
    this.roomZone = 'street';
    const c = this.ctx;
    const src = this.room;
    const filter = this.roomFilter;
    const gain = this.roomGain;
    // clear the slots first: a retry can call startBed before a delayed
    // onended callback runs, and that callback must not clear the new source
    this.room = null;
    this.roomFilter = null;
    this.roomGain = null;
    if (!c || !src) return;
    const t = c.currentTime;
    if (gain) {
      gain.gain.cancelScheduledValues(t);
      if (immediate) gain.gain.setValueAtTime(0, t);
      else gain.gain.setTargetAtTime(0, t, 0.2);
    }
    try { src.stop(immediate ? t : t + 0.25); } catch { /* already stopped */ }
    const release = (): void => {
      try { src.disconnect(); } catch { /* already gone */ }
      try { filter?.disconnect(); } catch { /* already gone */ }
      try { gain?.disconnect(); } catch { /* already gone */ }
    };
    if (immediate) release();
    else src.onended = release;
  }

  /** The first take of a recorded loop, for a bed that loops it. */
  private loopBuf(name: ClipName): AudioBuffer | null {
    return this.clips.get(name)?.[0]?.buf ?? null;
  }

  /** Music on or off from the settings. */
  setMusic(on: boolean): void {
    this.musicOn = on;
    if (!on) this.stopMusic(0.4);
  }

  /** Which theme the screen wants. Called every frame with the frame time:
      'menu' loops the title theme, 'play' brings the game theme back every
      few minutes of play, 'hold' (paused, level-up) keeps what is playing. */
  music(scene: 'menu' | 'play' | 'hold', dt: number): void {
    if (!this.ctx || !this.musicOn || !this.enabled || typeof Audio === 'undefined') return;
    if (scene === 'menu') {
      this.musicWait = MUSIC_FIRST;
      if (this.musicName !== 'menu') this.startMusic('menu', true);
      return;
    }
    if (scene === 'hold') return;
    if (this.musicName === 'menu') this.stopMusic(1.5);
    if (this.musicName === 'game') {
      if (this.musicEl && this.musicEl.ended) this.stopMusic(0);
      return;
    }
    this.musicWait -= dt;
    if (this.musicWait <= 0) {
      this.musicWait = MUSIC_GAP[0] + Math.random() * (MUSIC_GAP[1] - MUSIC_GAP[0]);
      this.startMusic('game', false);
    }
  }

  /** The music name now playing, for the audit and the frame harness. */
  get musicPlaying(): MusicName | null {
    return this.musicName;
  }

  private startMusic(name: MusicName, loop: boolean): void {
    const c = this.ctx;
    if (!c || !this.master) return;
    this.stopMusic(0.6);
    try {
      const el = new Audio(MUSIC_URLS[name]);
      el.loop = loop;
      el.preload = 'auto';
      // Through a gain node, because iOS ignores an element's own volume.
      const node = c.createMediaElementSource(el);
      const g = c.createGain();
      g.gain.setValueAtTime(0.0001, c.currentTime);
      g.gain.setTargetAtTime(MUSIC_GAIN[name], c.currentTime, 0.8);
      node.connect(g);
      g.connect(this.master);
      el.play().catch(() => { /* not allowed yet: the next tap retries */ this.musicName = null; });
      this.musicEl = el;
      this.musicNode = node;
      this.musicGain = g;
      this.musicName = name;
    } catch {
      this.musicName = null;
    }
  }

  private stopMusic(fade: number): void {
    const c = this.ctx;
    const el = this.musicEl;
    const g = this.musicGain;
    const node = this.musicNode;
    this.musicEl = null;
    this.musicGain = null;
    this.musicNode = null;
    this.musicName = null;
    if (!el) return;
    const end = (): void => {
      try { el.pause(); } catch { /* gone */ }
      try { node?.disconnect(); } catch { /* gone */ }
      try { g?.disconnect(); } catch { /* gone */ }
    };
    if (c && g && fade > 0) {
      g.gain.cancelScheduledValues(c.currentTime);
      g.gain.setTargetAtTime(0.0001, c.currentTime, fade / 3);
      globalThis.setTimeout(end, fade * 1000 + 50);
    } else end();
  }

  /** True once at least one take of this clip has decoded. */
  hasClip(name: ClipName): boolean {
    return (this.clips.get(name)?.length ?? 0) > 0;
  }

  /** Decode every recording once. A browser that cannot decode keeps the
      synthesized sounds; nothing waits on this. */
  private loadClips(): void {
    const c = this.ctx;
    if (!c || this.clipsLoading || typeof c.decodeAudioData !== 'function' || typeof fetch !== 'function') return;
    this.clipsLoading = true;
    for (const name of Object.keys(CLIP_URLS) as ClipName[]) {
      for (const url of CLIP_URLS[name]) {
        fetch(url)
          .then((r) => r.arrayBuffer())
          .then((data) => new Promise<AudioBuffer>((resolve, reject) => {
            // the callback form also works on older Safari
            const p = c.decodeAudioData(data, resolve, reject) as Promise<AudioBuffer> | undefined;
            p?.catch?.(reject);
          }))
          .then((buf) => this.addClip(name, buf))
          .catch(() => { /* this take stays synthesized */ });
      }
    }
  }

  /** Register a decoded take. Public so the audit can hand in test buffers. */
  addClip(name: ClipName, buf: AudioBuffer): void {
    // An MP3 decoder may leave the encoder's padding in front: skip to the
    // first real sound so a shot is not late.
    const d = buf.getChannelData(0);
    let i = 0;
    while (i < d.length && Math.abs(d[i]) < 0.01) i++;
    const lead = i >= d.length ? 0 : Math.max(0, i - Math.floor(buf.sampleRate * 0.002)) / buf.sampleRate;
    const list = this.clips.get(name) ?? [];
    list.push({ buf, lead });
    this.clips.set(name, list);
  }

  /** Play one recorded take. Returns false when the clip is not ready, so the
      caller plays its synthesized version instead. */
  private clip(name: ClipName, pan = 0, gain = 1, o: ClipOpts = {}): boolean {
    const c = this.ctx;
    const list = this.clips.get(name);
    if (!c || !list || !list.length) return false;
    const target = this.busNode(o.bus ?? this.eventBus);
    if (!target) return false;
    // The same recording twice inside 30 ms is one sound to the ear: ten bullet
    // hits in one frame of a horde fight cost ten voices for nothing. A choked
    // voice (a gun) is already one per shooter and is never thinned.
    if (!o.choke) {
      const last = this.clipAt.get(name);
      if (last !== undefined && c.currentTime - last < CLIP_MIN_GAP && c.currentTime >= last) return true;
      this.clipAt.set(name, c.currentTime);
    }
    const take = list[Math.floor(Math.random() * list.length) % list.length];
    const rate = Math.max(0.25, (o.rate ?? 1) * (1 + (o.jitter ?? 0) * (Math.random() * 2 - 1)));
    const full = (take.buf.duration - take.lead) / rate;
    const dur = o.maxDur ? Math.min(full, o.maxDur) : full;
    // A capped voice is dropped, the same as a synthesized one: the cue is
    // still handled, so the caller must not stack the fallback on top.
    if (!this.beginVoice(dur, o.priority ?? this.voicePriority)) return true;
    const t = c.currentTime;
    const src = c.createBufferSource();
    src.buffer = take.buf;
    src.playbackRate.value = rate;
    const g = c.createGain();
    const level = Math.max(0.0001, gain * this.eventGain);
    g.gain.setValueAtTime(level, t);
    if (o.maxDur && o.maxDur < full) {
      g.gain.setTargetAtTime(0.0001, t + Math.max(0, o.maxDur - 0.08), 0.03);
    }
    let head: AudioNode = g;
    src.connect(g);
    if (o.lp) {
      const f = c.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = o.lp;
      g.connect(f);
      head = f;
    }
    // a centred voice (the survivor's own gun, feet and hands) needs no panner
    if (Math.abs(pan) < 0.02) {
      head.connect(target);
    } else {
      const p = c.createStereoPanner();
      p.pan.value = clamp(pan, -1, 1);
      head.connect(p);
      p.connect(target);
    }
    if (o.choke) {
      const prev = this.chokes.get(o.choke);
      if (prev) {
        // the last report keeps its crack, loses its tail under the new one
        try { prev.g.gain.cancelScheduledValues(t); } catch { /* fake or gone */ }
        prev.g.gain.setTargetAtTime(0.0001, t, 0.015);
        try { prev.src.stop(t + 0.08); } catch { /* already stopped */ }
      }
      const key = o.choke;
      this.chokes.set(key, { src, g });
      src.onended = (): void => {
        if (this.chokes.get(key)?.src === src) this.chokes.delete(key);
      };
    }
    src.start(t, take.lead);
    src.stop(t + dur + 0.03);
    return true;
  }

  private noise(
    dur: number, freq: number, gain: number, type: BiquadFilterType = 'lowpass',
    pan = 0, q = 1, bus: SoundBus = this.eventBus
  ): void {
    const c = this.ctx;
    const target = this.busNode(bus);
    if (!c || !this.noiseBuf || !target) return;
    if (!this.beginVoice(dur)) return;
    const t = c.currentTime;
    const src = c.createBufferSource();
    src.buffer = this.noiseBuf;
    src.playbackRate.value = 0.7 + Math.random() * 0.6;
    const f = c.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = c.createGain();
    const level = Math.max(0.0001, gain * this.eventGain);
    g.gain.setValueAtTime(level, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    const p = c.createStereoPanner();
    p.pan.value = clamp(pan, -1, 1);
    src.connect(f);
    f.connect(g);
    g.connect(p);
    p.connect(target);
    src.start(t);
    src.stop(t + dur + 0.03);
  }

  private tone(
    f0: number, dur: number, gain: number, type: OscillatorType = 'sine',
    f1?: number, pan = 0, bus: SoundBus = this.eventBus
  ): void {
    const c = this.ctx;
    const target = this.busNode(bus);
    if (!c || !target) return;
    if (!this.beginVoice(dur)) return;
    const t = c.currentTime;
    const o = c.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    if (f1) o.frequency.exponentialRampToValueAtTime(Math.max(18, f1), t + dur);
    const g = c.createGain();
    const level = Math.max(0.0001, gain * this.eventGain);
    g.gain.setValueAtTime(level, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    const p = c.createStereoPanner();
    p.pan.value = clamp(pan, -1, 1);
    o.connect(g);
    g.connect(p);
    p.connect(target);
    o.start(t);
    o.stop(t + dur + 0.03);
  }

  /** A gunshot. `shooter` keys the choke: in a burst each new report cuts the
      last one's tail, so automatic fire stays a rattle, not a wash. */
  shot(id: GunId, pan = 0, gain = 1, shooter = 'p0'): void {
    const s = SHOTS[id];
    this.unlock();
    const recorded = this.clip(id, pan, CLIP_GAIN[id], { jitter: 0.03, choke: `gun:${shooter}` });
    if (!recorded) {
      this.noise(s.dur, s.lp, s.gain, 'lowpass', pan);
      this.tone(s.thump, s.dur * 1.5, s.thGain, 'triangle', s.thump * 0.4, pan);
      this.noise(s.dur * 0.4, 4200, s.gain * s.crack * 0.5, 'highpass', pan);
    }
    if (!this.ctx) return;
    if (id === 'shotgun') {
      // the pump cycles after the report, then the empty hull hits the street
      this.later(() => this.withGain(gain, () => {
        if (this.clip('pump', pan, CLIP_GAIN.pump, { jitter: 0.04 })) return;
        this.noise(0.05, 900, 0.11, 'bandpass', pan, 2.4);
        this.tone(140, 0.05, 0.06, 'square', 90, pan);
      }), recorded ? 300 : 190);
    } else {
      // a spent case ticks away from the shooter
      this.later(() => this.withGain(gain, () => {
        if (this.clip('casing', pan * 1.4, CLIP_GAIN.casing, { rate: 1.8, jitter: 0.1 })) return;
        this.noise(0.016, 5200, 0.022, 'highpass', pan * 1.4);
        this.tone(2400, 0.012, 0.008, 'sine', 1600, pan * 1.4);
      }), 160 + Math.random() * 120);
    }
    if (id === 'rifle' && !recorded) {
      // a short tail off the far side of the street
      this.later(() => this.withGain(gain, () => this.noise(0.28, 720, 0.05, 'lowpass', pan * 1.3)), 120);
    }
  }

  /** A boot on wood, carpet, tile, concrete or wet asphalt. */
  step(pan = 0, indoors = false, sprint = false, surface?: StepSurface): void {
    this.unlock();
    if (!this.ctx) return;
    const s = surface ?? (indoors ? 'concrete' : 'asphalt');
    const loud = sprint ? 1.25 : 1;
    const soft = s === 'carpet';
    const wood = s === 'wood';
    const tile = s === 'tile';
    const asphalt = s === 'asphalt';
    // the recorded boot, darker on carpet, brighter on tile
    const rate = soft ? 0.86 : wood ? 0.94 : tile ? 1.12 : asphalt ? 0.98 : 1.04;
    if (this.clip('step', pan, CLIP_GAIN.step * loud * (soft ? 0.55 : 1), {
      bus: this.directBus, rate, jitter: 0.06, lp: soft ? 900 : asphalt ? 5200 : undefined
    })) return;
    const freq = soft ? 120 : wood ? 180 : tile ? 520 : asphalt ? 240 : 300;
    const gain = soft ? 0.045 : wood ? 0.075 : tile ? 0.08 : asphalt ? 0.075 : 0.07;
    this.noise(soft ? 0.045 : 0.06, freq, gain * loud, 'lowpass', pan, 0.8, this.directBus);
    this.tone(soft ? 70 : wood ? 90 : tile ? 130 : asphalt ? 78 : 112,
      0.05, (soft ? 0.025 : 0.035) * loud, 'sine',
      soft ? 48 : wood ? 60 : tile ? 82 : asphalt ? 48 : 70, pan, this.directBus);
    if (tile) this.noise(0.022, 2400, 0.02 * loud, 'bandpass', pan, 3, this.directBus);
    if (wood) this.tone(220, 0.035, 0.018 * loud, 'triangle', 140, pan, this.directBus);
    if (asphalt) this.noise(0.03, 900, 0.015 * loud, 'highpass', pan, 1.4, this.directBus);
  }

  /** A heavy fire door. The door filter is set per use, so an exit keeps the
      indoor lowpass after the street mix returns. */
  door(pan = 0, gain = 1, indoors = true): void {
    this.unlock();
    if (!this.ctx) return;
    const bus = this.directBus;
    this.doorFilter?.frequency.setTargetAtTime(indoors ? 3800 : 18000, this.ctx.currentTime, 0.02);
    if (this.clip('door', pan, CLIP_GAIN.door, { bus, jitter: 0.04 })) return;
    this.noise(0.22, 300, 0.15, 'lowpass', pan, 0.8, bus);
    this.tone(190, 0.34, 0.07, 'sawtooth', 84, pan, bus);
    this.later(() => this.withGain(gain, () => {
      this.noise(0.07, 210, 0.2, 'lowpass', pan, 1, bus);
      this.tone(62, 0.09, 0.13, 'sine', 40, pan, bus);
    }), 230);
  }

  /** Two soft notes: the lift has arrived. */
  elevator(gain = 1): void {
    this.unlock();
    if (!this.ctx) return;
    const bus = this.directBus;
    if (this.clip('bong', 0, CLIP_GAIN.bong, { bus })) return;
    this.tone(660, 0.18, 0.08, 'sine', 660, 0, bus);
    this.later(() => this.withGain(gain, () => this.tone(880, 0.26, 0.075, 'sine', 880, 0, bus)), 190);
    this.noise(0.18, 520, 0.03, 'lowpass', 0, 2, bus);
  }

  /** Cash on the counter and steel off the rack. */
  buy(gain = 1): void {
    this.unlock();
    if (!this.ctx) return;
    if (this.clip('coins', 0, CLIP_GAIN.coins * 2, { jitter: 0.04 })) {
      this.later(() => this.withGain(gain, () => { this.clip('gunGrab', 0, CLIP_GAIN.gunGrab, { jitter: 0.05 }); }), 140);
      return;
    }
    this.tone(1180, 0.06, 0.06, 'square', 900);
    this.tone(1560, 0.1, 0.05, 'triangle', 1200);
    this.later(() => this.withGain(gain, () => {
      this.noise(0.12, 2600, 0.1, 'bandpass', 0, 1.8);
      this.tone(420, 0.12, 0.05, 'square', 260);
    }), 90);
  }

  /** A body hitting the floor: weight, cloth, and a wet settle. */
  /** A feeding/rending loop that follows the eater. Level and pan are set
      from each positional tick, so walking off the body fades the meal out. */
  feedLoop(pan = 0, gain = 1, kind?: EnemyKind): void {
    const c = this.ctx;
    const target = this.busNode('sfx');
    const level = clamp(gain, 0.02, 1) * 0.2;
    if (!c || !this.noiseBuf || !target) return;
    // The continuous chew keeps the eater's voice: heavy mouths pulse slower
    // and lower, small fast mouths chatter higher.
    const v = voiceOf(kind);
    const rate = clamp(0.55 + v.state * 0.22, 0.5, 1.15);
    const chewHz = Math.max(120, v.snarl * 0.82);
    const lfoHz = 2.2 + v.weight * 1.4;
    if (!this.feedOn) {
      const src = c.createBufferSource();
      // recorded chewing when it has decoded; the voice still sets its rate
      const chew = this.loopBuf('feedLoop');
      src.buffer = chew ?? this.noiseBuf;
      src.loop = true;
      src.playbackRate.value = chew ? clamp(0.7 + v.state * 0.18, 0.6, 1.3) : rate;
      const filter = c.createBiquadFilter();
      filter.type = chew ? 'lowpass' : 'bandpass';
      filter.frequency.value = chew ? 3200 : chewHz;
      filter.Q.value = chew ? 0.7 : 1.15;
      const wet = c.createGain();
      wet.gain.value = 0;
      const p = c.createStereoPanner();
      p.pan.value = clamp(pan, -1, 1);
      src.connect(filter);
      filter.connect(wet);
      wet.connect(p);
      p.connect(target);
      src.start();
      // A slow chew pulses the wet noise instead of leaving a steady hiss.
      // The recorded chewing has its own rhythm and needs no pulse.
      let lfo: OscillatorNode | null = null;
      let depth: GainNode | null = null;
      if (!chew) {
        lfo = c.createOscillator();
        lfo.type = 'sine';
        lfo.frequency.value = lfoHz;
        depth = c.createGain();
        depth.gain.value = level * 0.5;
        lfo.connect(depth);
        depth.connect(wet.gain);
        lfo.start();
      }
      this.feedChew = !!chew;
      this.feedSrc = src;
      this.feedFilter = filter;
      this.feedGain = wet;
      this.feedPan = p;
      this.feedLfo = lfo;
      this.feedLfoGain = depth;
      this.feedOn = true;
      this.feedKind = kind;
    } else if (kind && kind !== this.feedKind) {
      // Two meals at once: follow whichever eater owns the current tick.
      this.feedKind = kind;
      if (this.feedSrc) this.feedSrc.playbackRate.value = this.feedChew ? clamp(0.7 + v.state * 0.18, 0.6, 1.3) : rate;
      if (this.feedFilter && !this.feedChew) this.feedFilter.frequency.value = chewHz;
      if (this.feedLfo) this.feedLfo.frequency.value = lfoHz;
    }
    const t = c.currentTime;
    this.feedGain?.gain.setTargetAtTime(level * (this.feedChew ? CLIP_GAIN.feedLoop : 1), t, 0.09);
    this.feedLfoGain?.gain.setTargetAtTime(level * 0.5, t, 0.09);
    this.feedPan?.pan.setTargetAtTime(clamp(pan, -1, 1), t, 0.08);
  }

  /** Fade and tear down the feeding loop. Immediate is for a floor change. */
  stopFeedLoop(immediate = false): void {
    if (!this.feedOn && !this.feedSrc) return;
    this.feedOn = false;
    this.feedKind = undefined;
    const c = this.ctx;
    const src = this.feedSrc;
    const gainNode = this.feedGain;
    const lfo = this.feedLfo;
    const nodes = [this.feedFilter, this.feedGain, this.feedPan, this.feedLfo, this.feedLfoGain];
    this.feedSrc = null;
    this.feedFilter = null;
    this.feedGain = null;
    this.feedPan = null;
    this.feedLfo = null;
    this.feedLfoGain = null;
    if (!c) {
      for (const n of nodes) { try { n?.disconnect(); } catch { /* gone */ } }
      return;
    }
    const t = c.currentTime;
    if (gainNode) gainNode.gain.setTargetAtTime(0, t, 0.06);
    if (immediate) {
      for (const n of [src, ...nodes]) {
        if (!n) continue;
        try { n.disconnect(); } catch { /* gone */ }
        if ('stop' in n) { try { n.stop(0); } catch { /* already stopped */ } }
      }
      return;
    }
    try { src?.stop(t + 0.22); } catch { /* already stopped */ }
    try { lfo?.stop(t + 0.22); } catch { /* already stopped */ }
    // the source's own onended owns the disconnect after the fade
    if (src) {
      src.onended = () => {
        for (const n of [src, ...nodes]) { try { n?.disconnect(); } catch { /* gone */ } }
      };
    }
  }

  bodyFall(pan = 0): void {
    if (this.clip('fall', pan, CLIP_GAIN.fall, { jitter: 0.06 })) return;
    this.noise(0.19, 190, 0.17, 'lowpass', pan, 0.7);
    this.tone(58, 0.2, 0.11, 'sine', 34, pan);
    this.noise(0.07, 900, 0.05, 'bandpass', pan, 2);
  }

  /** Wet chewing at a body. The horde emits this at a slow interval. */
  feed(pan = 0, kind?: EnemyKind, gain = 1): void {
    this.unlock();
    if (!this.ctx) return;
    if (this.clip('eat', pan, CLIP_GAIN.eat * gain, { jitter: 0.08, rate: kind === 'brute' || kind === 'abomination' || kind === 'ballbag' ? 0.75 : 1 })) return;
    const v = voiceOf(kind);
    const small = v.weight <= 0.25;
    this.withGain(gain, () => {
      this.noise(0.14, Math.max(260, v.snarl * 0.65), 0.11, 'lowpass', pan, 1.4);
      this.tone(v.pitch * 0.39, 0.18, 0.05, 'sawtooth', v.pitch * 0.22, pan);
    });
    this.later(() => this.withGain(gain, () => this.noise(0.1, (small ? 780 : 520) + v.wet * 220, 0.08, 'bandpass', pan, 2.2)), 130);
    this.later(() => this.withGain(gain, () => this.noise(0.06, 1500, 0.03, 'highpass', pan)), 260);
  }

  /** A short dry breath, used when the survivor is badly hurt. */
  breathe(strength = 1): void {
    this.unlock();
    if (!this.ctx) return;
    this.duck(0.3);
    const g = clamp(strength, 0, 1);
    if (this.clip('breath', 0, CLIP_GAIN.breath * (0.4 + 0.6 * g), { jitter: 0.04 })) return;
    this.noise(0.34, 760, 0.12 * g, 'bandpass', 0, 1.1);
    this.tone(168, 0.3, 0.07 * g, 'sawtooth', 104);
  }

  dry(): void {
    if (this.clip('dryClick', 0, CLIP_GAIN.dryClick, { jitter: 0.05, maxDur: 0.25 })) return;
    this.tone(760, 0.04, 0.07, 'square', 420);
  }

  /** Each weapon reloads the way it is built, timed inside its reload. */
  reload(gain = 1, weapon?: WeaponId, secs?: number): void {
    // a faster reload (a perk) plays the same steps closer together
    const k = weapon && secs && WEAPONS[weapon].reload > 0 ? Math.min(1, secs / WEAPONS[weapon].reload) : 1;
    const at = (ms: number, f: () => void): void => this.later(() => this.withGain(gain, f), ms * k);
    // A recorded reload is stretched to the weapon's own reload time. The
    // shotgun keeps its loaded shells and ends on the recorded pump.
    const fit = (name: ClipName, secs0: number): boolean => {
      const want = (secs ?? (weapon ? WEAPONS[weapon].reload : secs0)) || secs0;
      const take = this.clips.get(name)?.[0];
      const rate = take ? clamp((take.buf.duration - take.lead) / Math.max(0.3, want * 0.95), 0.8, 1.6) : 1;
      return this.clip(name, 0, CLIP_GAIN.reload, { rate });
    };
    const magOut = (): void => this.noise(0.05, 900, 0.1, 'bandpass', 0, 2);
    const magIn = (): void => {
      this.noise(0.06, 1400, 0.09, 'bandpass', 0, 2);
      this.tone(260, 0.03, 0.05, 'square', 200);
    };
    switch (weapon) {
      case 'frag':
      case 'smoke':
      case 'molotov':
        // the next one comes out of a bag: cloth, no metal
        if (this.clip('cloth', 0, CLIP_GAIN.cloth, { jitter: 0.05 })) return;
        this.noise(0.12, 700, 0.05, 'bandpass', 0, 1.4);
        at(260, () => this.noise(0.08, 1100, 0.04, 'bandpass', 0, 1.6));
        return;
      case 'shotgun':
        // shells pushed in one by one, then the pump racks
        for (let i = 0; i < 4; i++) {
          at(180 + i * 330, () => {
            if (this.clip('shell', 0, CLIP_GAIN.shell, { jitter: 0.06 })) return;
            this.noise(0.04, 1700, 0.09, 'bandpass', 0, 2.4);
            this.tone(210, 0.03, 0.05, 'square', 170);
          });
        }
        if (this.hasClip('pump')) {
          at(1640, () => { this.clip('pump', 0, CLIP_GAIN.pump * 1.2); });
          return;
        }
        at(1700, () => this.noise(0.07, 800, 0.13, 'bandpass', 0, 2.2));
        at(1820, () => this.noise(0.06, 1300, 0.12, 'bandpass', 0, 2.2));
        return;
      case 'rifle':
        // bolt back, magazine swap, bolt home
        if (fit('reloadRifle', 2)) return;
        this.noise(0.05, 2000, 0.09, 'bandpass', 0, 2.6);
        at(380, magOut);
        at(950, magIn);
        at(1550, () => {
          this.noise(0.06, 2300, 0.11, 'bandpass', 0, 2.6);
          this.tone(380, 0.04, 0.07, 'square', 260);
        });
        return;
      case 'smg':
        // magazine swap, then the charging handle snaps forward
        if (fit('reloadRifle', 1.55)) return;
        magOut();
        at(520, magIn);
        at(1050, () => {
          this.noise(0.04, 2600, 0.1, 'highpass', 0, 2);
          this.tone(460, 0.03, 0.06, 'square', 300);
        });
        return;
      default:
        // pistol: magazine out, in, slide released
        if (fit('reloadPistol', 1.1)) return;
        magOut();
        at(380, magIn);
        at(720, () => this.tone(320, 0.05, 0.08, 'square', 220));
    }
  }

  hit(crit = false): void {
    if (this.clip(crit ? 'crit' : 'punch', 0, crit ? CLIP_GAIN.crit : CLIP_GAIN.punch, { jitter: 0.07, maxDur: 0.4 })) return;
    this.noise(0.055, crit ? 1500 : 950, crit ? 0.2 : 0.12, 'bandpass', 0, 2.2);
    if (crit) this.tone(1200, 0.06, 0.06, 'sine', 700);
  }

  kill(kind?: EnemyKind, boss = false): void {
    const dieName = kindClip('d', kind);
    if (dieName && this.clip(dieName, 0, CLIP_GAIN.death, { jitter: 0.05 })) {
      this.clip('splat', 0, CLIP_GAIN.splat * 0.6, { jitter: 0.08, maxDur: 0.5 });
      if (boss) this.clip('boomSmall', 0, CLIP_GAIN.boomSmall, { rate: 0.6 });
      return;
    }
    const v = voiceOf(kind);
    const small = v.weight <= 0.25;
    const wet = v.wet >= 0.45;
    const dur = 0.22 + 0.16 * v.weight;
    this.noise(dur, v.bite * 0.55, 0.14 + 0.12 * v.weight, 'lowpass');
    this.tone(v.pitch * 0.6, dur * 1.1, 0.08 + 0.08 * v.weight, 'sine', v.pitch * 0.275);
    if (small) this.tone(v.pitch * 2.2, 0.16, 0.04, 'triangle', v.pitch * 1.1);
    if (wet) this.noise(0.2, 240 + v.wet * 620, 0.04 + 0.06 * v.wet, 'bandpass', 0, 2);
    if (v.weight >= 0.9) this.noise(0.14, 1100, 0.04, 'highpass');
    if (boss) this.tone(38, 0.7, 0.12, 'sawtooth', 20);
  }

  hurt(source?: EnemyKind): void {
    // the survivor's own cry, under the claw or bite of whatever did it
    if (this.clip('pain', 0, CLIP_GAIN.pain, { jitter: 0.05, priority: 1 })) {
      const atk = kindClip('a', source);
      if (atk) this.clip(atk, 0, CLIP_GAIN.attack * 0.7, { jitter: 0.06, maxDur: 0.45, priority: 1 });
      return;
    }
    const v = voiceOf(source);
    const dur = 0.22 + 0.13 * v.weight;
    this.tone(v.pitch * 1.3, dur, 0.12 + 0.08 * v.weight, 'sawtooth', v.pitch * 0.5);
    this.noise(dur * 0.65, v.snarl, 0.1 + 0.09 * v.weight, 'lowpass');
    if (v.wet >= 0.45) this.noise(0.12, 900 + v.wet * 600, 0.03 + 0.04 * v.wet, 'bandpass', 0, 2.2);
  }

  heal(gain = 1): void {
    if (this.clip('leather', 0, CLIP_GAIN.leather * 2.5, { jitter: 0.05 })) {
      this.later(() => this.withGain(gain, () => { this.clip('confirm', 0, CLIP_GAIN.confirm, { bus: 'ui' }); }), 120);
      return;
    }
    this.tone(520, 0.12, 0.1, 'sine', 780);
    this.later(() => this.withGain(gain, () => this.tone(780, 0.16, 0.09, 'sine', 1040)), 100);
  }

  pickup(kind?: PickupKind | 'weapon'): void {
    const pick: ClipName = kind === 'weapon' ? 'gunGrab' : kind === 'medkit' ? 'leather'
      : kind === 'grenades' ? 'latch' : kind === 'flare' ? 'cloth' : 'shell';
    const pickGain = kind === 'weapon' ? CLIP_GAIN.gunGrab : kind === 'medkit' ? CLIP_GAIN.leather
      : kind === 'grenades' ? CLIP_GAIN.latch : kind === 'flare' ? CLIP_GAIN.cloth : CLIP_GAIN.shell * 3;
    if (this.clip(pick, 0, pickGain, { jitter: 0.05 })) return;
    if (kind === 'weapon') {
      this.tone(660, 0.07, 0.08, 'square', 900);
      this.tone(990, 0.1, 0.05, 'triangle', 1320);
      return;
    }
    if (kind === 'medkit') {
      this.tone(520, 0.1, 0.07, 'sine', 780);
      this.tone(780, 0.12, 0.05, 'sine', 1040);
      return;
    }
    this.tone(kind === 'grenades' ? 480 : 660, 0.07, 0.08, 'square',
      kind === 'grenades' ? 380 : 900);
    if (kind === 'flare') this.noise(0.08, 2200, 0.04, 'highpass');
  }

  wave(): void {
    if (this.clip('moan', 0, CLIP_GAIN.moan, { rate: 0.8 })) {
      this.clip('howl', 0, CLIP_GAIN.howl * 0.5, { rate: 0.7, lp: 1200 });
      return;
    }
    this.tone(76, 0.7, 0.14, 'sawtooth', 52);
    this.tone(152, 0.6, 0.06, 'triangle', 110);
    this.noise(0.5, 240, 0.07, 'lowpass');
  }

  boom(pan = 0): void {
    if (this.clip('boom', pan, CLIP_GAIN.boom, { jitter: 0.05, priority: 1 })) return;
    this.noise(0.55, 240, 0.42, 'lowpass', pan);
    this.tone(64, 0.5, 0.26, 'sine', 34, pan);
    this.noise(0.16, 3200, 0.12, 'highpass', pan);
  }

  smoke(pan = 0): void {
    if (this.clip('boomSmall', pan, CLIP_GAIN.boomSmall * 0.18, { rate: 1.6, lp: 2400 })) {
      this.clip('windLoop', pan, CLIP_GAIN.wind * 0.06, { rate: 1.8, maxDur: 1.2 });
      return;
    }
    this.noise(0.5, 2600, 0.14, 'highpass', pan);
  }

  /** A bottle breaks, then the fuel catches with a soft whoomp and crackles. */
  molotov(pan = 0): void {
    // glass: a bright, short shatter with a few ringing shards
    if (!this.clip('glass', pan, CLIP_GAIN.glass, { jitter: 0.05 })) {
      this.noise(0.09, 5200, 0.16, 'highpass', pan);
      this.tone(2900, 0.05, 0.03, 'sine', 2100, pan);
      this.tone(3700, 0.04, 0.02, 'sine', 3100, pan * 1.2);
    }
    // the fuel lights a beat later: low and breathy, then a crackle
    if (this.hasClip('fire')) {
      this.later(() => { this.clip('fire', pan, CLIP_GAIN.fire * 1.4, {}); }, 70);
      return;
    }
    this.later(() => {
      this.noise(0.42, 520, 0.2, 'lowpass', pan);
      this.tone(78, 0.36, 0.12, 'sine', 46, pan);
    }, 70);
    this.later(() => this.noise(0.5, 1900, 0.05, 'bandpass', pan, 1.4), 260);
  }

  flare(pan = 0): void {
    if (this.clip('fire', pan, CLIP_GAIN.fire, { rate: 1.3, maxDur: 0.9 })) return;
    this.noise(0.34, 1800, 0.12, 'highpass', pan);
    this.tone(220, 0.24, 0.05, 'sawtooth', 70, pan);
  }

  melee(pan = 0, heavy = false): void {
    if (this.clip('swish', pan, CLIP_GAIN.swish * (heavy ? 1.2 : 1), { rate: heavy ? 0.72 : 1.1, jitter: 0.06 })) return;
    if (heavy) {
      // a nail bat: a slower, lower whoosh with more air in it
      this.noise(0.16, 900, 0.2, 'bandpass', pan, 1.2);
      this.tone(170, 0.1, 0.06, 'triangle', 110, pan);
      return;
    }
    this.noise(0.09, 2200, 0.16, 'bandpass', pan, 1.6);
    this.tone(420, 0.06, 0.04, 'triangle', 260, pan);
  }

  scream(pan = 0, kind?: EnemyKind): void {
    if (this.clip(kind === 'screamer' ? 'scream' : (kindClip('v', kind) ?? 'scream'), pan, CLIP_GAIN.scream, { jitter: 0.04, priority: 1 })) return;
    const high = kind === 'screamer';
    this.tone(high ? 760 : 620, 0.5, high ? 0.12 : 0.09, 'sawtooth', high ? 1900 : 1500, pan);
    this.tone(high ? 1120 : 940, 0.45, high ? 0.07 : 0.05, 'square', high ? 2200 : 1800, pan);
  }

  spit(pan = 0, kind?: EnemyKind): void {
    if (this.clip(kind === 'spitter' ? 'spit' : (kindClip('a', kind) ?? 'spit'), pan, CLIP_GAIN.spit, { jitter: 0.06 })) return;
    this.noise(0.14, kind === 'spitter' ? 1700 : 1400, kind === 'spitter' ? 0.13 : 0.1, 'bandpass', pan, 3);
    if (kind === 'spitter') this.tone(310, 0.1, 0.04, 'sawtooth', 140, pan);
  }

  /** Acid glob lands on a survivor: a wet splat with a short sear. */
  acidGlob(pan = 0): void {
    if (this.clip('slime', pan, CLIP_GAIN.slime * 1.6, { jitter: 0.06 })) {
      this.clip('splat', pan, CLIP_GAIN.splat * 0.6, { maxDur: 0.4 });
      return;
    }
    this.noise(0.2, 460, 0.2, 'lowpass', pan, 0.9);
    this.tone(210, 0.18, 0.1, 'sawtooth', 84, pan);
    this.noise(0.16, 1650, 0.12, 'bandpass', pan, 2.8);
    this.tone(330, 0.22, 0.04, 'sine', 140, pan);
  }

  /** Acid glob hits a wall: a surface splash and corrosive hiss. */
  acidWall(pan = 0): void {
    if (this.clip('slime', pan, CLIP_GAIN.slime * 2.6, { rate: 1.15, jitter: 0.06 })) return;
    this.noise(0.16, 780, 0.16, 'bandpass', pan, 2.2);
    this.noise(0.32, 2700, 0.1, 'highpass', pan);
    this.tone(170, 0.14, 0.07, 'triangle', 72, pan);
    this.tone(410, 0.2, 0.035, 'square', 180, pan);
  }

  /** A toxic cloud burns a target: a soft repeating corrosive hiss. */
  acidCloud(pan = 0): void {
    if (this.clip('bubble', pan, CLIP_GAIN.bubble, { jitter: 0.08 })) return;
    this.noise(0.28, 3000, 0.085, 'highpass', pan);
    this.noise(0.3, 1050, 0.075, 'bandpass', pan, 1.6);
    this.tone(150, 0.24, 0.04, 'sine', 112, pan);
  }

  /** The noisemaker: a two-note electronic chirp, placed in the mix. */
  lureBeep(pan = 0, gain = 1): void {
    this.unlock();
    if (!this.ctx) return;
    if (this.clip('beep', pan, CLIP_GAIN.beep * clamp(gain, 0, 1), {})) {
      this.later(() => { this.clip('beep', pan, CLIP_GAIN.beep * clamp(gain, 0, 1), { rate: 0.75 }); }, 90);
      return;
    }
    const g = clamp(gain, 0, 1);
    this.tone(1760, 0.07, 0.07 * g, 'square', 1700, pan);
    this.tone(1320, 0.07, 0.05 * g, 'square', 1280, pan);
  }

  /** A UI click. Buttons answer the same way every time. */
  ui(): void {
    this.unlock();
    if (!this.ctx) return;
    if (this.clip('click', 0, CLIP_GAIN.click, { bus: this.directBus, jitter: 0.03 })) return;
    this.tone(880, 0.035, 0.05, 'square', 760, 0, this.directBus);
    this.noise(0.025, 1800, 0.025, 'highpass', 0, 1, this.directBus);
  }

  /** A bite or claw that lands: each enemy kind keeps its own voice. */
  bite(kind: EnemyKind, pan = 0): void {
    if (kind === 'dog') this.clip('dogSnarl', pan, CLIP_GAIN.dogGrowl, { rate: 1.15, jitter: 0.06, maxDur: 0.4 });
    const atk = kind === 'dog' ? null : kindClip('a', kind);
    if (atk && this.clip(atk, pan, CLIP_GAIN.attack, { jitter: 0.06 })) return;
    if (kind === 'dog' && this.hasClip('dogSnarl')) return;
    const v = voiceOf(kind);
    const small = v.weight <= 0.25;
    const dur = 0.06 + 0.05 * v.weight;
    this.noise(dur, v.bite, 0.08 + 0.06 * v.weight, 'bandpass', pan, 2.4);
    this.tone(v.pitch, 0.08 + 0.04 * v.weight, 0.045 + 0.035 * v.weight,
      'sawtooth', v.pitch * 0.5, pan);
    if (v.wet >= 0.45) this.noise(0.08, 1300 + v.wet * 700, 0.02 + 0.05 * v.wet, 'bandpass', pan, 3.4);
    if (small) this.noise(0.035, 2200 + v.pitch * 2, 0.025, 'highpass', pan, 1.4);
  }

  /** Flesh, wood, metal or glass: the impact has to sound like the target. */
  impact(material: ImpactMaterial, pan = 0): void {
    this.unlock();
    if (!this.ctx) return;
    const matClip: ClipName = material === 'metal' ? 'hitMetal' : material === 'glass' ? 'hitGlass'
      : material === 'wood' ? 'hitWood' : 'splat';
    const matGain = material === 'metal' ? CLIP_GAIN.hitMetal : material === 'glass' ? CLIP_GAIN.hitGlass
      : material === 'wood' ? CLIP_GAIN.hitWood : CLIP_GAIN.fleshHit;
    if (this.clip(matClip, pan, matGain, { jitter: 0.08, maxDur: material === 'flesh' ? 0.45 : undefined })) return;
    if (material === 'metal') {
      this.noise(0.06, 2800, 0.12, 'bandpass', pan, 3);
      this.tone(1800, 0.12, 0.07, 'triangle', 1200, pan);
      return;
    }
    if (material === 'glass') {
      this.noise(0.16, 5200, 0.14, 'highpass', pan);
      this.tone(2400, 0.1, 0.06, 'sine', 3600, pan);
      this.tone(3100, 0.08, 0.04, 'triangle', 4200, pan);
      return;
    }
    if (material === 'wood') {
      this.noise(0.1, 340, 0.15, 'lowpass', pan);
      this.tone(180, 0.12, 0.1, 'triangle', 96, pan);
      return;
    }
    this.hit(false);
  }

  /** The boss calls the horde: a low horn under a wet, rising rumble. */
  summon(pan = 0): void {
    if (this.clip('howl', pan, CLIP_GAIN.howl, { rate: 0.6, priority: 1 })) {
      this.clip('vAbomination', pan, CLIP_GAIN.voice, { rate: 0.8 });
      return;
    }
    this.tone(48, 0.9, 0.12, 'sawtooth', 30, pan);
    this.tone(72, 0.7, 0.06, 'square', 54, pan);
    this.noise(0.6, 240, 0.08, 'lowpass', pan);
  }

  /** A quick sidestep: cloth and air, no impact. */
  dodge(pan = 0): void {
    if (this.clip('swish', pan, CLIP_GAIN.dodge, { rate: 0.6, jitter: 0.05 })) return;
    this.noise(0.16, 900, 0.07, 'bandpass', pan, 2.4);
  }

  /** Torch switch on: a crisp rising click and a small hum. */
  flashOn(pan = 0): void {
    if (this.clip('flashClick', pan, CLIP_GAIN.flash, { rate: 1.1 })) return;
    this.tone(1320, 0.035, 0.07, 'square', 1560, pan);
    this.noise(0.028, 3200, 0.05, 'highpass', pan);
    this.tone(220, 0.08, 0.03, 'triangle', 330, pan);
  }

  /** Torch switch off: a lower falling click. */
  flashOff(pan = 0): void {
    if (this.clip('flashClick', pan, CLIP_GAIN.flash, { rate: 0.85 })) return;
    this.tone(760, 0.04, 0.065, 'square', 420, pan);
    this.noise(0.03, 1900, 0.05, 'highpass', pan);
    this.tone(300, 0.06, 0.03, 'triangle', 160, pan);
  }

  /** The magazine seats: a small metal click after the reload. */
  reloaded(): void {
    if (this.clip('tick', 0, CLIP_GAIN.tick, {})) return;
    this.noise(0.04, 1800, 0.06, 'highpass', 0, 2);
    this.tone(520, 0.04, 0.04, 'square', 700);
  }

  /** A card is ready: a soft two-note chime, quieter than the pick itself. */
  levelReady(): void {
    if (this.clip('ready', 0, CLIP_GAIN.ready, { bus: 'ui' })) return;
    this.tone(880, 0.12, 0.045, 'sine', 1320, 0, 'ui');
  }

  /** Coins from a kill; quiet, because it can fire often. */
  cash(pan = 0): void {
    if (this.clip('coins', pan, CLIP_GAIN.coins, { jitter: 0.06, maxDur: 0.35 })) return;
    this.tone(1180, 0.05, 0.035, 'square', 1640, pan);
    this.tone(1760, 0.07, 0.022, 'sine', 2360, pan);
  }

  /** Heavy ground attacks: brute quake, ballbag wet sac slam, boss rupture. */
  slam(pan = 0, kind?: SlamKind): void {
    if (this.clip('stomp', pan, CLIP_GAIN.stomp, { rate: kind === 'abomination' ? 0.6 : kind === 'ballbag' ? 0.75 : 0.9, priority: 1 })) {
      this.clip('boomSmall', pan, CLIP_GAIN.boomSmall * (kind === 'abomination' ? 0.8 : 0.5), { rate: 0.6, lp: 900 });
      if (kind === 'ballbag') this.clip('splat', pan, CLIP_GAIN.splat, { rate: 0.7 });
      return;
    }
    if (kind === 'ballbag') {
      this.noise(0.34, 170, 0.24, 'lowpass', pan);
      this.tone(50, 0.36, 0.18, 'sine', 26, pan);
      this.noise(0.22, 560, 0.12, 'bandpass', pan, 2.6);
      this.noise(0.12, 1500, 0.05, 'highpass', pan);
      return;
    }
    if (kind === 'abomination') {
      this.noise(0.55, 140, 0.3, 'lowpass', pan);
      this.tone(42, 0.6, 0.24, 'sawtooth', 20, pan);
      this.tone(58, 0.45, 0.14, 'triangle', 28, pan);
      this.noise(0.16, 1600, 0.1, 'highpass', pan);
      return;
    }
    this.noise(0.3, 180, 0.26, 'lowpass', pan);
    this.tone(52, 0.3, 0.2, 'sine', 30, pan);
  }

  /** A bloater's death burst: wet pressure pop, not a dry frag charge. */
  bloaterBurst(pan = 0): void {
    if (this.clip('gore', pan, CLIP_GAIN.gore, { jitter: 0.05, priority: 1 })) {
      this.clip('boomSmall', pan, CLIP_GAIN.boomSmall * 0.6, { rate: 0.8, lp: 1200 });
      this.clip('splat', pan, CLIP_GAIN.splat, { rate: 0.8 });
      return;
    }
    this.noise(0.42, 190, 0.3, 'lowpass', pan, 0.8);
    this.noise(0.24, 560, 0.15, 'bandpass', pan, 2.6);
    this.tone(64, 0.46, 0.22, 'sine', 24, pan);
    this.noise(0.14, 1800, 0.09, 'highpass', pan);
  }

  /** A fuel barrel blast: hollow metal tank thump with a shrapnel ring. */
  barrelBoom(pan = 0): void {
    if (this.clip('boom', pan, CLIP_GAIN.boom, { rate: 0.88, priority: 1 })) {
      this.clip('hitMetal', pan, CLIP_GAIN.hitMetal * 1.5, { rate: 0.7 });
      return;
    }
    this.noise(0.62, 200, 0.38, 'lowpass', pan, 0.9);
    this.tone(70, 0.48, 0.22, 'triangle', 32, pan);
    this.noise(0.2, 2200, 0.13, 'highpass', pan);
    this.tone(1180, 0.07, 0.035, 'triangle', 760, pan);
  }

  gib(pan = 0, kind?: EnemyKind): void {
    if (this.clip('gore', pan, CLIP_GAIN.gore, { jitter: 0.06, rate: kind === 'ballbag' ? 0.7 : 1 })) {
      this.clip('splat', pan, CLIP_GAIN.splat, { jitter: 0.06 });
      return;
    }
    if (kind === 'ballbag') {
      this.noise(0.46, 170, 0.3, 'lowpass', pan, 0.75);
      this.tone(44, 0.5, 0.2, 'sine', 22, pan);
      this.noise(0.26, 620, 0.18, 'bandpass', pan, 2.8);
      this.noise(0.18, 2100, 0.1, 'highpass', pan);
      this.tone(120, 0.22, 0.07, 'triangle', 48, pan);
      return;
    }
    this.noise(0.5, 220, 0.34, 'lowpass', pan);
    this.tone(46, 0.55, 0.2, 'sine', 25, pan);
    this.noise(0.2, 1800, 0.12, 'highpass', pan);
  }

  growl(pan = 0, pitch = 1, bus: SoundBus = this.eventBus, gain = 1, voice?: EnemyVoiceProfile, kind?: EnemyKind): void {
    if (kind && this.groan(kind, 'wander', pitch, pan, bus, gain)) return;
    const formant = voice ? 420 * (voice.snarl / 520) : 420;
    const noiseGain = voice ? 0.04 + 0.035 * voice.weight : 0.055;
    this.withGain(gain, () => {
      this.tone(70 * pitch, 0.34, 0.08, 'sawtooth', 48 * pitch, pan, bus);
      this.noise(0.3, formant, noiseGain, 'lowpass', pan, 1, bus);
    });
  }

  /** A victim rising: a long groan that bends upward, then a wet push. */
  turn(pan = 0): void {
    if (this.clip('rise', pan, CLIP_GAIN.rise, { jitter: 0.05 })) return;
    this.tone(88, 0.55, 0.12, 'sawtooth', 180, pan);
    this.noise(0.4, 520, 0.08, 'bandpass', pan, 1.6);
  }

  /** A crate lid or a steel medkit latch. */
  crate(pan = 0, kind?: PickupKind, gain = 1): void {
    const metal = kind === 'medkit' || kind === 'grenades';
    if (this.clip(metal ? 'latch' : 'creak', pan, (metal ? CLIP_GAIN.latch : CLIP_GAIN.creak) * clamp(gain, 0.04, 1), { jitter: 0.05 })) return;
    this.withGain(gain, () => {
      this.noise(0.12, metal ? 900 : 420, 0.1, 'bandpass', pan, 1.5);
      this.tone(metal ? 260 : 150, 0.1, 0.05, 'triangle', metal ? 180 : 90, pan);
    });
    this.later(() => this.withGain(gain, () => this.noise(0.05, 1800, 0.04, 'highpass', pan)), 90);
  }

  /** A weapon coming off the shoulder: cloth, a strap and a metal click. */
  switchWeapon(pan = 0): void {
    if (this.clip('cloth', pan, CLIP_GAIN.cloth, { jitter: 0.06, maxDur: 0.32 })) {
      this.later(() => { this.clip('tick', pan, CLIP_GAIN.tick, { rate: 0.8 }); }, 120);
      return;
    }
    this.noise(0.07, 720, 0.06, 'bandpass', pan, 1.6);
    this.tone(330, 0.04, 0.04, 'square', 220, pan);
  }

  /** A thrown grenade: cloth and pin, not a gunshot. */
  throwGrenade(pan = 0, kind?: 'frag' | 'smoke' | 'molotov'): void {
    if (this.clip('throw', pan, CLIP_GAIN.toss, { jitter: 0.06 })) return;
    this.noise(0.16, kind === 'smoke' ? 900 : kind === 'molotov' ? 1100 : 1300, 0.08, 'bandpass', pan, 2);
    this.tone(320, 0.12, 0.04, 'triangle', 180, pan);
  }

  /** One ambience cue for every living AI state. The caller keeps the enemy
      kind and the distance gain, so a distant dog never sounds like a brute. */
  playState(state: EnemyAIState, kind: EnemyKind, pan = 0, gain = 1): void {
    const cue = ENEMY_STATE_CUES[state];
    if (!cue) {
      this.lastCueId = '';
      return;
    }
    this.lastCueId = cue.id;
    const oldBus = this.eventBus;
    const oldPriority = this.voicePriority;
    const threat = state === 'detect' || state === 'windup' || state === 'strike';
    const bus: SoundBus = threat ? 'sfx' : 'ambient';
    this.eventBus = bus;
    this.voicePriority = threat ? 1 : 0;
    if (threat) this.duck(0.35);
    const v = voiceOf(kind);
    const effective = clamp(gain * cue.gain, 0.04, 1);
    const vocal = cue.pitch * v.state;
    try {
      switch (cue.method) {
        case 'growl':
          if (this.groan(kind, state, cue.pitch, pan, bus, effective)) break;
          this.growl(pan, vocal, bus, effective, v);
          break;
        case 'snarl':
          if (this.groan(kind, state, cue.pitch, pan, bus, effective)) break;
          this.growl(pan, vocal, bus, effective, v);
          this.withGain(effective, () => this.noise(0.12, v.snarl * 1.7, 0.06, 'bandpass', pan, 2, bus));
          break;
        case 'bite': this.withGain(effective, () => this.bite(kind, pan)); break;
        case 'feed': this.feed(pan, kind, effective); break;
        case 'turn': this.withGain(effective, () => this.turn(pan)); break;
      }
    } finally {
      this.eventBus = oldBus;
      this.voicePriority = oldPriority;
    }
  }

  /** A recorded voice for an AI state: dogs bark when they find you and
      growl or snarl after; the dead groan, pitched to their size. */
  private groan(kind: EnemyKind, state: EnemyAIState, pitch: number, pan: number, bus: SoundBus, gain: number): boolean {
    if (kind === 'dog') {
      const name: ClipName = state === 'detect' ? 'dogBark' : state === 'windup' ? 'dogSnarl' : 'dogGrowl';
      const lvl = name === 'dogBark' ? CLIP_GAIN.dogBark : CLIP_GAIN.dogGrowl;
      return this.clip(name, pan, lvl * gain, { bus, jitter: 0.07, rate: name === 'dogBark' ? 1 : 0.95 + 0.1 * pitch });
    }
    // every kind has its own recorded voice; the state only bends it a little
    const name = kindClip('v', kind);
    if (!name) return false;
    const rate = Math.pow(pitch, 0.2) * (kind === 'baby' ? 0.9 : 1);
    // a long groan from far away is cut short so a horde does not smear
    return this.clip(name, pan, CLIP_GAIN.voice * VOICE_LEVEL[kind] * gain, {
      bus, rate, jitter: 0.05, maxDur: gain < 0.35 ? 0.7 : undefined
    });
  }

  /** The run is over after the last survivor falls: a low final tone. */
  over(): void {
    if (this.clip('moan', 0, CLIP_GAIN.moan * 1.5, { rate: 0.7, priority: 1 })) return;
    this.tone(72, 1.3, 0.11, 'sine', 28);
    this.tone(36, 1.4, 0.06, 'triangle', 22);
  }

  /** One audio path for every direct cue. The table chooses the method. */
  playDirect(key: string, pan = 0, indoors = true, sprint = false): void {
    const cue = DIRECT_CUES[key];
    if (!cue || !cue.hasClip || !cue.method) {
      this.lastCueId = '';
      return;
    }
    this.lastCueId = cue.id;
    const oldBus = this.eventBus;
    const oldDirectBus = this.directBus;
    const oldPriority = this.voicePriority;
    this.eventBus = cue.bus;
    this.directBus = cue.bus;
    this.voicePriority = 0;
    if (key === 'door') this.duck(0.35);
    try {
      switch (cue.method) {
        case 'step': this.step(pan, indoors, sprint, key.slice(5) as StepSurface); break;
        case 'door': this.door(pan, 1, indoors); break;
        case 'elevator': this.elevator(); break;
        case 'ui': this.ui(); break;
        default: this.lastCueId = ''; break;
      }
    } finally {
      this.eventBus = oldBus;
      this.directBus = oldDirectBus;
      this.voicePriority = oldPriority;
    }
  }

  /** One audio path for every sim event. The cue table chooses the player. */
  playEvent(e: SimEvent, pan = 0, gain = 1): void {
    const cue = cueForEvent(e);
    if (!cue || !cue.hasClip || !cue.method) {
      this.lastCueId = '';
      return;
    }
    this.lastCueId = cue.id;
    const oldGain = this.eventGain;
    const oldBus = this.eventBus;
    const oldPriority = this.voicePriority;
    this.eventGain = clamp(gain, 0.04, 1);
    this.eventBus = cue.bus;
    const critical = e.t === 'hurt' || e.t === 'death' || e.t === 'attack' ||
      e.t === 'explode' || e.t === 'slam' || e.t === 'gib' ||
      (e.t === 'hit' && (e.crit || e.target === 'flesh'));
    if (critical) this.duck(e.t === 'death' ? 0.6 : 0.35);
    this.voicePriority = e.t === 'death' || e.t === 'over' || e.t === 'hurt' ||
      e.t === 'explode' || e.t === 'level' ? 1 : 0;
    try {
      switch (cue.method) {
        case 'shot':
          if (e.t === 'shot' && e.weapon !== 'frag' && e.weapon !== 'smoke' && e.weapon !== 'molotov' && e.weapon !== 'knife') {
            this.shot(e.weapon, pan, gain, `${e.npc ? 'n' : 'p'}${e.player}`);
          }
          break;
        case 'throwGrenade':
          if (e.t === 'shot' && (e.weapon === 'frag' || e.weapon === 'smoke' || e.weapon === 'molotov')) {
            this.throwGrenade(pan, e.weapon);
          }
          break;
        case 'crate': if (e.t === 'crate') this.crate(pan, e.kind, gain); break;
        case 'turn': if (e.t === 'turn') this.turn(pan); break;
        case 'switchWeapon': if (e.t === 'switch') this.switchWeapon(pan); break;
        case 'dry': this.dry(); break;
        case 'reload': if (e.t === 'reload') this.reload(gain, e.weapon, e.secs); break;
        case 'reloaded': this.reloaded(); break;
        case 'hit': if (e.t === 'hit') this.hit(e.crit); break;
        case 'impact': if (e.t === 'hit' && e.target) this.impact(e.target, pan); break;
        case 'bite': if (e.t === 'attack') this.bite(e.kind, pan); break;
        case 'kill':
          if (e.t === 'kill') { this.kill(e.kind, e.boss); this.bodyFall(pan); }
          break;
        case 'cash': this.cash(pan); break;
        case 'boom': if (e.t === 'explode') this.boom(pan); break;
        case 'bloaterBurst': if (e.t === 'explode') this.bloaterBurst(pan); break;
        case 'barrelBoom': if (e.t === 'explode') this.barrelBoom(pan); break;
        case 'smoke': if (e.t === 'explode') this.smoke(pan); break;
        case 'molotov': if (e.t === 'explode') this.molotov(pan); break;
        case 'flare': this.flare(pan); break;
        case 'hurt': if (e.t === 'hurt') this.hurt(e.source); break;
        case 'heal': this.heal(gain); break;
        case 'buy': this.buy(gain); break;
        case 'pickup': if (e.t === 'pickup') this.pickup(e.kind); break;
        case 'melee': this.melee(pan, e.t === 'melee' && !!e.heavy); break;
        case 'dodge': this.dodge(pan); break;
        case 'wave': this.wave(); break;
        case 'levelReady': this.levelReady(); break;
        case 'scream': if (e.t === 'scream') this.scream(pan, e.kind); break;
        case 'growl':
          if (e.t === 'snarl') {
            if (this.groan(e.kind ?? 'shambler', 'detect', 1.15, pan, this.eventBus, gain)) break;
            const v = voiceOf(e.kind);
            this.growl(pan, e.kind ? 1.15 * v.state : 1.35, this.eventBus, gain, v);
          }
          break;
        case 'feed':
          if (e.t === 'feed') {
            if (e.stage === 'start') {
              this.feedLoop(pan, gain, e.kind);
              this.feed(pan, e.kind, gain * 0.7);
            } else if (e.stage === 'tick') {
              this.feedLoop(pan, gain, e.kind);
            } else if (e.stage === 'stop' || e.stage === 'done') {
              this.stopFeedLoop();
              this.feed(pan, e.kind, gain * 0.55);
            } else {
              this.feed(pan, e.kind, gain);
            }
          }
          break;
        case 'slam': if (e.t === 'slam') this.slam(pan, e.kind); break;
        case 'gib': if (e.t === 'gib') this.gib(pan, e.kind); break;
        case 'summon': this.summon(pan); break;
        case 'spit': if (e.t === 'spit') this.spit(pan, e.kind); break;
        case 'flashOn': if (e.t === 'flash' && e.on) this.flashOn(pan); break;
        case 'flashOff': if (e.t === 'flash' && !e.on) this.flashOff(pan); break;
        case 'acidGlob': if (e.t === 'acid' && e.impact === 'glob') this.acidGlob(pan); break;
        case 'acidWall': if (e.t === 'acid' && e.impact === 'wall') this.acidWall(pan); break;
        case 'acidCloud': if (e.t === 'acid' && e.impact === 'cloud') this.acidCloud(pan); break;
        case 'down':
          // the fall, without the final sting: this one is not over yet
          this.hurt();
          this.bodyFall(pan);
          break;
        case 'death':
          if (e.t === 'death') {
            this.death();
            // the survivor's body hits the floor as well as the final sting
            this.bodyFall(pan);
          }
          break;
        case 'over': this.over(); break;
        default: break;
      }
    } finally {
      this.eventGain = oldGain;
      this.eventBus = oldBus;
      this.voicePriority = oldPriority;
    }
  }

  levelUp(): void {
    if (this.clip('levelUp', 0, CLIP_GAIN.levelUp, { bus: 'ui' })) return;
    const notes = [392, 523, 659, 784];
    notes.forEach((n, i) => {
      this.later(() => this.tone(n, 0.22, 0.08, 'triangle', undefined, 0, 'ui'), i * 90);
    });
  }

  death(): void {
    if (this.clip('die', 0, CLIP_GAIN.playerDeath, { priority: 1 })) return;
    this.tone(150, 1.2, 0.16, 'sawtooth', 42);
    this.noise(0.9, 380, 0.14, 'lowpass');
  }

  heartbeat(strength: number): void {
    const c = this.ctx;
    if (!c) return;
    this.duck(0.35);
    if (this.clip('heart', 0, CLIP_GAIN.heart * clamp(strength, 0.2, 1), { bus: 'sfx', rate: 0.95 + 0.15 * clamp(strength, 0, 1), priority: 1 })) return;
    this.tone(52, 0.11, 0.13 * strength, 'sine', 34, 0, 'sfx');
    this.later(() => this.tone(44, 0.13, 0.09 * strength, 'sine', 30, 0, 'sfx'), 130);
  }

  /** The mix is sampled every frame; only a real change touches automation. */
  setDread(level: number): void {
    if (!this.ctx || !this.droneGain) return;
    const v = clamp(level, 0, 1);
    if (Math.abs(v - this.dread) < 0.02) return;
    this.dread = v;
    this.droneGain.gain.setTargetAtTime((0.08 + v * 0.1) * this.droneScale, this.ctx.currentTime, 1.2);
  }
}

/** The local player hears the other survivor, whichever slot is local. */
export interface StepActor {
  x: number;
  y: number;
  vx: number;
  vy: number;
  alive: boolean;
}

export interface PartnerStepCue {
  pan: number;
  indoors: boolean;
  sprint: boolean;
}

/** The host (slot 0) hears slot 1; the guest (slot 1) hears slot 0. */
export function partnerStepCue(
  players: readonly StepActor[], local: number, mateIndoors: boolean
): PartnerStepCue | null {
  if (players.length < 2) return null;
  const viewer = players[local === 1 ? 1 : 0];
  const mate = players[local === 1 ? 0 : 1];
  if (!viewer || !mate || !mate.alive) return null;
  const speed = Math.hypot(mate.vx, mate.vy);
  if (speed <= 18) return null;
  return {
    pan: clamp((mate.x - viewer.x) / 600, -1, 1),
    indoors: mateIndoors,
    sprint: speed > 280
  };
}
