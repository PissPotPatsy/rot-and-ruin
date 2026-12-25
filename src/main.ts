import { TAU, clearRun, clamp, emptyInput, loadMeta, loadSettings, readRun, rngNext, saveMeta, saveSettings, PRESS, type InputState, type Meta, type Settings } from './core';
import { AudioBus, STATE_CUE_INTERVAL, nearGainForEvent, panForEvent } from './audio';
import { ambientPartnerStep, enterCoopRun, type CoopState } from './coop';
import { Input } from './input';
import { Renderer } from './render/renderer';
import { FramePacer, goFullscreen, Haptics, KeepAwake } from './phone';
import { UI } from './ui';
import { makeRoomCode, normalizeCode, OnlineGuest, OnlineHost } from './net';
import { GuestSmoother } from './smooth';
import { STEP, ENEMIES, WAVE_MODIFIERS, WEAPONS } from './sim/config';
import { restoreAmbient, createState as makeState, createHospitalState, createWalkinState, copyRunStats, getWorld, prepareWorld, registerWorld, walkinStairSpawns } from './sim/state';
import { genWalkinFloor, walkinSeed } from './sim/walkin';
import { spawnEnemy } from './sim/spawn';
import { decodeHospitalSeed, FLOORS, isHospitalSeed, LOBBY_SPAWN, STAIRS_ARRIVAL, ELEVATOR_ARRIVAL, STREET_DOOR } from './sim/hospital';
import { HOSPITAL_ARRIVAL_CLEARANCE, hospitalRoomSpot } from './sim/hospitalSpawn';
import { persistRun, resumeRun } from './sim/save';
import { choosePerk } from './sim/act';
import { craft } from './sim/craft';
import { carryFollowers, placeSurvivors } from './sim/survivors';
import { enemyAIState, type EnemyAIState } from './sim/lifecycle';
import { floorAt, roomZoneAt } from './sim/world';
import { nextPending, type PendingCard } from './sim/pending';
import { drainEvents, step } from './sim/step';
import type { EnemyKind, PlayerState, RoomZone, SimEvent, SimState, World, WorldTrigger } from './sim/types';

type Mode = 'menu' | 'playing' | 'paused' | 'dead' | 'levelup' | 'waiting';

const freshSeed = (): number => (Math.floor(Math.random() * 0xfffffff) ^ Date.now()) >>> 0;

/** Time each frame gives to painting the ground ahead, in milliseconds. */
const AHEAD_MS = 2;

export class Game {
  private renderer: Renderer;
  private input: Input;
  private audio = new AudioBus();
  private ui: UI;
  private settings: Settings;
  private meta: Meta;

  private world = getWorld(1337);
  private state: SimState = makeState(1337, 1);
  private seed = 1337;
  /** 2 for local co-op on this device, or a linked guest on the host phone */
  private readonly coop: CoopState = { players: 1, local: 0, online: null };
  private get players(): number { return this.coop.players; }
  private set players(v: number) { this.coop.players = v; }
  private get local(): number { return this.coop.local; }
  private set local(v: number) { this.coop.local = v; }
  private get online(): 'host' | 'guest' | null { return this.coop.online; }
  private set online(v: 'host' | 'guest' | null) { this.coop.online = v; }
  private mode: Mode = 'menu';
  /** while inside, the street waits frozen; visited floors keep their dead */
  private hospital: {
    base: number;
    floor: number;
    street: SimState;
    streetWorld: World;
    floors: Map<number, SimState>;
  } | null = null;
  /** a walk-in building's upper floor; the street floor is kept frozen below */
  private walkin: {
    base: number;
    buildingId: number;
    name: string;
    street: SimState;
    streetWorld: World;
    upperWorld: World;
    groundStair: { x: number; y: number; w: number; h: number };
    returnTo: { x: number; y: number }[];
  } | null = null;
  /** this phone's player slot: host 0, guest 1, solo 0 */
  private netHost: OnlineHost | null = null;
  private netGuest: OnlineGuest | null = null;
  /** the guest's latest input, applied by the host's authoritative sim */
  private remote2: InputState = emptyInput();
  /** the guest's lift list is open or waiting for the host to pause */
  private elevatorPending = false;
  /** a guest picked before the host's pause arrived; send it on the pause */
  private pendingFloor: number | null = null;
  private elevatorT: ReturnType<typeof setTimeout> | null = null;
  private netT = 0;
  /** beat clock for beeping noisemakers */
  private lureT = 0;
  /** last craft-bench toggle, so one press cannot open and close it */
  private craftAt = 0;
  /** each survivor's last known leader, for the join and loss toasts */
  private survivorSeen = new Map<number, number>();
  /** Host events since the last snapshot went out. The host sends 15 times a
      second but steps far more often; without this the guest only heard the
      shots, hits and deaths of the one frame that happened to be sent. */
  private netEvents: SimEvent[] = [];
  /** guest only: carries bodies between the host's 15 Hz snapshots */
  private smoother = new GuestSmoother();

  private last = 0;
  private acc = 0;
  private saveT = 0;
  private growlT = 4;
  private heartT = 0;
  /** the local survivor's boot cadence and the room it stands in */
  private stepT = 0;
  /** player two's boots in local co-op, and the door threshold cooldown */
  private step2T = 0;
  private doorT = 0;
  private breathT = 0;
  /** the trade whose room tone is currently running */
  private zone: RoomZone = 'street';
  /** last AI state sound played for each nearby enemy */
  private enemyStates = new Map<number, EnemyAIState>();
  private stateCueT = 0;
  /** seconds of title backdrop not yet drawn: the menu runs at 30 Hz */
  private menuT = 1;
  /** a still screen has drawn its one frame since the last mode or box change */
  private stillDirty = true;
  private prevMode: Mode = 'menu';
  /** one bound RAF callback for the life of the game, not one closure a frame */
  private readonly frame = (now: number): void => this.loop(now);
  private pacer = new FramePacer();
  private haptics = new Haptics();
  private awake = new KeepAwake();

  constructor() {
    const canvas = document.getElementById('game') as HTMLCanvasElement;
    this.renderer = new Renderer(canvas);
    this.input = new Input(canvas);
    this.settings = loadSettings();
    this.meta = loadMeta();

    this.ui = new UI({
      play: (n) => { this.takeScreen(); this.startRun(n); },
      continueRun: () => { this.takeScreen(); this.continueRun(); },
      resume: () => this.resume(),
      abandon: () => this.abandon(),
      retry: () => { this.takeScreen(); this.retry(); },
      title: () => this.toTitle(),
      perk: (id) => this.pickPerk(id),
      settingsChanged: (s) => this.applySettings(s),
      wipe: () => this.wipe(),
      modal: (on) => this.input.setModal(on),
      onlineHost: () => { this.takeScreen(); this.hostOnline(); },
      onlineJoin: (code) => { this.takeScreen(); this.joinOnline(code); },
      onlineStart: () => this.startOnlineHost(),
      onlineLeave: () => this.onlineLeave(),
      ui: () => this.audio.playDirect('ui')
    }, this.settings);

    this.applySettings(this.settings);
    this.renderer.touch = this.input.touch;
    this.renderer.terrain.stampsPerFrame = 1;
    // one resize path. The observer catches anything that moves the canvas box
    // (rotation, a phone toolbar collapsing), the window event catches the rest,
    // and the loop compares devicePixelRatio for a DPR change with a fixed box.
    this.syncViewport();
    window.addEventListener('resize', () => this.syncViewport());
    new ResizeObserver(() => this.syncViewport()).observe(canvas);

    this.input.onPause = () => this.togglePause();
    this.input.onButton = () => this.haptics.play('tap');
    // the screens advertise these keys, so they have to work
    window.addEventListener('keydown', (ev) => {
      if (ev.repeat || ev.metaKey || ev.ctrlKey || ev.altKey) return;
      if (this.ui.isConfirming()) return;
      const k = ev.key.toLowerCase();
      const click = (act: string): void => {
        const el = document.querySelector(`[data-act="${act}"]`) as HTMLElement | null;
        if (el && !el.classList.contains('hidden')) el.click();
      };
      if (this.mode === 'menu') {
        if (k === 'enter' || k === ' ') { ev.preventDefault(); this.startRun(1); }
        else if (k === 'h') click('howto');
        else if (k === 'o') click('settings');
        else if (k === 'c') click('coop');
      } else if (this.mode === 'dead') {
        if (k === 'r' || k === 'enter') this.retry();
      } else if (this.mode === 'levelup') {
        if (k === '1' || k === '2' || k === '3') {
          const card = document.querySelectorAll<HTMLElement>('#luCards .card')[Number(k) - 1];
          card?.click();
        }
      }
    });
    this.input.onAnyInput = () => {
      this.audio.unlock();
    };
    document.addEventListener('visibilitychange', () => {
      const away = document.hidden;
      if (this.online === 'host') this.netHost?.setAway(away);
      else if (this.online === 'guest') this.netGuest?.setAway(away);
      if (!document.hidden) {
        // a background tab can lose its canvas backing store: repaint
        this.stillDirty = true;
        return;
      }
      if (this.mode === 'playing') this.pause();
      else this.persistActive();
    });
    window.addEventListener('pagehide', () => this.persistActive());

    this.toTitle();
    this.registerServiceWorker();
    requestAnimationFrame(this.frame);
  }

  /** A bare instance for the headless ambient test: no DOM, renderer or loop. */
  static headless(audio: AudioBus, state: SimState, world: World, coop: CoopState): Game {
    const g = Object.create(Game.prototype) as Game;
    Object.assign(g, {
      audio, state, world, coop,
      growlT: 999, heartT: 0, breathT: 0, stepT: 999, step2T: 0, doorT: 0, indoor: false, zone: 'street',
      enemyStates: new Map(), stateCueT: 0, smoother: new GuestSmoother(), netEvents: [], lureT: 0, survivorSeen: new Map(),
      haptics: new Haptics()
    });
    return g;
  }

  /** Inside a tap that starts a run: full screen and sideways, on Android. */
  private takeScreen(): void {
    if (this.settings.fullscreen && this.input.touch.enabled) goFullscreen();
  }

  private syncViewport(): void {
    this.renderer.resize();
    this.input.resize(this.renderer.vw, this.renderer.vh);
    // the backing store was cleared, so a still screen must paint again
    this.stillDirty = true;
  }

  /* ---------------- lifecycle ---------------- */

  /** The next run's town, built a house at a time while a menu is up. Building
      it all on the tap held a slow phone still for about two seconds. */
  private town: { seed: number; steps: Iterator<void>; done: boolean; wait: number } | null = null;

  private menuDrew = false;

  private readyTown(): void {
    if (!this.town) {
      const seed = freshSeed();
      // let the menu appear and settle first
      this.town = { seed, steps: prepareWorld(seed), done: false, wait: 20 };
    }
    const t = this.town;
    if (t.done || t.wait-- > 0) return;
    t.done = !!t.steps.next().done;
  }

  /** The seed for a new run, with whatever is left of its town built now. */
  private nextTown(): number {
    const t = this.town;
    this.town = null;
    if (!t) return freshSeed();
    while (!t.done) t.done = !!t.steps.next().done;
    return t.seed;
  }

  private startRun(players: number): void {
    this.players = clamp(players, 1, 2);
    this.closeNetwork();
    this.audio.stopBed();
    this.hospital = null;
    this.walkin = null;
    this.local = 0;
    this.online = null;
    this.input.beginRun(this.players === 2);
    this.seed = this.nextTown();
    this.world = getWorld(this.seed);
    this.state = makeState(this.seed, this.players);
    placeSurvivors(this.state, this.world);
    this.renderer.resetRun();
    this.renderer.camX = this.state.players[0].x;
    this.renderer.camY = this.state.players[0].y;
    this.syncSpawnRadius();
    this.mode = 'playing';
    this.ui.hideAll();
    this.audio.unlock();
    this.audio.startBed();
    this.audio.setEnabled(this.settings.sound);
    this.saveT = 0;
    this.acc = 0;
    this.growlT = 4;
    this.heartT = 0;
    this.stepT = 0;
    this.step2T = 0;
    this.doorT = 0;
    this.breathT = 0;
    this.zone = 'street';
    this.enemyStates.clear();
    this.stateCueT = 0;
    this.audio.setRoom(false);
    this.renderer.hud.announce('WAVE 1', this.players === 2 ? 'TWO SURVIVORS' : 'HOLD THE LINE');
    this.ui.toast(this.players === 2 ? 'Player two joined on this device' : 'Survive the night');
  }

  private continueRun(): void {
    const save = readRun();
    if (!save) {
      this.startFreshAfterBadSave();
      return;
    }
    try {
      this.state = resumeRun(save);
      if (!this.state.survivors) placeSurvivors(this.state, getWorld(this.state.seed));
    } catch {
      this.startFreshAfterBadSave();
      return;
    }
    this.closeNetwork();
    this.audio.stopBed();
    this.hospital = null;
    this.walkin = null;
    this.state.paused = this.state.pending.length > 0;
    this.local = 0;
    this.online = null;
    this.players = clamp(save.players ?? 1, 1, 2);
    this.input.beginRun(this.players === 2);
    this.seed = save.seed;
    this.world = getWorld(this.seed);
    const p = this.state.players[0];
    this.renderer.resetRun();
    this.renderer.camX = p.x;
    this.renderer.camY = p.y;
    this.syncSpawnRadius();
    this.mode = 'playing';
    this.ui.hideAll();
    this.audio.startBed();
    this.saveT = 0;
    this.acc = 0;
    this.growlT = 4;
    this.heartT = 0;
    this.stepT = 0;
    this.step2T = 0;
    this.doorT = 0;
    this.breathT = 0;
    this.zone = 'street';
    this.enemyStates.clear();
    this.stateCueT = 0;
    this.audio.setRoom(false);
    this.renderer.hud.announce('WAVE ' + save.wave, 'BACK ON THE STREET');
    const card = nextPending(this.state.pending, this.ownSlot());
    if (card) this.showLevelUp(card);
  }

  private startFreshAfterBadSave(): void {
    clearRun();
    this.startRun(1);
    this.ui.toast('No readable save — new run');
  }

  private pause(): void {
    if (this.mode !== 'playing') return;
    if (this.online === 'guest') {
      this.input.consumePresses();
      this.netGuest?.requestPause(true);
      return;
    }
    this.mode = 'paused';
    this.persistActive();
    this.ui.setPauseStats(this.state);
    this.ui.show('pause');
    this.input.mouse.down = false;
    // do not let a queued E or a guest press fire on resume
    this.input.consumePresses();
    this.remote2 = { ...this.remote2, presses: 0 };
    this.netHost?.sendPause(true);
  }

  private resume(): void {
    if (this.mode !== 'paused') return;
    if (this.online === 'guest') {
      this.netGuest?.requestPause(false);
      return;
    }
    this.mode = 'playing';
    this.ui.hideAll();
    this.audio.unlock();
    this.netHost?.sendPause(false);
  }

  private togglePause(): void {
    if (this.ui.cancelConfirm()) return;
    if (this.mode === 'playing') this.pause();
    else if (this.mode === 'paused') this.resume();
  }

  private abandon(): void {
    clearRun();
    this.closeNetwork();
    this.players = 1;
    this.mode = 'menu';
    this.audio.stopBed();
    this.state = makeState(this.seed, 1);
    this.toTitle();
  }

  private toTitle(): void {
    this.closeNetwork();
    this.players = 1;
    const h = this.hospital;
    const w = this.walkin;
    this.hospital = null;
    this.walkin = null;
    // the menu shows the street, never the floor you quit on
    this.world = h ? h.streetWorld : w ? w.streetWorld : getWorld(this.seed);
    // a new title is a new run: never show a room opened in the last one
    this.renderer.resetRun();
    this.menuT = 1;
    this.mode = 'menu';
    this.audio.stopBed();
    this.ui.setMeta(this.meta, !!readRun());
    this.ui.resetOnline();
    this.ui.show('title');
  }

  /** Drop the phone link, if any, and return this phone to solo state. */
  private closeNetwork(): void {
    const host = this.netHost;
    const guest = this.netGuest;
    this.netHost = null;
    this.netGuest = null;
    this.online = null;
    this.local = 0;
    this.remote2 = emptyInput();
    this.resetElevator();
    host?.destroy();
    guest?.destroy();
  }

  /* ---------------- online lobby and phone link ---------------- */

  private hostOnline(): void {
    if (this.netHost || this.netGuest) return;
    this.closeNetwork();
    this.online = 'host';
    this.local = 0;
    const code = makeRoomCode();
    this.ui.setOnlineHost(code);
    this.netHost = new OnlineHost(code, {
      onReady: () => this.onlineReady(),
      onInput: (input) => {
        // a press is one-shot: keep a bit the host has not used yet, even if
        // the next 30 Hz guest input arrives before the next host frame
        this.remote2 = { ...input, presses: this.remote2.presses | input.presses };
      },
      onPerk: (id) => this.applyGuestPerk(id),
      onCraft: (id) => { craft(this.state, 1, id, this.streetOnly()); },
      onElevator: () => this.guestElevator(),
      onFloor: (floor) => this.guestFloor(floor),
      onRetry: () => this.startOnlineHost(),
      onPauseRequest: (on) => {
        if (on) this.pause();
        else this.resume();
      },
      onDisconnect: () => this.onlineDisconnect(),
      onError: (msg) => this.ui.setOnlineStatus(msg)
    });
  }

  private joinOnline(raw: string): void {
    if (this.netHost || this.netGuest) return;
    const code = normalizeCode(raw);
    if (code.length !== 5) {
      this.ui.setOnlineJoinStatus('Enter the 5-character code.');
      return;
    }
    this.closeNetwork();
    this.online = 'guest';
    this.local = 0;
    this.ui.setOnlineJoinStatus('Connecting…');
    this.netGuest = new OnlineGuest(code, {
      onConnected: () => this.ui.setOnlineJoinStatus('Linked. Waiting for the host to start…'),
      onReconnecting: () => {
        this.ui.setOnlineJoinStatus('Link lost. Reconnecting…');
        this.ui.toast('Link lost. Reconnecting…');
      },
      onStart: (st) => this.startGuest(st),
      onState: (st, events) => this.applyGuestState(st, events),
      onPause: (on) => this.guestPause(on),
      onDisconnect: () => this.onlineDisconnect(),
      onError: (msg) => this.ui.setOnlineJoinStatus(msg)
    });
  }

  private onlineLeave(): void {
    this.closeNetwork();
    this.toTitle();
    this.ui.resetOnline();
  }

  private onlineDisconnect(): void {
    if (this.online === 'guest') {
      this.ui.toast('The other phone dropped out');
      this.closeNetwork();
      this.toTitle();
      return;
    }
    this.onlineHostLost();
  }

  /** The guest link opened again on the same room code. */
  private onlineReady(): void {
    this.ui.setOnlineReady(true);
    // in the lobby the host chooses when the run starts
    if (this.online !== 'host' || this.mode === 'menu') return;
    // a returning guest needs the whole world, not the tail of the stream
    this.netHost?.start(this.seed, this.state);
    if (this.mode === 'paused') this.netHost?.sendPause(true);
    this.ui.toast('Partner linked again');
  }

  /** Keep the room and the peer alive: the same guest can rejoin this code. */
  private onlineHostLost(): void {
    if (this.online !== 'host') return;
    this.ui.toast('Partner lost. Waiting for the phone to rejoin');
    this.ui.setOnlineReady(false);
    this.ui.setOnlineStatus('Partner lost. Waiting for the phone to rejoin…');
    // the guest's last input is stale; do not let it use a lift or medkit
    this.remote2 = emptyInput();
    // the guest's unclaimed upgrade would otherwise freeze the host forever
    this.state.pending = this.state.pending.filter((q) => q.slot === 0);
    if (this.state.pending.length === 0) this.state.paused = false;
    if (this.mode === 'waiting') {
      const card = nextPending(this.state.pending, 0);
      if (card) this.showLevelUp(card);
      else {
        this.mode = 'playing';
        this.ui.hideAll();
      }
    }
    if (this.mode === 'playing') this.pause();
  }

  /** Host begins a live two-phone run and sends the first snapshot. */
  private startOnlineHost(): void {
    const net = this.netHost;
    if (!net) return;
    if (!net.connected) {
      this.ui.setOnlineStatus('The guest is not linked yet.');
      return;
    }
    this.hospital = null;
    this.walkin = null;
    this.input.beginRun(false);
    this.seed = this.nextTown();
    this.world = getWorld(this.seed);
    this.state = makeState(this.seed, 2);
    placeSurvivors(this.state, getWorld(this.seed));
    // Both online sides use the same entry helper: slot 0 here, slot 1 on the
    // guest, and the state count keeps the host hearing the guest's footsteps.
    enterCoopRun(this.coop, this.state.players, 'host');
    this.remote2 = emptyInput();
    const p = this.state.players[0];
    this.renderer.resetRun();
    this.renderer.camX = p.x;
    this.renderer.camY = p.y;
    this.syncSpawnRadius();
    this.resetElevator();
    this.mode = 'playing';
    this.ui.hideAll();
    this.audio.unlock();
    this.audio.startBed();
    this.audio.setEnabled(this.settings.sound);
    this.saveT = 0;
    this.netT = 0;
    this.netEvents = [];
    this.acc = 0;
    this.growlT = 4;
    this.heartT = 0;
    this.stepT = 0;
    this.step2T = 0;
    this.doorT = 0;
    this.breathT = 0;
    this.zone = 'street';
    this.enemyStates.clear();
    this.stateCueT = 0;
    this.audio.setRoom(false);
    this.renderer.hud.announce('WAVE 1', 'PARTNER LINKED');
    this.ui.toast('Partner linked');
    if (!net.start(this.seed, this.state)) {
      this.mode = 'menu';
      this.ui.show('coop');
      this.ui.setOnlineStatus('The link dropped. Ask the guest to join again.');
    }
  }

  /** Guest receives the host's run and takes camera control of player two. */
  private startGuest(st: SimState): void {
    // One shared entry call sets the real slot, player count and cue. The
    // guest's state has two survivors even when its local keys are one.
    enterCoopRun(this.coop, st.players, 'guest');
    this.input.beginRun(false);
    this.hospital = null;
    this.walkin = null;
    this.seed = st.seed;
    this.world = getWorld(st.seed);
    restoreAmbient(st);
    this.state = st;
    this.smoother.reset();
    this.smoother.snapshot(st, null);
    if (st.over) {
      // a reconnect can arrive after the run ended; no packet still carries
      // the death/over events, so this path must sound them itself
      this.die();
      return;
    }
    this.renderer.resetRun();
    const p = st.players[1] ?? st.players[0];
    this.renderer.camX = p.x;
    this.renderer.camY = p.y;
    this.syncSpawnRadius();
    this.resetElevator();
    this.mode = 'playing';
    this.ui.hideAll();
    this.audio.unlock();
    this.audio.startBed();
    this.audio.setEnabled(this.settings.sound);
    this.netT = 0;
    this.netEvents = [];
    this.saveT = 0;
    this.acc = 0;
    this.growlT = 4;
    this.heartT = 0;
    this.stepT = 0;
    this.step2T = 0;
    this.doorT = 0;
    this.breathT = 0;
    this.zone = 'street';
    this.enemyStates.clear();
    this.stateCueT = 0;
    this.audio.setRoom(false);
    this.renderer.hud.announce('WAVE ' + Math.max(1, st.wave), 'PARTNER LINKED');
    this.ui.toast('You are player two');
    // a reconnect can land while the guest still owes the host a perk pick
    const card = nextPending(this.state.pending, 1);
    if (card) this.showLevelUp(card);
  }

  /** Keep host events for the next snapshot. A slow link that drops frames
      keeps the newest; the per-step event cap is 400, so this stays small. */
  private queueNetEvents(events: SimEvent[]): void {
    if (events.length === 0) return;
    for (const e of events) this.netEvents.push(e);
    if (this.netEvents.length > 600) this.netEvents.splice(0, this.netEvents.length - 600);
  }

  private applyGuestState(st: SimState, events: SimEvent[]): void {
    const prevDrawn = this.state;
    restoreAmbient(st);
    if (st.seed !== this.state.seed) {
      // the host walked through a hospital door or took a floor: follow the world
      this.seed = st.seed;
      this.world = getWorld(st.seed);
      this.renderer.fx.reset();
      const gp = st.players[1] ?? st.players[0];
      if (gp) {
        this.renderer.camX = gp.x;
        this.renderer.camY = gp.y;
      }
    }
    this.state = st;
    this.smoother.snapshot(st, prevDrawn);
    // the host's prompt belongs to player one; the guest shows its own zone
    const gp = st.players[1] ?? st.players[0];
    if (gp) st.hudPrompt = this.useZone(gp)?.label ?? '';
    // the final packet carries the death and over events; play them before
    // finalizing, or the guest loses the last sounds of the run
    if (events.length > 0) this.react(events);
    if (this.state.over) {
      if (this.mode !== 'dead') {
        this.die(
          events.some((e) => e.t === 'death'),
          events.some((e) => e.t === 'over')
        );
      }
      return;
    }
    if (this.mode === 'waiting') {
      // a second card set can arrive while the guest waits on the first
      const card = nextPending(this.state.pending, 1);
      if (card) this.showLevelUp(card);
      else {
        this.mode = 'playing';
        this.ui.hideAll();
      }
      return;
    }
    if (this.mode === 'playing') {
      const card = nextPending(this.state.pending, 1);
      if (card) this.showLevelUp(card);
    }
  }

  private guestPause(on: boolean): void {
    if (on) {
      if (this.mode !== 'playing') return;
      this.mode = 'paused';
      // the host pauses for our lift choice; keep the floor list, not the menu
      if (!this.elevatorPending) {
        this.ui.setPauseStats(this.state);
        this.ui.show('pause');
      } else if (this.pendingFloor !== null) {
        // the pick landed before the pause; the host applies it now
        this.netGuest?.sendFloor(this.pendingFloor);
        this.pendingFloor = null;
      }
      this.input.mouse.down = false;
      this.input.consumePresses();
    } else if (this.mode === 'paused') {
      this.mode = 'playing';
      this.elevatorPending = false;
      this.pendingFloor = null;
      this.clearElevatorTimer();
      this.ui.hideAll();
      this.audio.unlock();
    }
  }

  /** Guest lift use: pick any floor here; the host applies the choice. */
  private guestElevatorPick(): void {
    if (this.online !== 'guest' || this.elevatorPending) return;
    const current = isHospitalSeed(this.state.seed) ? decodeHospitalSeed(this.state.seed).floor : -1;
    if (current < 0) return;
    this.elevatorPending = true;
    this.netGuest?.requestElevator();
    this.ui.showElevator(FLOORS, current, (floor) => {
      // the host may not have paused yet; send at once if it has, else hold
      if (this.mode === 'paused') this.netGuest?.sendFloor(floor);
      else this.pendingFloor = floor;
      this.ui.hideAll();
    }, () => {
      this.pendingFloor = null;
      this.netGuest?.requestPause(false);
      this.ui.hideAll();
    });
    // the host pauses at once; if it is busy, close the list instead of trapping
    this.clearElevatorTimer();
    this.elevatorT = setTimeout(() => {
      this.elevatorT = null;
      if (!this.elevatorPending || this.mode !== 'playing') return;
      this.elevatorPending = false;
      this.pendingFloor = null;
      this.ui.hideAll();
      this.ui.toast('The other phone is busy');
      this.netGuest?.requestPause(false);
    }, 1600);
  }

  private resetElevator(): void {
    this.elevatorPending = false;
    this.pendingFloor = null;
    this.clearElevatorTimer();
  }

  private clearElevatorTimer(): void {
    if (this.elevatorT !== null) clearTimeout(this.elevatorT);
    this.elevatorT = null;
  }

  /** Host applies the guest's perk choice; only the host owns the sim. */
  private applyGuestPerk(id: string): void {
    if (!nextPending(this.state.pending, 1)) return;
    choosePerk(this.state, 1, id);
    this.audio.levelUp();
    const own = nextPending(this.state.pending, 0);
    if (own) {
      // the host's own card is next; push this state before the loop stops
      this.netHost?.sendState(this.state, []);
      this.showLevelUp(own);
      return;
    }
    if (nextPending(this.state.pending, 1)) {
      this.holdForGuest();
      return;
    }
    // play resumes, so the next loop frame sends the guest its choice
    this.mode = 'playing';
    this.ui.hideAll();
  }

  private wipe(): void {
    this.meta = { bestWave: 0, bestKills: 0, bestTime: 0, runs: 0, totalKills: 0 };
    saveMeta(this.meta);
    clearRun();
    this.ui.setMeta(this.meta, false);
  }

  private applySettings(s: Settings): void {
    this.settings = { ...s };
    this.input.aimOnly = s.autoFire;
    this.haptics.enabled = s.haptics;
    saveSettings(this.settings);
    this.audio.setEnabled(this.settings.sound);
    this.audio.setVolume(this.settings.volume);
    this.audio.setMusic(this.settings.music);
    this.ui.syncSettings(this.settings);
  }

  private retry(): void {
    if (this.online === 'host') {
      this.startOnlineHost();
      return;
    }
    if (this.online === 'guest') {
      this.netGuest?.requestRetry();
      return;
    }
    this.startRun(this.players);
  }

  /** This phone's slot on a link; null on a solo or shared screen, where any card will do. */
  private ownSlot(): 0 | 1 | null {
    if (this.online === 'guest') return 1;
    if (this.online === 'host') return 0;
    return null;
  }

  /** Hold the host sim while the guest picks, and push the card it is owed. */
  private holdForGuest(): void {
    this.mode = 'waiting';
    this.ui.hideAll();
    this.ui.toast('Partner is choosing an upgrade');
    // the loop stops in this mode: the guest must get its card before that
    this.netHost?.sendState(this.state, []);
  }

  private pickPerk(id: string): void {
    const own = this.ownSlot();
    const pending = nextPending(this.state.pending, own);
    if (!pending) {
      this.mode = 'playing';
      return;
    }
    this.audio.levelUp();
    if (this.online === 'guest') {
      // only the host owns the sim: ask it to apply the choice, then wait
      this.netGuest?.sendPerk(id);
      this.mode = 'waiting';
      this.ui.hideAll();
      this.ui.toast('Waiting for the host…');
      return;
    }
    choosePerk(this.state, pending.slot, id);
    if (this.online === 'host' && nextPending(this.state.pending, 1)) {
      this.holdForGuest();
      return;
    }
    const next = nextPending(this.state.pending, own);
    if (next) this.showLevelUp(next);
    else {
      this.mode = 'playing';
      this.ui.hideAll();
    }
  }

  private showLevelUp(card: PendingCard): void {
    this.mode = 'levelup';
    // an upgrade card takes over the screen; drop a queued use or perk press
    this.input.consumePresses();
    this.remote2 = { ...this.remote2, presses: 0 };
    const p = this.state.players[card.slot];
    this.haptics.play('level');
    this.ui.showLevelUp(card.options, p ? p.level : 1, (id) => this.pickPerk(id));
  }

  /* ---------------- loop ---------------- */

  private loop(now: number): void {
    // dragging the window to a 2x monitor changes the DPR without resizing the
    // box, and no window event fires: notice it here and rebuild the buffer
    if (this.renderer.deviceRatio !== (window.devicePixelRatio || 1)) this.syncViewport();
    // a 120 Hz phone would draw every picture twice: skip the refreshes between
    if (this.renderer.phone && !this.pacer.shouldDraw(now)) {
      requestAnimationFrame(this.frame);
      return;
    }
    const t = now / 1000;
    const rawDt = this.last === 0 ? 1 / 60 : t - this.last;
    this.last = t;
    const dt = clamp(this.pacer.steady(rawDt), 0, 0.1);
    // two thumbs keep a phone awake, but a partner picking an upgrade or a lobby
    // does not, and a phone that locks drops the link
    this.awake.set(this.online !== null || this.mode === 'playing' || this.mode === 'levelup');
    if (this.mode !== this.prevMode) {
      this.prevMode = this.mode;
      this.stillDirty = true;
    }

    if (this.mode === 'playing') this.update(dt, rawDt);
    else if (this.mode === 'menu') {
      // the backdrop drifts slowly behind a blurred overlay: 30 Hz reads the same
      this.menuT += dt;
      // on a slow phone every frame is due a drawing: take turns, or the next
      // town would never be built
      const turn = this.menuDrew && !this.town?.done;
      this.menuDrew = false;
      if (this.menuT >= 1 / 30 && !turn) {
        this.menuDrew = true;
        this.renderer.renderMenu(this.world, this.menuT);
        this.menuT = 0;
      } else this.readyTown();
    } else if (this.stillDirty) {
      // paused, dead, level-up, waiting: the renderer is called with dt 0, so
      // the frame cannot change. Draw it once instead of 60 times a second.
      this.stillDirty = false;
      const p = this.state.players[this.local] ?? this.state.players[0];
      const eyes = this.visibilityEyes(p);
      this.renderer.render(this.state, this.world, p, this.settings, 0, rawDt, eyes,
        p.alive ? p : undefined);
    }
    if (this.mode === 'dead') this.readyTown();
    // the menu theme on the title and after a death; in a run, the game theme
    // comes back every few minutes and the clock waits while paused
    this.audio.music(this.mode === 'menu' || this.mode === 'dead' ? 'menu'
      : this.mode === 'playing' ? 'play' : 'hold', dt);

    requestAnimationFrame(this.frame);
  }

  private syncSpawnRadius(): void {
    this.renderer.syncSpawnRadius(this.state);
  }

  private update(dt: number, frameDt: number): void {
    if (this.online === 'guest') {
      this.updateGuest(dt, frameDt);
      return;
    }
    const st = this.state;
    const p = st.players[this.local] ?? st.players[0];
    // the sim must know the current view before it spawns this step
    this.syncSpawnRadius();
    const inHand = p.arsenal[p.cur];
    this.input.holdingThrown = !!inHand && !!WEAPONS[inHand.id].thrown;
    const raw1 = this.input.poll();
    this.craftBench(raw1, p);
    const aim = this.input.aim(p.x, p.y, this.renderer.camX, this.renderer.camY, this.renderer.zoom, p.angle);

    const inputs: InputState[] = [];
    const i1 = { ...raw1, aim: p.alive ? aim : p.angle, auto: this.settings.autoFire };
    inputs.push(i1);
    // player two: the guest phone on a link, or the second pad and keys here
    const p2 = st.players.length > 1 ? st.players[1] : null;
    const raw2 = p2 && this.online !== 'host' ? this.input.pollPartner() : null;
    const p2input = this.online === 'host' ? this.remote2 : raw2;
    // the host folds the guest's latest phone input into its own sim
    if (this.online === 'host' && st.players.length > 1) inputs.push(this.remote2);
    else if (p2 && p2input) inputs.push({ ...p2input, aim: p2.alive ? p2input.aim : p2.angle, auto: this.settings.autoFire });

    // a door, a lift call or the way out: E is a use key when a zone is underfoot
    if (this.checkUse(st, p, i1, true)) {
      this.afterWorldChange();
      return;
    }
    // player two can open the same doors and call the lift
    if (p2 && p2input && this.checkUse(st, p2, p2input, false)) {
      if (p2input === raw2) this.input.consumePresses();
      this.afterWorldChange();
      return;
    }

    this.acc += dt;
    let steps = 0;
    // a press fires once per press: only the first step of a frame sees it. The
    // stripped copy is built once per frame, not once per fixed step.
    let held: InputState[] | null = null;
    // the hair of slack keeps rounding from turning one step into none
    while (this.acc >= STEP - 1e-7 && steps < 6) {
      if (steps === 0) {
        step(st, this.world, inputs, STEP);
      } else {
        held ??= inputs.map((i) => ({ ...i, presses: 0 }));
        step(st, this.world, held, STEP);
      }
      this.acc -= STEP;
      steps++;
      if (st.paused || st.over) break;
    }
    if (steps === 0) this.acc = Math.min(this.acc, STEP);
    else this.input.consumePresses();
    // the guest's presses were folded into this frame's first step
    if (this.online === 'host' && this.remote2.presses !== 0) {
      this.remote2 = { ...this.remote2, presses: 0 };
    }

    // running off the top of the flight (or down it) changes the floor
    if (this.hospital) {
      if (this.checkStairs(p)) {
        this.afterWorldChange();
        return;
      }
      if (p2 && this.checkStairs(p2)) {
        this.afterWorldChange();
        return;
      }
    }

    const events = drainEvents(st);
    this.react(events);

    // the guest phone only draws: the host sends it the whole world
    if (this.netHost) {
      this.queueNetEvents(events);
      this.netT += dt;
      // a run that just ended sends at once, so the death and over events
      // reach the guest with the final state
      if (this.netT >= 1 / 15 || st.over) {
        this.netT = 0;
        if (this.netHost.sendState(st, this.netEvents)) this.netEvents = [];
      }
    }

    if (st.over) {
      this.die(
        events.some((e) => e.t === 'death'),
        events.some((e) => e.t === 'over')
      );
      return;
    }
    const card = nextPending(st.pending, this.ownSlot());
    if (card) {
      this.showLevelUp(card);
      return;
    }
    if (this.online === 'host' && nextPending(st.pending, 1)) {
      // freeze the host sim until the guest has chosen its perk
      this.holdForGuest();
      return;
    }

    this.ambient(dt, p);

    this.saveT += dt;
    if (this.saveT > 5) {
      this.saveT = 0;
      this.persist();
    }

    this.renderer.pointerWorld = this.input.pointerWorld(this.renderer.camX, this.renderer.camY, this.renderer.zoom);
    // local co-op shares one screen: either survivor can open a room. Online
    // play only uses this phone's own survivor.
    const eyes = this.visibilityEyes(p);
    // the renderer resolves the focus itself, so a downed player one hands the
    // camera to whoever is still standing without a second copy of that rule here
    this.renderer.render(st, this.world, p, this.settings, dt, frameDt, eyes,
      p.alive ? p : undefined);
    this.renderer.prepare(this.world, AHEAD_MS);
  }

  /** The craft bench: its key opens and closes a panel on this phone only.
      The press never reaches the sim; a pick is a sim action (the guest
      sends it to the host, like a perk). */
  private craftBench(raw: InputState, p: PlayerState): void {
    if (raw.presses & PRESS.craft) {
      raw.presses &= ~PRESS.craft;
      // a press can sit in the mask across a frame that ran no step: toggle once
      const now = performance.now();
      if (now - this.craftAt < 250) return;
      this.craftAt = now;
      if (this.ui.craftOpen()) this.ui.hideCraft();
      else if (p.alive) {
        this.ui.showCraft(p, (id) => this.craftPick(id), () => this.ui.hideCraft());
      }
    }
    if (this.ui.craftOpen()) {
      if (!p.alive) this.ui.hideCraft();
      else this.ui.refreshCraft(p);
    }
  }

  private craftPick(id: string): void {
    if (this.online === 'guest') {
      this.netGuest?.sendCraft(id);
      return;
    }
    if (!craft(this.state, this.local, id, this.streetOnly())) this.audio.dry();
  }

  /** Doorways can only be boarded on the street, not inside a store or upstairs. */
  private streetOnly(): World | undefined {
    return this.hospital || this.walkin ? undefined : this.world;
  }

  /** Guest phones do not step the sim. They send input and draw snapshots. */
  private updateGuest(dt: number, frameDt: number): void {
    const st = this.state;
    const p = st.players[1] ?? st.players[0];
    const inHand = p.arsenal[p.cur];
    this.input.holdingThrown = !!inHand && !!WEAPONS[inHand.id].thrown;
    const raw1 = this.input.poll();
    this.craftBench(raw1, p);
    const aim = this.input.aim(p.x, p.y, this.renderer.camX, this.renderer.camY, this.renderer.zoom, p.angle);
    const input = { ...raw1, aim: p.alive ? aim : p.angle, auto: this.settings.autoFire };
    // the lift is a floor list, not an up/down press: open it on this phone and
    // keep the medkit bit out of the input so the host does not ride one floor
    const zone = this.useZone(p);
    if (zone && (zone.kind === 'elevator-up' || zone.kind === 'elevator-down') &&
      (input.presses & PRESS.medkit) !== 0) {
      input.presses &= ~PRESS.medkit;
      this.guestElevatorPick();
    }
    this.netT += dt;
    if (this.netT >= 1 / 30) {
      this.netT = 0;
      this.netGuest?.sendInput(input);
      // one-shot presses must wait for a send; clearing them on a frame that
      // sent nothing loses a door or lift press
      this.input.consumePresses();
    }
    if (st.over) {
      if (this.mode !== 'dead') this.die();
      return;
    }
    if (this.mode !== 'playing') return;
    const card = nextPending(this.state.pending, 1);
    if (card) {
      this.showLevelUp(card);
      return;
    }
    this.ambient(dt, p);
    this.smoother.frame(st, this.world, dt);
    this.renderer.pointerWorld = this.input.pointerWorld(this.renderer.camX, this.renderer.camY, this.renderer.zoom);
    this.renderer.render(st, this.world, p, this.settings, dt, frameDt, undefined,
      p.alive ? p : undefined);
    this.renderer.prepare(this.world, AHEAD_MS);
  }

  /** The survivors whose eyes can open a room on this screen. */
  private visibilityEyes(p: PlayerState): PlayerState[] {
    return this.online ? [p] : this.state.players.filter((q) => q.alive);
  }

  /** True when the local survivor stands inside a walk-in building or a ward. */
  private insideBuilding(p: { x: number; y: number }): boolean {
    return roomZoneAt(this.world, p.x, p.y) !== 'street';
  }

  /** Shared growl, heartbeat and dread mix for solo, host and guest phones. */
  ambient(dt: number, p: SimState['players'][number]): void {
    const st = this.state;
    this.audio.tick(dt);
    // a room hum and the door that put you in it, both driven by the same place
    const zone = roomZoneAt(this.world, p.x, p.y);
    const indoors = zone !== 'street';
    this.doorT -= dt;
    if (zone !== this.zone) {
      // Exiting: the door is still a room sound, so play it before the mix
      // changes back to the street. Entering: the room mix is already on.
      if (!indoors && this.doorT <= 0) {
        this.audio.playDirect('door', 0, true);
        this.doorT = 0.9;
      }
      this.zone = zone;
      this.audio.setRoomTone(zone);
      // a body on the threshold must not rattle the door every other frame
      if (indoors && this.doorT <= 0) {
        // The outside face of an entrance is the street mix; the exit door
        // above keeps the indoor mix while the room changes back.
        this.audio.playDirect('door', 0, false);
        this.doorT = 0.9;
      }
    }
    // A floor change calls endScene(), which stops the old room tone without
    // changing the zone. Re-asserting the zone here restarts the right hum.
    this.audio.setRoomTone(zone);
    const speed = Math.hypot(p.vx, p.vy);
    this.stepT -= dt;
    if (p.alive && speed > 18 && this.stepT <= 0) {
      this.stepT = speed > 280 ? 0.255 : 0.43;
      const surface = floorAt(this.world, p.x, p.y);
      this.audio.playDirect(`step:${surface}`, 0, indoors, speed > 280);
    }
    // a holdout that just joined, or a follower that just fell, gets a line
    for (const s of st.survivors ?? []) {
      const was = this.survivorSeen.get(s.id);
      const now = s.alive ? s.leader : -2;
      if (was !== undefined && was !== now) {
        if (was === -1 && now >= 0) this.ui.toast(`${s.name} joins ${now === this.local ? 'you' : 'your partner'}`);
        else if (now === -2 && was >= 0) this.ui.toast(`${s.name} is down`);
      }
      this.survivorSeen.set(s.id, now);
    }

    // Beeping noisemakers: twice a second, panned and faded by distance.
    this.lureT -= dt;
    if (this.lureT <= 0) {
      this.lureT = 0.5;
      for (const f of st.flares ?? []) {
        if (!f.lure || f.life <= 0) continue;
        const dx = f.x - p.x;
        const dy = f.y - p.y;
        if (Math.hypot(dx, dy) > 1400) continue;
        this.audio.lureBeep(panForEvent(dx), nearGainForEvent(dx, dy));
      }
    }
    // A second survivor on the same device or on the phone must be heard.
    // This shipping per-frame helper selects the other slot, reads its room
    // and plays the cue through the real AudioBus; the state decides the cue.
    const local: 0 | 1 = this.local === 1 ? 1 : 0;
    this.step2T = ambientPartnerStep(
      this.audio, st.players, local, (mate) => this.insideBuilding(mate), dt, this.step2T,
      (mate) => floorAt(this.world, mate.x, mate.y)
    );
    // Short states (detect, windup, strike) last a few frames, so a random
    // growl timer can never catch them. Poll nearby state changes instead and
    // play the matching cue on entry. One cue per short window keeps a horde
    // from building a wall of voices.
    this.stateCueT -= dt;
    if (this.stateCueT <= 0) {
      let played = false;
      for (const e of st.enemies) {
        if (Math.abs(e.x - p.x) >= 900 || Math.abs(e.y - p.y) >= 900) continue;
        const state = enemyAIState(e.ai) ?? 'chase';
        const prev = this.enemyStates.get(e.id);
        this.enemyStates.set(e.id, state);
        if (prev !== undefined && prev === state) continue;
        const pan = clamp((e.x - p.x) / 760, -1, 1);
        const range = Math.hypot(e.x - p.x, e.y - p.y);
        const nearGain = clamp(1 - range / 1200, 0.12, 1);
        // A windup or strike is a warning even from across the street. Keep
        // its critical floor above the ducked bed instead of letting distance
        // turn it into an inaudible detail.
        const threat = state === 'detect' || state === 'windup' || state === 'strike';
        this.audio.playState(state, e.kind, pan, threat ? Math.max(nearGain, 0.9) : nearGain);
        this.stateCueT = STATE_CUE_INTERVAL;
        played = true;
        break;
      }
      if (!played) this.stateCueT = 0.05;
    }
    if (this.enemyStates.size > 256) {
      const live = new Set(st.enemies.map((e) => e.id));
      for (const id of this.enemyStates.keys()) if (!live.has(id)) this.enemyStates.delete(id);
    }
    this.growlT -= dt;
    if (this.growlT <= 0) {
      this.growlT = 3.2 + Math.random() * 4;
      const near = st.enemies.filter((e) => Math.abs(e.x - p.x) < 900 && Math.abs(e.y - p.y) < 900);
      if (near.length > 0) {
        const e = near[Math.floor(Math.random() * near.length)];
        const pan = clamp((e.x - p.x) / 760, -1, 1);
        const range = Math.hypot(e.x - p.x, e.y - p.y);
        const nearGain = clamp(1 - range / 1200, 0.12, 1);
        // This is a non-critical ambient growl, not a state-entry cue. It must
        // not bypass the state-cue rate limit.
        this.audio.growl(pan, 0.75 + Math.random() * 0.5, 'ambient', nearGain, undefined, e.kind);
      }
    }
    const viewer = st.players.find((q) => q.alive) ?? p;
    const hpFrac = viewer.hp / viewer.maxHp;
    if (hpFrac < 0.32 && viewer.alive) {
      this.heartT -= dt;
      if (this.heartT <= 0) {
        this.heartT = 0.52 + hpFrac * 0.7;
        this.audio.heartbeat(1 - hpFrac);
      }
      this.breathT -= dt;
      if (this.breathT <= 0) {
        this.breathT = 1.6 + hpFrac * 1.6;
        this.audio.breathe(1 - hpFrac);
      }
    }
    this.audio.setDread(clamp(st.darkness * 0.7 + (1 - hpFrac) * 0.4, 0, 1));
  }

  /** What this phone's survivor would feel, as a buzz in the hand. */
  private feel(e: SimEvent, p: PlayerState): void {
    const close = (x: number, y: number, r: number): boolean => Math.hypot(x - p.x, y - p.y) < r;
    if (e.t === 'hurt') {
      if (e.player === p.slot) this.haptics.play('hurt');
    } else if (e.t === 'shot') {
      if (!e.npc && e.player === p.slot && e.weapon === 'shotgun') this.haptics.play('shotgun');
    } else if (e.t === 'explode') {
      if (e.kind !== 'smoke' && close(e.x, e.y, 620)) this.haptics.play('blast');
    } else if (e.t === 'slam') {
      if (close(e.x, e.y, 460)) this.haptics.play('blast');
    } else if (e.t === 'down') {
      this.haptics.play(e.player === p.slot ? 'death' : 'blast');
    } else if (e.t === 'revive') {
      this.haptics.play('level');
    } else if (e.t === 'wave') {
      if (e.boss) this.haptics.play('boss');
    }
  }

  private react(events: SimEvent[]): void {
    const st = this.state;
    const p = st.players[this.local] ?? st.players[0];
    for (const e of events) {
      const pan = 'x' in e ? panForEvent(e.x - p.x) : 0;
      const near = 'x' in e ? nearGainForEvent(e.x - p.x, e.y - p.y) : 1;
      // one central cue table covers every event, including cash and over
      this.audio.playEvent(e, pan, near);
      this.feel(e, p);
      if (e.t === 'kill') {
        this.renderer.hud.addKill(ENEMIES[e.kind].name);
      } else if (e.t === 'wave') {
        const mod = WAVE_MODIFIERS[st.modifier];
        this.renderer.hud.announce('WAVE ' + e.wave, e.boss ? 'ABOMINATION INBOUND' : mod && mod.name ? mod.name + ' — ' + mod.desc : '');
        this.ui.toast(e.boss ? `Wave ${e.wave} — the Abomination walks` : `Wave ${e.wave}`);
      }
    }
    this.renderer.onEvents(events, st);
  }

  /** `deathCue` and `overCue` say the final event packet already played them. */
  private die(deathCue = false, overCue = false): void {
    const st = this.state;
    const p = st.players[this.local] ?? st.players[0];
    this.mode = 'dead';
    this.haptics.play('death');
    this.audio.stopBed();
    // the solo and host paths pass their final events through react first; a
    // reconnect has no packet, so the fallback fills only the missing cues
    if (!deathCue) this.audio.death();
    if (!overCue) this.audio.over();
    const accuracy = p.shots > 0 ? Math.round((p.hits / p.shots) * 100) : 0;
    this.meta.runs++;
    this.meta.totalKills += st.kills;
    this.meta.bestWave = Math.max(this.meta.bestWave, st.wave);
    this.meta.bestKills = Math.max(this.meta.bestKills, st.kills);
    this.meta.bestTime = Math.max(this.meta.bestTime, st.time);
    saveMeta(this.meta);
    clearRun();
    this.renderer.addShake(18);
    this.ui.setDeath({ wave: st.wave, kills: st.kills, time: st.time, accuracy, level: p.level });
  }

  /** Save every live run state, including waiting level-up cards. */
  private persistActive(): void {
    // online runs live on the link; a stale two-phone save would resume solo
    if (this.online) return;
    if (this.mode === 'playing' || this.mode === 'paused' || this.mode === 'levelup') this.persist();
  }

  private persist(): void {
    if (this.online) return;
    // a save made indoors puts the survivor back on the street, and carries
    // the wounds and loot earned inside so quitting is not a free heal
    const h = this.hospital;
    const w = this.walkin;
    if (h) {
      for (let i = 0; i < this.state.players.length && i < h.street.players.length; i++) {
        copyRunStats(this.state.players[i], h.street.players[i]);
      }
    }
    if (w) {
      for (let i = 0; i < this.state.players.length && i < w.street.players.length; i++) {
        copyRunStats(this.state.players[i], w.street.players[i]);
      }
    }
    const st = h ? h.street : w ? w.street : this.state;
    if (!st.players[0].alive) return;
    persistRun(st);
  }

  /* ---------------- Mercy General ---------------- */

  private triggerAt(p: PlayerState): WorldTrigger | null {
    const list = this.world.triggers;
    if (!list) return null;
    for (const t of list) {
      if (p.x > t.x - 18 && p.x < t.x + t.w + 18 && p.y > t.y - 18 && p.y < t.y + t.h + 18) return t;
    }
    return null;
  }

  /** E is medkit and buy; inside a hospital zone it becomes "use". */
  private checkUse(st: SimState, p: PlayerState, input: InputState, prompt: boolean): boolean {
    const t = this.useZone(p);
    if (prompt) st.hudPrompt = t ? t.label : '';
    if (!t || (input.presses & PRESS.medkit) === 0) return false;
    input.presses &= ~PRESS.medkit;
    // a level change must eat the press: otherwise the exit door is also the
    // enter door on the next frame, and one E would both ride and heal
    if (prompt) this.input.consumePresses();
    switch (t.kind) {
      case 'enter-hospital': return this.enterHospital();
      case 'exit-hospital': return this.leaveHospital();
      case 'building-up': return this.enterWalkin(t.buildingId ?? -1);
      case 'building-down': return this.leaveWalkin();
      case 'elevator-up':
      case 'elevator-down':
        // the guest phone owns its own floor list; never open the host's
        return prompt ? this.openElevator() : false;
      default: return false;
    }
  }

  /** The walk-up zone under a live player, if E does something there. */
  private useZone(p: PlayerState): WorldTrigger | null {
    if (!p.alive) return null;
    const t = this.triggerAt(p);
    if (!t) return null;
    return t.kind === 'enter-hospital' || t.kind === 'exit-hospital' ||
      t.kind === 'building-up' || t.kind === 'building-down' ||
      t.kind === 'elevator-up' || t.kind === 'elevator-down' ? t : null;
  }

  private checkStairs(p: PlayerState): boolean {
    const h = this.hospital;
    if (!h || !p.alive) return false;
    const t = this.triggerAt(p);
    if (!t) return false;
    if (t.kind === 'stairs-up' && p.vy < -14) {
      if (h.floor >= FLOORS.length - 1) return false;
      return this.goFloor(h.floor + 1, STAIRS_ARRIVAL);
    }
    if (t.kind === 'stairs-down' && p.vy > 14) {
      if (h.floor <= 0) return false;
      return this.goFloor(h.floor - 1, STAIRS_ARRIVAL);
    }
    return false;
  }

  /** Both phones spawn side by side, never inside each other. */
  private partySpawns(at: { x: number; y: number }, n: number): { x: number; y: number }[] {
    const out: { x: number; y: number }[] = [];
    for (let i = 0; i < Math.max(1, n); i++) out.push({ x: at.x + i * 46, y: at.y + (i % 2) * 8 });
    return out;
  }

  private enterHospital(): boolean {
    if (this.hospital) return false;
    this.audio.endScene();
    const street = this.state;
    const base = this.seed;
    const st = createHospitalState(base, 1, street.players, this.partySpawns(LOBBY_SPAWN, street.players.length));
    this.hospital = {
      base, floor: 1, street, streetWorld: this.world,
      floors: new Map([[1, st]])
    };
    this.state = st;
    this.world = getWorld(st.seed);
    this.populateHospital(st, 1);
    carryFollowers(street, st, this.world);
    this.renderer.hud.announce('MERCY GENERAL', '1F · EMERGENCY');
    this.ui.toast('The lights are mostly dead');
    return true;
  }

  /** Walk-through building stairs: the ground floor freezes under the upper one. */
  private enterWalkin(buildingId: number): boolean {
    if (this.walkin || this.hospital || buildingId < 0) return false;
    this.audio.endScene();
    const houses = this.world.rects.filter((r) => r.interior);
    const b = houses[buildingId];
    if (!b || b.floors !== 2 || !b.stair) return false;
    const base = this.seed;
    const seed = walkinSeed(base, buildingId, 1);
    const upperWorld = genWalkinFloor(base, buildingId, 1, b);
    registerWorld(seed, upperWorld);
    const info = upperWorld.walkin;
    if (!info) return false;
    const st = this.state;
    const upper = createWalkinState(seed, st.players, walkinStairSpawns(info.stair, st.players.length));
    this.walkin = {
      base, buildingId, name: b.use ? b.use.toUpperCase() : 'BUILDING',
      street: st, streetWorld: this.world, upperWorld, groundStair: b.stair,
      returnTo: st.players.map((p) => ({ x: p.x, y: p.y }))
    };
    this.state = upper;
    this.world = upperWorld;
    this.populateWalkin(upper);
    carryFollowers(st, upper, upperWorld);
    this.renderer.hud.announce('UPSTAIRS', info.name);
    this.ui.toast('The stairs end on a second floor');
    return true;
  }

  private leaveWalkin(): boolean {
    const w = this.walkin;
    if (!w) return false;
    this.audio.endScene();
    const street = w.street;
    for (let i = 0; i < street.players.length && i < this.state.players.length; i++) {
      const src = this.state.players[i];
      const dst = street.players[i];
      copyRunStats(src, dst);
      const back = w.returnTo[i] ?? {
        x: w.groundStair.x + w.groundStair.w / 2,
        y: w.groundStair.y + w.groundStair.h - 26
      };
      dst.x = back.x;
      dst.y = back.y;
      dst.vx = 0;
      dst.vy = 0;
    }
    street.hudPlace = '';
    street.hudPrompt = '';
    carryFollowers(this.state, street, w.streetWorld);
    this.state = street;
    this.world = w.streetWorld;
    this.walkin = null;
    this.seed = w.base;
    this.renderer.hud.announce('BACK DOWNSTAIRS', '');
    return true;
  }

  /** Each upper floor is hand-populated from its rooms, with no sky wave. */
  private populateWalkin(st: SimState): void {
    const info = this.world.walkin;
    if (!info) return;
    for (const room of info.rooms) {
      const count = 1 + Math.floor(rngNext(st) * 2);
      for (let i = 0; i < count; i++) {
        const spot = hospitalRoomSpot(this.world, st, room, 34, HOSPITAL_ARRIVAL_CLEARANCE);
        if (!spot) continue;
        const e = spawnEnemy(st, rngNext(st) < 0.34 ? 'runner' : 'shambler', spot.x, spot.y);
        e.aware = 0.12;
      }
      if ((room.kind === 'stock' || room.kind === 'office' || room.kind === 'bedroom') && rngNext(st) < 0.55) {
        const spot = hospitalRoomSpot(this.world, st, room, 28);
        if (spot) {
          const roll = rngNext(st);
          st.crates.push({
            x: spot.x, y: spot.y,
            kind: roll < 0.45 ? 'ammo' : roll < 0.8 ? 'medkit' : 'flare',
            taken: false, bob: rngNext(st) * TAU
          });
        }
      }
    }
  }

  private leaveHospital(): boolean {
    const h = this.hospital;
    if (!h) return false;
    this.audio.endScene();
    const street = h.street;
    for (let i = 0; i < street.players.length && i < this.state.players.length; i++) {
      const src = this.state.players[i];
      const dst = street.players[i];
      copyRunStats(src, dst);
      dst.x = STREET_DOOR.x + i * 46;
      dst.y = STREET_DOOR.y;
      dst.vx = 0;
      dst.vy = 0;
    }
    street.hudPlace = '';
    street.hudPrompt = '';
    carryFollowers(this.state, street, h.streetWorld);
    this.state = street;
    this.world = h.streetWorld;
    this.hospital = null;
    this.renderer.hud.announce('MERCY GENERAL', 'BACK ON THE STREET');
    return true;
  }

  private walkinFloorAt(p: PlayerState): number {
    const t = this.triggerAt(p);
    if (!t) return 0;
    if (t.kind === 'building-up') return 1;
    if (t.kind === 'building-down') return 2;
    return 0;
  }

  /** Every lift button opens the same floor list; one press reaches any floor. */
  private openElevator(): boolean {
    const h = this.hospital;
    if (!h || this.mode !== 'playing') return false;
    this.pause();
    this.ui.showElevator(FLOORS, h.floor, (floor) => this.pickFloor(floor), () => this.cancelElevator());
    return true;
  }

  private pickFloor(floor: number): void {
    const h = this.hospital;
    if (!Number.isInteger(floor) || floor < 0 || floor >= FLOORS.length) {
      this.cancelElevator();
      return;
    }
    if (h && floor !== h.floor) {
      this.goFloor(floor, ELEVATOR_ARRIVAL);
      // the lift answers only a lift call; the stairs use goFloor directly
      this.audio.playDirect('elevator');
      // the list is not a use action, so send the new floor and camera now
      this.afterWorldChange();
    }
    this.cancelElevator();
  }

  private cancelElevator(): void {
    this.ui.hideAll();
    if (this.mode === 'paused') this.resume();
  }

  /** The guest pressed E at the lift; the host pauses while it picks. */
  private guestElevator(): void {
    if (this.mode !== 'playing') return;
    this.ui.toast('Partner is choosing a floor');
    this.pause();
  }

  /** The guest's pick arrives with the host paused; one direct ride. */
  private guestFloor(floor: number): void {
    if (!this.hospital || this.mode !== 'paused') return;
    this.pickFloor(floor);
  }

  private goFloor(target: number, spawn: { x: number; y: number }): boolean {
    const h = this.hospital;
    if (!h) return false;
    this.audio.endScene();
    const prevFloor = this.state;
    const from = this.state.players;
    const spawns = this.partySpawns(spawn, from.length);
    const cached = h.floors.get(target);
    let st: SimState;
    if (cached) {
      // a floor you already cleared stays cleared: same dead, same open crates
      for (let i = 0; i < cached.players.length && i < from.length; i++) {
        copyRunStats(from[i], cached.players[i]);
        cached.players[i].x = spawns[i % spawns.length].x;
        cached.players[i].y = spawns[i % spawns.length].y;
        cached.players[i].vx = 0;
        cached.players[i].vy = 0;
      }
      cached.hudPlace = `${FLOORS[target].short} · ${FLOORS[target].name}`;
      st = cached;
    } else {
      st = createHospitalState(h.base, target, from, spawns);
      this.state = st;
      this.world = getWorld(st.seed);
      this.populateHospital(st, target);
      h.floors.set(target, st);
    }
    h.floor = target;
    this.state = st;
    this.world = getWorld(st.seed);
    if (prevFloor !== st) carryFollowers(prevFloor, st, this.world);
    this.renderer.hud.announce(FLOORS[target].short + ' · ' + FLOORS[target].name, '');
    return true;
  }

  /** Each floor is hand-seeded: staff turned, and the babies own 3F. */
  private populateHospital(st: SimState, floor: number): void {
    const info = this.world.hospital;
    if (!info) return;
    for (const room of info.rooms) {
      if (room.kind === 'parking') {
        for (let i = 0; i < 4; i++) {
          const spot = hospitalRoomSpot(this.world, st, room, 40, HOSPITAL_ARRIVAL_CLEARANCE);
          if (spot) spawnEnemy(st, 'shambler', spot.x, spot.y).aware = 0.15;
        }
        continue;
      }
      const brood = floor === 3 &&
        (room.kind === 'birthing' || room.kind === 'nursery' || room.kind === 'nicu');
      const count = brood ? 3 : 1 + Math.floor(rngNext(st) * 2);
      for (let i = 0; i < count; i++) {
        const spot = hospitalRoomSpot(this.world, st, room, 34, HOSPITAL_ARRIVAL_CLEARANCE);
        if (!spot) continue;
        const kind: EnemyKind = brood ? 'baby' : rngNext(st) < 0.32 ? 'runner' : 'shambler';
        const e = spawnEnemy(st, kind, spot.x, spot.y);
        e.aware = brood ? 0.35 : 0.12;
      }
      if (room.kind === 'supply' || room.kind === 'pharmacy' || room.kind === 'security') {
        const spot = hospitalRoomSpot(this.world, st, room, 28);
        if (spot) {
          const roll = rngNext(st);
          st.crates.push({
            x: spot.x, y: spot.y,
            kind: roll < 0.45 ? 'ammo' : roll < 0.78 ? 'medkit' : 'flare',
            taken: false, bob: rngNext(st) * TAU
          });
        }
      }
    }
  }

  private afterWorldChange(): void {
    const st = this.state;
    const p = st.players[0];
    this.renderer.fx.reset();
    this.renderer.camX = p.x;
    this.renderer.camY = p.y;
    this.syncSpawnRadius();
    this.renderer.render(st, this.world, p, this.settings, 1 / 60, 1 / 60, undefined,
      p.alive ? p : undefined);
    this.acc = 0;
    // a door or floor change is not a step: drop a stale guest use and show
    // the guest the new floor at once, so its camera follows without a wait
    this.remote2 = { ...this.remote2, presses: this.remote2.presses & ~PRESS.medkit };
    this.netT = 0;
    this.netEvents = [];
    this.netHost?.sendState(st, []);
  }

  private registerServiceWorker(): void {
    // only the built single file: in dev the worker's cache-first fetches pin
    // the raw modules and serve yesterday's code
    if (import.meta.env.PROD && 'serviceWorker' in navigator && location.protocol.startsWith('http')) {
      window.setTimeout(() => {
        navigator.serviceWorker.register('./sw.js').catch(() => {
          /* offline support is optional */
        });
      }, 1200);
    }
  }

  debugInfo(): Record<string, unknown> {
    const st = this.state;
    const p = st.players[this.local] ?? st.players[0];
    return {
      mode: this.mode,
      online: this.online,
      local: this.local,
      x: Math.round(p.x),
      y: Math.round(p.y),
      wave: st.wave,
      kills: st.kills,
      enemies: st.enemies.length,
      hp: Math.round(p.hp),
      cash: p.cash,
      weaponWalls: st.weaponWalls.length,
      weaponWallsSold: st.weaponWalls.filter((w) => w.sold).length,
      level: p.level,
      perks: p.perks,
      time: Math.round(st.time),
      night: Math.round(st.darkness * 100) / 100,
      quality: this.renderer.quality,
      fallbackStage: this.renderer.qualityFallback.stage,
      frameMs: Math.round(this.renderer.qualityFallback.avgMs * 10) / 10,
      players: st.players.length,
      projectiles: st.projectiles.length,
      decals: st.decals.length,
      weapon: p.arsenal[p.cur]?.id,
      hospital: this.hospital ? FLOORS[this.hospital.floor].short : null,
      walkin: this.walkin ? this.walkinFloorAt(p) : 0
    };
  }
}

function boot(): void {
  try {
    const g = new Game();
    (window as unknown as { __game?: Game }).__game = g;
  } catch (err) {
    const line = document.getElementById('errLine');
    if (line) {
      line.style.display = 'block';
      line.textContent = 'Failed to start: ' + (err instanceof Error ? err.message : String(err));
    }
    console.error(err);
  }
}

const headless = (globalThis as { __ROT_HEADLESS?: boolean }).__ROT_HEADLESS === true;
if (!headless) {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
}
