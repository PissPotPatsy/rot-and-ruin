import { TAU, clamp, hash2 } from '../core';
import { ENEMIES, WEAPONS } from '../sim/config';
import type { EnemyKind, SimEvent, SimState } from '../sim/types';
import type { Atlas } from './atlas';

/* ============================================================
   fx — the presentation layer's own particles. The simulation
   emits events; this turns them into noise the eye can follow.
   ============================================================ */

type PKind = 'blood' | 'spark' | 'smoke' | 'dust' | 'shell' | 'gore' | 'chip' | 'ember';

interface Particle {
  kind: PKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  size: number;
  color: string;
  drag: number;
  spin: number;
  rot: number;
  grav: number;
}

interface Ring {
  x: number;
  y: number;
  r: number;
  to: number;
  life: number;
  max: number;
  color: string;
  width: number;
}

interface Num {
  x: number;
  y: number;
  vy: number;
  life: number;
  max: number;
  text: string;
  color: string;
  size: number;
  kind: 'damage' | 'cash';
}

const MAX_PARTICLES = 760;
const MAX_NUMBERS = 90;
/** How fast each particle kind falls. The default is a light drop. */
const GRAVITY: Partial<Record<PKind, number>> = {
  blood: 120, gore: 120, smoke: -18, chip: 150
};

export class FX {
  private parts: Particle[] = [];
  private rings: Ring[] = [];
  private numbers: Num[] = [];
  private partAt = 0;
  private numAt = 0;
  showNumbers = true;

  constructor(private atlas: Atlas) {}

  reset(): void {
    this.parts.length = 0;
    this.rings.length = 0;
    this.numbers.length = 0;
    this.partAt = 0;
    this.numAt = 0;
  }

  /** At the cap the oldest slot is overwritten in place. shift() moved every
      element of a 760-particle list for each new particle of a gore burst. */
  private push(p: Particle): void {
    if (this.parts.length < MAX_PARTICLES) {
      this.parts.push(p);
    } else {
      this.parts[this.partAt] = p;
      this.partAt = (this.partAt + 1) % MAX_PARTICLES;
    }
  }

  private pushNum(n: Num): void {
    if (this.numbers.length < MAX_NUMBERS) {
      this.numbers.push(n);
    } else {
      this.numbers[this.numAt] = n;
      this.numAt = (this.numAt + 1) % MAX_NUMBERS;
    }
  }

  burst(
    x: number, y: number, kind: PKind, count: number,
    speed: number, life: number, size: number, color: string, spread = TAU, dir = 0
  ): void {
    for (let i = 0; i < count; i++) {
      const a = dir + (hash2(i, Math.floor(x), Math.floor(y)) - 0.5) * spread;
      const s = speed * (0.35 + hash2(i, Math.floor(y), Math.floor(x)) * 0.9);
      this.push({
        kind, x, y,
        vx: Math.cos(a) * s,
        vy: Math.sin(a) * s,
        life: life * (0.6 + hash2(i, 3, 9) * 0.7),
        max: life,
        size: size * (0.6 + hash2(i, 5, 1) * 0.8),
        color,
        drag: kind === 'smoke' ? 0.12 : 0.03,
        spin: (hash2(i, 7, 2) - 0.5) * 14,
        rot: hash2(i, 9, 3) * TAU,
        grav: GRAVITY[kind] ?? 60
      });
    }
  }

  ring(x: number, y: number, from: number, to: number, life: number, color: string, width = 3): void {
    this.rings.push({ x, y, r: from, to, life, max: life, color, width });
  }

  number(x: number, y: number, text: string, color: string, size = 13): void {
    if (!this.showNumbers) return;
    this.pushNum({ x, y, vy: -42, life: 0.85, max: 0.85, text, color, size, kind: 'damage' });
  }

  /** A spent case kicked out of the ejection port, to the shooter's right. */
  private casing(x: number, y: number, a: number): void {
    const seed = Math.floor(x * 0.7 + y * 1.3);
    const side = a + Math.PI * 0.5 + (hash2(seed, 5, 7) - 0.5) * 0.5;
    const sp = 48 + hash2(seed, 6, 2) * 52;
    this.push({
      kind: 'shell',
      x: x + Math.cos(side) * 5,
      y: y + Math.sin(side) * 5,
      vx: Math.cos(side) * sp,
      vy: Math.sin(side) * sp,
      life: 0.5, max: 0.5, size: 1.7, color: '#c9a659',
      drag: 0.015, spin: (hash2(seed, 8, 4) - 0.5) * 26,
      rot: hash2(seed, 9, 1) * TAU, grav: 30
    });
  }

  /** Cash is economy feedback, so it stays visible even with damage numbers off. */
  cash(x: number, y: number, amount: number): void {
    this.pushNum({
      x, y, vy: -54, life: 1.2, max: 1.2,
      text: '+$' + amount, color: '#f2d49a', size: 13, kind: 'cash'
    });
  }

  private drawNum(ctx: CanvasRenderingContext2D, n: Num): void {
    const t = clamp(n.life / n.max, 0, 1);
    ctx.globalAlpha = t;
    ctx.font = `700 ${n.size}px ui-monospace, Menlo, monospace`;
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillText(n.text, n.x + 1, n.y + 1);
    ctx.fillStyle = n.color;
    ctx.fillText(n.text, n.x, n.y);
  }

  fromEvents(events: SimEvent[], st: SimState): void {
    for (const e of events) {
      switch (e.t) {
        case 'shot': {
          if (e.weapon === 'frag' || e.weapon === 'smoke' || e.weapon === 'molotov') {
            this.burst(e.x + Math.cos(e.a) * 18, e.y + Math.sin(e.a) * 18, 'smoke', 4, 40, 0.4, 3, 'rgba(190,196,182,0.4)', 1.2, e.a);
            break;
          }
          const muzzleX = e.x + Math.cos(e.a) * 24;
          const muzzleY = e.y + Math.sin(e.a) * 24;
          this.burst(muzzleX, muzzleY, 'spark', 5, 190, 0.16, 1.7, 'rgba(255,214,140,0.9)', 0.7, e.a);
          this.burst(muzzleX, muzzleY, 'smoke', 3, 55, 0.5, 4, 'rgba(214,206,182,0.28)', 1.1, e.a);
          // a gun kicks its brass clear; a thrown charge or a knife does not
          if (!WEAPONS[e.weapon].thrown && !WEAPONS[e.weapon].melee) {
            this.casing(muzzleX, muzzleY, e.a);
          }
          break;
        }
        case 'hit': {
          /* The sound already tells flesh from wood, metal and glass. The
             paint must agree: blood only on flesh, splinters on wood, sparks
             on metal and pale shards on glass. A surface hit carries dmg 0,
             so it must not print a damage number or light the hit marker. */
          const mat = e.target ?? 'flesh';
          if (mat === 'flesh') {
            this.burst(e.x, e.y, 'blood', e.crit ? 9 : 5, 150, 0.45, 2.4, 'rgba(120,20,16,0.85)');
            if (e.dmg > 0) {
              if (e.crit) this.number(e.x, e.y - 14, String(e.dmg), '#ffd27a', 16);
              else this.number(e.x, e.y - 12, String(e.dmg), 'rgba(238,232,214,0.85)', 11);
            }
          } else if (mat === 'wood') {
            this.burst(e.x, e.y, 'chip', 7, 130, 0.55, 2.1, 'rgba(156,118,70,0.95)', 1.35);
            this.burst(e.x, e.y, 'chip', 4, 80, 0.4, 1.5, 'rgba(104,76,44,0.9)', 1.1);
            this.burst(e.x, e.y, 'dust', 3, 45, 0.35, 3.4, 'rgba(150,146,132,0.24)', 1);
          } else if (mat === 'metal') {
            this.burst(e.x, e.y, 'spark', 8, 180, 0.22, 1.6, 'rgba(255,236,170,0.95)', 1);
            this.burst(e.x, e.y, 'spark', 3, 90, 0.18, 1.1, 'rgba(255,160,80,0.9)', 0.8);
            this.burst(e.x, e.y, 'smoke', 2, 30, 0.4, 3, 'rgba(190,190,180,0.22)', 1);
            this.ring(e.x, e.y, 2, 12, 0.18, 'rgba(255,220,150,0.5)', 2);
          } else {
            this.burst(e.x, e.y, 'chip', 7, 150, 0.5, 1.5, 'rgba(196,236,242,0.95)', 1.4);
            this.burst(e.x, e.y, 'chip', 3, 85, 0.35, 1, 'rgba(126,186,200,0.9)', 1);
            this.burst(e.x, e.y, 'spark', 3, 120, 0.16, 1, 'rgba(232,250,255,0.9)', 0.9);
          }
          break;
        }
        case 'kill': {
          const def = ENEMIES[e.kind as EnemyKind];
          this.burst(e.x, e.y, 'gore', e.boss ? 26 : 12, 200, 0.6, 3.2, 'rgba(110,18,14,0.9)');
          this.burst(e.x, e.y, 'blood', e.boss ? 24 : 10, 250, 0.8, 2.4, 'rgba(88,12,10,0.85)');
          this.burst(e.x, e.y, 'dust', 6, 90, 0.7, 5, 'rgba(90,94,84,0.25)');
          if (def.behavior === 'boom') {
            this.ring(e.x, e.y, 10, 150, 0.5, 'rgba(160,210,80,0.5)', 5);
          }
          break;
        }
        case 'gib': {
          this.ring(e.x, e.y, 8, e.r * 2.8, 0.55, 'rgba(170,30,24,0.55)', 7);
          this.ring(e.x, e.y, 6, e.r * 1.5, 0.3, 'rgba(255,150,90,0.55)', 3);
          this.burst(e.x, e.y, 'gore', 42, 280, 0.9, 4.2, 'rgba(115,14,12,0.95)');
          this.burst(e.x, e.y, 'blood', 34, 320, 1.1, 2.9, 'rgba(88,9,8,0.9)');
          this.burst(e.x, e.y, 'dust', 18, 160, 0.9, 8, 'rgba(96,88,76,0.3)');
          break;
        }
        case 'cash': {
          this.cash(e.x, e.y, e.amount);
          break;
        }
        case 'explode': {
          if (e.kind === 'molotov') {
            // glass flies, then the fuel goes up in a soft ball
            this.burst(e.x, e.y, 'spark', 14, 260, 0.3, 1.6, 'rgba(200,236,210,0.85)');
            this.ring(e.x, e.y, 8, e.r * 0.9, 0.35, 'rgba(255,150,60,0.5)', 5);
            this.burst(e.x, e.y, 'ember', 22, 200, 0.9, 3, 'rgba(255,168,70,0.95)');
            this.burst(e.x, e.y, 'smoke', 8, 70, 1.6, 14, 'rgba(40,34,30,0.45)');
          } else if (e.kind === 'smoke') {
            this.ring(e.x, e.y, 10, e.r, 0.4, 'rgba(210,216,206,0.35)', 4);
            this.burst(e.x, e.y, 'smoke', 20, 120, 1.3, 12, 'rgba(206,212,200,0.30)');
          } else {
            this.ring(e.x, e.y, 12, e.r * 1.15, 0.42, 'rgba(255,170,90,0.55)', 6);
            this.ring(e.x, e.y, 6, e.r * 0.7, 0.28, 'rgba(255,236,190,0.7)', 3);
            this.burst(e.x, e.y, 'ember', 26, 330, 0.5, 3, 'rgba(255,178,88,0.95)');
            this.burst(e.x, e.y, 'dust', 16, 180, 0.9, 8, 'rgba(110,110,96,0.30)');
            this.burst(e.x, e.y, 'smoke', 10, 90, 1.2, 14, 'rgba(60,56,50,0.4)');
          }
          break;
        }
        case 'slam': {
          this.ring(e.x, e.y, 14, e.r, 0.5, 'rgba(220,150,110,0.4)', 4);
          this.burst(e.x, e.y, 'dust', 18, 170, 0.8, 7, 'rgba(116,112,96,0.32)');
          break;
        }
        case 'scream': {
          this.ring(e.x, e.y, 16, 300, 0.7, 'rgba(228,166,216,0.45)', 4);
          this.ring(e.x, e.y, 10, 180, 0.5, 'rgba(228,166,216,0.3)', 2);
          break;
        }
        case 'summon': {
          this.ring(e.x, e.y, 20, 160, 0.8, 'rgba(255,120,80,0.4)', 4);
          break;
        }
        case 'spit': {
          this.burst(e.x, e.y, 'spark', 4, 90, 0.3, 2, 'rgba(180,224,90,0.7)', 0.8, e.a);
          break;
        }
        case 'feed': {
          // small wet bits and a breath of red: the horde is eating
          this.burst(e.x, e.y - 4, 'gore', 3, 55, 0.45, 2.2, 'rgba(104,16,12,0.75)');
          this.burst(e.x, e.y - 6, 'blood', 2, 35, 0.5, 1.6, 'rgba(88,12,10,0.6)');
          break;
        }
        case 'melee': {
          this.burst(e.x + Math.cos(e.a) * 30, e.y + Math.sin(e.a) * 30, 'spark', 6, 160, 0.22, 1.8, 'rgba(230,244,230,0.8)', 1.4, e.a);
          break;
        }
        case 'dodge': {
          this.burst(e.x, e.y, 'dust', 7, 70, 0.45, 4, 'rgba(120,124,112,0.25)', 1.6, e.a + Math.PI);
          break;
        }
        case 'hurt': {
          this.burst(e.x, e.y, 'blood', 7, 130, 0.4, 2.2, 'rgba(130,24,18,0.9)');
          this.ring(e.x, e.y, 8, 46, 0.3, 'rgba(200,60,40,0.45)', 2);
          break;
        }
        case 'revive':
        case 'heal': {
          this.burst(e.x, e.y, 'spark', 10, 70, 0.6, 2, 'rgba(150,224,120,0.85)', TAU);
          break;
        }
        case 'pickup': {
          this.burst(e.x, e.y, 'spark', 7, 90, 0.4, 2, 'rgba(232,200,120,0.85)', TAU);
          break;
        }
        case 'wave':
          break;
        case 'level': {
          const p = st.players[e.player];
          if (p) {
            this.ring(p.x, p.y, 10, 110, 0.7, 'rgba(232,196,120,0.5)', 3);
            this.burst(p.x, p.y, 'ember', 18, 120, 0.9, 2.6, 'rgba(240,206,130,0.9)');
          }
          break;
        }
        default:
          break;
      }
    }
  }

  update(dt: number): void {
    for (let i = this.parts.length - 1; i >= 0; i--) {
      const p = this.parts[i];
      p.life -= dt;
      if (p.life <= 0) {
        // swap with the tail: splice() shifted the rest of the list
        const last = this.parts.pop()!;
        if (i < this.parts.length) this.parts[i] = last;
        continue;
      }
      const drag = Math.pow(p.drag, dt);
      p.vx *= drag;
      p.vy *= drag;
      p.vy += p.grav * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.spin * dt;
    }
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      r.life -= dt;
      const t = 1 - r.life / r.max;
      r.r = r.r + (r.to - r.r) * Math.min(1, dt * 9);
      if (r.life <= 0 || t > 1.2) {
        const last = this.rings.pop()!;
        if (i < this.rings.length) this.rings[i] = last;
      }
    }
    for (let i = this.numbers.length - 1; i >= 0; i--) {
      const n = this.numbers[i];
      n.life -= dt;
      n.y += n.vy * dt;
      n.vy *= Math.pow(0.2, dt);
      if (n.life <= 0) {
        const last = this.numbers.pop()!;
        if (i < this.numbers.length) this.numbers[i] = last;
      }
    }
  }

  /** Particles behind actors (ground dust, blood pools in progress). */
  drawBack(ctx: CanvasRenderingContext2D): void {
    ctx.save();
    for (const p of this.parts) {
      const t = p.life / p.max;
      if (p.kind === 'smoke' || p.kind === 'dust') {
        const size = p.size * (2.6 - t * 1.4);
        ctx.globalAlpha = clamp(t * 0.7, 0, 0.5);
        ctx.drawImage(this.atlas.smoke, p.x - size, p.y - size, size * 2, size * 2);
      }
    }
    ctx.restore();
  }

  draw(ctx: CanvasRenderingContext2D): void {
    ctx.save();
    for (const r of this.rings) {
      const t = clamp(r.life / r.max, 0, 1);
      ctx.globalAlpha = t * 0.9;
      ctx.strokeStyle = r.color;
      ctx.lineWidth = r.width * t + 0.6;
      ctx.beginPath();
      ctx.arc(r.x, r.y, r.r, 0, TAU);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    for (const p of this.parts) {
      const t = clamp(p.life / p.max, 0, 1);
      if (p.kind === 'smoke' || p.kind === 'dust') continue;
      ctx.globalAlpha = t;
      if (p.kind === 'spark' || p.kind === 'ember') {
        ctx.strokeStyle = p.color;
        ctx.lineWidth = p.size * t;
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - p.vx * 0.022, p.y - p.vy * 0.022);
        ctx.stroke();
      } else if (p.kind === 'shell') {
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.size, -p.size * 0.53, p.size * 2, p.size * 1.06);
        ctx.restore();
      } else if (p.kind === 'chip') {
        // a splinter of wood or a shard of glass: a sliver, not a round drop
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.size * 0.9, -p.size * 0.4, p.size * 1.8, p.size * 0.8);
        ctx.restore();
      } else if (p.kind === 'gore') {
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.ellipse(p.x, p.y, p.size, p.size * 0.7, p.rot, 0, TAU);
        ctx.fill();
      } else {
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * (0.4 + t * 0.7), 0, TAU);
        ctx.fill();
      }
    }

    if (this.showNumbers) {
      ctx.globalAlpha = 1;
      ctx.textAlign = 'center';
      for (const n of this.numbers) {
        if (n.kind === 'damage') this.drawNum(ctx, n);
      }
    }
    ctx.restore();
  }

  /** Cash sits above smoke and lighting, so a night kill still reads. */
  drawCash(ctx: CanvasRenderingContext2D): void {
    if (!this.numbers.some((n) => n.kind === 'cash')) return;
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.textAlign = 'center';
    for (const n of this.numbers) {
      if (n.kind === 'cash') this.drawNum(ctx, n);
    }
    ctx.restore();
  }
}
