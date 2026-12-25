import { fmtTime, type Meta, type Settings } from './core';
import { PERKS_BY_ID } from './sim/config';
import { MATS, MAT_NAMES, RECIPES, canCraft } from './sim/craft';
import type { PlayerState } from './sim/types';
import type { SimState } from './sim/types';

/* ============================================================
   ui — the DOM shell. Screens are plain markup; this wires them
   and builds the level-up cards on the fly.
   ============================================================ */

export type Screen = 'title' | 'pause' | 'dead' | 'levelup' | 'elevator' | 'howto' | 'settings' | 'coop' | 'confirm' | null;

export interface Handlers {
  play: (players: number) => void;
  continueRun: () => void;
  resume: () => void;
  abandon: () => void;
  retry: () => void;
  title: () => void;
  perk: (id: string) => void;
  settingsChanged: (s: Settings) => void;
  wipe: () => void;
  modal: (on: boolean) => void;
  onlineHost: () => void;
  onlineJoin: (code: string) => void;
  onlineStart: () => void;
  onlineLeave: () => void;
  ui: () => void;
}

interface ConfirmSpec {
  title: string;
  body: string;
  yes: string;
  no: string;
}

const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => document.querySelector(sel) as T;

export class UI {
  private screens: Record<string, HTMLElement>;
  private cards = $('#luCards');
  private toastBox = $('#toasts');
  private settingsBuffered: Settings;
  private perkHandler: ((id: string) => void) | null = null;
  private levelupKeys: string[] = [];
  private confirmBack: Screen = 'title';
  private confirmAction: (() => void) | null = null;
  private confirmTrigger: HTMLElement | null = null;
  private floorPick: ((floor: number) => void) | null = null;
  private floorCancel: (() => void) | null = null;

  constructor(private handlers: Handlers, settings: Settings) {
    this.settingsBuffered = { ...settings };
    this.screens = {
      title: $('#title'),
      pause: $('#pause'),
      dead: $('#dead'),
      levelup: $('#levelup'),
      elevator: $('#elevator'),
      howto: $('#howto'),
      settings: $('#settings'),
      coop: $('#coop'),
      confirm: $('#confirm')
    };

    // a touch phone gets its own manual, options and co-op screen
    document.body.classList.toggle('touch', window.matchMedia('(pointer: coarse)').matches);

    document.addEventListener('click', (e) => {
      const el = (e.target as HTMLElement).closest('[data-act]') as HTMLElement | null;
      if (!el) return;
      this.handlers.ui();
      const act = el.dataset.act || '';
      this.handle(act);
    });

    // settings segments
    for (const seg of document.querySelectorAll<HTMLElement>('.seg[data-set]')) {
      seg.addEventListener('click', (e) => {
        const btn = (e.target as HTMLElement).closest('button') as HTMLButtonElement | null;
        if (!btn) return;
        const key = seg.dataset.set as keyof Settings;
        const v = btn.dataset.v || '';
        if (key === 'quality') this.settingsBuffered.quality = v as Settings['quality'];
        else if (key === 'sound') this.settingsBuffered.sound = v === 'on';
        else if (key === 'music') this.settingsBuffered.music = v === 'on';
        else if (key === 'shake') this.settingsBuffered.shake = v === 'on';
        else if (key === 'numbers') this.settingsBuffered.numbers = v === 'on';
        else if (key === 'minimap') this.settingsBuffered.minimap = v === 'on';
        else if (key === 'autoFire') this.settingsBuffered.autoFire = v === 'on';
        else if (key === 'fps') this.settingsBuffered.fps = v === 'on';
        else if (key === 'haptics') this.settingsBuffered.haptics = v === 'on';
        else if (key === 'fullscreen') this.settingsBuffered.fullscreen = v === 'on';
        this.handlers.ui();
        this.syncSettings(this.settingsBuffered);
        this.handlers.settingsChanged(this.settingsBuffered);
      });
    }
    const vol = $('#volRange') as HTMLInputElement;
    vol.addEventListener('input', () => {
      this.settingsBuffered.volume = Number(vol.value) / 100;
      this.handlers.settingsChanged(this.settingsBuffered);
    });

    const codeInput = $('#onlineCodeInput') as HTMLInputElement | null;
    if (codeInput) {
      codeInput.addEventListener('input', () => {
        codeInput.value = codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
      });
      codeInput.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        this.handlers.onlineJoin(codeInput.value);
      });
    }

    window.addEventListener('keydown', (e) => {
      if (this.isConfirming()) {
        if (e.key === 'Escape') {
          e.preventDefault();
          this.cancelConfirm();
        }
        return;
      }
      if (!this.screens.elevator.classList.contains('hidden')) {
        if (e.key === 'Escape') {
          e.preventDefault();
          this.cancelFloor();
        }
        return;
      }
      if (this.screens.levelup.classList.contains('hidden')) return;
      const n = parseInt(e.key, 10);
      if (n >= 1 && n <= 3) {
        const id = this.levelupKeys[n - 1];
        if (id) this.pickPerk(id);
      }
    });

    this.syncSettings(settings);
  }

  private handle(act: string): void {
    switch (act) {
      case 'play': this.handlers.play(1); break;
      case 'coop-start': this.handlers.play(2); break;
      case 'continue': this.handlers.continueRun(); break;
      case 'resume': this.handlers.resume(); break;
      case 'abandon':
        this.askConfirm({
          title: 'Abandon this run?',
          body: 'The saved run will be deleted. This cannot be undone.',
          yes: 'Abandon run',
          no: 'Keep playing'
        }, () => this.handlers.abandon());
        break;
      case 'retry': this.handlers.retry(); break;
      case 'title': this.handlers.title(); break;
      case 'howto': this.previous = this.current(); this.show('howto'); break;
      case 'settings': this.previous = this.current(); this.show('settings'); break;
      case 'coop': this.resetOnline(); this.previous = this.current(); this.show('coop'); break;
      case 'online-host': this.handlers.onlineHost(); break;
      case 'online-join': {
        const input = $('#onlineCodeInput') as HTMLInputElement | null;
        this.handlers.onlineJoin(input?.value ?? '');
        break;
      }
      case 'online-start': this.handlers.onlineStart(); break;
      case 'online-leave': this.handlers.onlineLeave(); break;
      case 'elevator-cancel': this.cancelFloor(); break;
      case 'back':
        if (this.current() === 'coop') this.handlers.onlineLeave();
        this.show(this.previous);
        break;
      case 'wipe':
        this.askConfirm({
          title: 'Erase all progress?',
          body: 'The saved run and every best-run record will be deleted. This cannot be undone.',
          yes: 'Erase progress',
          no: 'Keep records'
        }, () => {
          this.handlers.wipe();
          this.toast('Progress erased');
        });
        break;
      case 'confirm-yes': this.confirmYes(); break;
      case 'confirm-no': this.confirmNo(); break;
      default: break;
    }
  }

  /* ---------------- online lobby ---------------- */

  resetOnline(): void {
    $('#onlineHostPanel').classList.add('hidden');
    $('#onlineHostBtn').classList.remove('hidden');
    const start = $('#onlineStart') as HTMLButtonElement | null;
    if (start) start.disabled = true;
    const code = $('#onlineCode');
    if (code) code.textContent = '-----';
    const input = $('#onlineCodeInput') as HTMLInputElement | null;
    if (input) input.value = '';
    this.setOnlineStatus('Waiting for the other phone…');
    this.setOnlineJoinStatus('Enter the host’s 5-character code.');
  }

  setOnlineHost(code: string): void {
    $('#onlineHostPanel').classList.remove('hidden');
    $('#onlineHostBtn').classList.add('hidden');
    const label = $('#onlineCode');
    if (label) label.textContent = code;
    this.setOnlineReady(false);
  }

  setOnlineReady(ready: boolean): void {
    const start = $('#onlineStart') as HTMLButtonElement | null;
    if (start) start.disabled = !ready;
    this.setOnlineStatus(ready ? 'Other phone connected. Start when ready.' : 'Waiting for the other phone…');
  }

  /* The link retries and reports the same line more than once: writing an
     unchanged string still costs a style and layout pass on the overlay. */
  setOnlineStatus(text: string): void {
    const el = $('#onlineStatus');
    if (el && el.textContent !== text) el.textContent = text;
  }

  setOnlineJoinStatus(text: string): void {
    const el = $('#onlineJoinStatus');
    if (el && el.textContent !== text) el.textContent = text;
  }

  private askConfirm(spec: ConfirmSpec, action: () => void): void {
    this.confirmBack = this.current();
    this.confirmAction = action;
    this.confirmTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const set = (key: string, text: string): void => {
      const el = this.screens.confirm.querySelector(`[data-confirm="${key}"]`) as HTMLElement | null;
      if (el) el.textContent = text;
    };
    set('title', spec.title);
    set('body', spec.body);
    set('yes', spec.yes);
    set('no', spec.no);
    this.show('confirm');
    this.handlers.modal(true);
    const no = this.screens.confirm.querySelector('[data-act="confirm-no"]') as HTMLButtonElement | null;
    no?.focus();
  }

  private confirmYes(): void {
    const action = this.confirmAction;
    this.confirmAction = null;
    this.handlers.modal(false);
    this.show(this.confirmBack);
    this.confirmTrigger?.focus();
    this.confirmTrigger = null;
    action?.();
  }

  private confirmNo(): void {
    this.confirmAction = null;
    this.handlers.modal(false);
    this.show(this.confirmBack);
    this.confirmTrigger?.focus();
    this.confirmTrigger = null;
  }

  /** Close the confirmation, if it is open. Returns true when it was open. */
  cancelConfirm(): boolean {
    if (!this.isConfirming()) return false;
    this.confirmNo();
    return true;
  }

  isConfirming(): boolean {
    return !this.screens.confirm.classList.contains('hidden');
  }

  private previous: Screen = 'title';

  private current(): Screen {
    for (const [name, el] of Object.entries(this.screens)) {
      if (!el.classList.contains('hidden')) return name as Screen;
    }
    return 'title';
  }

  show(screen: Screen): void {
    for (const [name, el] of Object.entries(this.screens)) {
      if (name === screen) el.classList.remove('hidden');
      else el.classList.add('hidden');
    }
  }

  hideAll(): void {
    for (const el of Object.values(this.screens)) el.classList.add('hidden');
    this.floorPick = null;
    this.floorCancel = null;
    this.handlers.modal(false);
  }

  syncSettings(s: Settings): void {
    this.settingsBuffered = { ...s };
    for (const seg of document.querySelectorAll<HTMLElement>('.seg[data-set]')) {
      const key = seg.dataset.set as keyof Settings;
      const val = s[key];
      for (const btn of seg.querySelectorAll('button')) {
        const on = key === 'quality' ? btn.dataset.v === val : btn.dataset.v === (val ? 'on' : 'off');
        btn.classList.toggle('on', on);
      }
    }
    const vol = $('#volRange') as HTMLInputElement | null;
    if (vol) vol.value = String(Math.round(s.volume * 100));
  }

  setMeta(m: Meta, hasSave: boolean): void {
    const line = $('#metaLine');
    if (m.runs === 0) {
      line.textContent = 'No record yet. The street forgets nothing.';
    } else {
      line.textContent = `Best: wave ${m.bestWave} · ${m.bestKills} kills · ${fmtTime(m.bestTime)} survived · ${m.runs} runs`;
    }
    const cont = document.querySelector('[data-act="continue"]') as HTMLElement | null;
    if (cont) cont.classList.toggle('hidden', !hasSave);
    const saveLabel = document.querySelector('[data-save-label]') as HTMLElement | null;
    if (saveLabel && hasSave) saveLabel.textContent = 'Resume the last run';
  }

  setDeath(stats: { wave: number; kills: number; time: number; accuracy: number; level: number }): void {
    const q = (sel: string): HTMLElement => this.screens.dead.querySelector(sel) as HTMLElement;
    q('[data-d="wave"]').textContent = String(stats.wave);
    q('[data-d="kills"]').textContent = String(stats.kills);
    q('[data-d="time"]').textContent = fmtTime(stats.time);
    const verdicts = [
      'The street keeps its count.',
      'You lasted longer than most.',
      'Something out there learned your name.',
      'Not bad for a night shift.',
      'The horde remembers the ones who run.'
    ];
    q('[data-d="verdict"]').textContent =
      `${verdicts[Math.min(verdicts.length - 1, Math.floor(stats.wave / 4))]} · ${stats.accuracy}% accuracy · level ${stats.level}`;
    this.show('dead');
  }

  setPauseStats(st: SimState): void {
    const q = (sel: string): HTMLElement => this.screens.pause.querySelector(sel) as HTMLElement;
    q('[data-p="wave"]').textContent = String(st.wave);
    q('[data-p="kills"]').textContent = String(st.kills);
    q('[data-p="time"]').textContent = fmtTime(st.time);
  }

  /** Build the lift floor list. The current floor is shown but not pressable. */
  showElevator(floors: { short: string; name: string }[], current: number,
    pick: (floor: number) => void, cancel: () => void): void {
    const list = $('#elevatorFloors');
    list.innerHTML = '';
    this.floorPick = pick;
    this.floorCancel = cancel;
    floors.forEach((f, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'floor-btn' + (i === current ? ' current' : '');
      b.dataset.floor = String(i);
      b.disabled = i === current;
      b.innerHTML = `<b>${f.short}</b><small>${f.name}</small>` +
        (i === current ? '<span class="now">You are here</span>' : '');
      b.addEventListener('click', () => this.pickFloor(i));
      list.appendChild(b);
    });
    this.show('elevator');
    this.handlers.modal(true);
  }

  private pickFloor(floor: number): void {
    const fn = this.floorPick;
    if (!fn) return;
    this.floorPick = null;
    this.floorCancel = null;
    this.handlers.ui();
    this.hideAll();
    fn(floor);
  }

  private cancelFloor(): void {
    const fn = this.floorCancel;
    if (!fn) return;
    this.floorPick = null;
    this.floorCancel = null;
    this.handlers.ui();
    this.hideAll();
    fn();
  }

  showLevelUp(ids: string[], level: number, pick: (id: string) => void): void {
    this.cards.innerHTML = '';
    this.perkHandler = pick;
    this.levelupKeys = [];
    const title = this.screens.levelup.querySelector('[data-lu="level"]');
    if (title) title.textContent = String(level);
    for (const id of ids) {
      const opt = PERKS_BY_ID[id];
      if (!opt) continue;
      const card = document.createElement('button');
      card.className = 'card';
      card.innerHTML = `<span class="ic">${opt.icon}</span><b>${opt.name}</b><small>${opt.desc}</small>`;
      card.addEventListener('click', () => this.pickPerk(opt.id));
      this.cards.appendChild(card);
      this.levelupKeys.push(opt.id);
    }
    this.show('levelup');
  }

  private pickPerk(id: string): void {
    const fn = this.perkHandler;
    this.perkHandler = null;
    this.handlers.ui();
    this.hideAll();
    fn?.(id);
  }

  /* ---------------- craft bench ---------------- */

  private craftBox = $('#craft');
  private craftPick: ((id: string) => void) | null = null;
  private craftKey = '';

  craftOpen(): boolean {
    return !!this.craftBox && !this.craftBox.classList.contains('hidden');
  }

  /** Open the bench over the play. The game keeps running underneath. */
  showCraft(p: PlayerState, pick: (id: string) => void, close: () => void): void {
    if (!this.craftBox) return;
    this.craftPick = pick;
    this.craftKey = '';
    this.craftBox.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'chead';
    const title = document.createElement('div');
    title.className = 'ctitle';
    title.textContent = 'MAKE SOMETHING';
    const x = document.createElement('button');
    x.className = 'cclose';
    x.textContent = 'CLOSE';
    x.addEventListener('click', () => close());
    head.append(title, x);
    const mats = document.createElement('div');
    mats.className = 'cmats';
    mats.dataset.role = 'mats';
    const grid = document.createElement('div');
    grid.className = 'cgrid';
    for (const r of RECIPES) {
      const b = document.createElement('button');
      b.className = 'crec';
      b.dataset.recipe = r.id;
      const cost = (Object.keys(r.cost) as (keyof typeof MAT_NAMES)[])
        .map((k) => `${r.cost[k]} ${MAT_NAMES[k]}`).join(' · ');
      b.innerHTML = `${r.name}<small>${r.desc}</small><span class="cost">${cost}</span>`;
      b.addEventListener('click', () => this.craftPick?.(r.id));
      grid.appendChild(b);
    }
    const hint = document.createElement('div');
    hint.className = 'chint';
    hint.textContent = 'Stand still beside a shelf, cabinet, desk, wardrobe or fridge to search it. Shops and warehouses hold the most.';
    this.craftBox.append(head, mats, grid, hint);
    this.craftBox.classList.remove('hidden');
    this.refreshCraft(p);
  }

  /** Keep the counts and buttons true while the bench is open. */
  refreshCraft(p: PlayerState): void {
    if (!this.craftOpen()) return;
    const key = MATS.map((k) => p.mats?.[k] ?? 0).join(',') + (p.nailBat ? 'b' : '') +
      `|${p.lures ?? 0},${p.medkits},${p.flares}`;
    if (key === this.craftKey) return;
    this.craftKey = key;
    const mats = this.craftBox.querySelector('[data-role="mats"]');
    if (mats) {
      mats.innerHTML = MATS.map((k) => `<span>${MAT_NAMES[k]} <b>${p.mats?.[k] ?? 0}</b></span>`).join('');
    }
    for (const r of RECIPES) {
      const b = this.craftBox.querySelector<HTMLButtonElement>(`[data-recipe="${r.id}"]`);
      if (b) b.disabled = !canCraft(p, r);
    }
  }

  hideCraft(): void {
    this.craftBox?.classList.add('hidden');
    this.craftPick = null;
  }

  toast(text: string): void {
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = text;
    this.toastBox.appendChild(el);
    window.setTimeout(() => el.remove(), 2800);
  }
}
