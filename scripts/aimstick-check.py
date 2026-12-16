"""Touch aim-stick check in Chrome. usage: python3 -I scripts/aimstick-check.py dist/index.html"""
import sys, json
from playwright.sync_api import sync_playwright
src = sys.argv[1]
JS = """
async () => {
  const g = window.__game; g.startRun(1);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const st = () => g.state; const p = () => st().players[0];
  const hold = () => { const q = p(); q.hp = q.maxHp = 1e9; q.xp = 0; st().pending.length = 0; st().paused = false; if (g.mode !== 'playing') g.mode = 'playing'; st().time = 10; };
  const keep = setInterval(hold, 20);
  const out = { bad: [] };
  const t = g.input.touch; t.enabled = true;
  const stick = (dx, dy) => { t.aim.active = dx !== 0 || dy !== 0; t.aim.dx = dx; t.aim.dy = dy; };
  const clear = () => { st().enemies.length = 0; st().spawnRadius = 1e5; st().spawnTimer = 999; };
  // 1. no zombie: hold the stick 2 s, no shot
  clear(); await wait(300);
  const gun = p().arsenal[p().cur]; const mag0 = gun.mag;
  stick(1, 0); for (let i = 0; i < 20; i++) { clear(); await wait(100); }
  out.noZombieShots = mag0 - gun.mag; out.faced = +p().angle.toFixed(2);
  if (out.noZombieShots !== 0) out.bad.push('fired with no zombie in front');
  if (Math.abs(p().angle) > 0.2) out.bad.push('did not turn to the stick');
  // 2. a zombie straight ahead in the stick direction: it fires by itself
  const tmpl = { ...structuredClone(window.__tmpl) };
  stick(0, 0); await wait(200);
  stick(1, 0);
  const mag1 = gun.mag;
  const z = { ...tmpl, id: 777777, x: p().x + 160, y: p().y, vx: 0, vy: 0, hp: 1e9, maxHp: 1e9, speed: 0 };
  st().enemies.push(z);
  for (let i = 0; i < 15; i++) { st().spawnTimer = 999; await wait(100); }
  out.zombieAheadShots = mag1 - gun.mag + (gun.mag > mag1 ? 99 : 0);
  if (!(mag1 - gun.mag > 0 || p().reloading > 0)) out.bad.push('did not fire at a zombie in front');
  // 3. stick turned away from that zombie: no more shots
  stick(-1, 0); await wait(400); const mag2 = gun.mag; await wait(1000);
  out.turnedAwayShots = mag2 - gun.mag;
  if (mag2 - gun.mag > 0) out.bad.push('fired at a zombie behind');
  st().enemies.length = 0; stick(0, 0); await wait(300);
  // 4. grenade: holding the stick does not throw, letting go throws once
  p().arsenal.push({ id: 'frag', mag: 1, reserve: 3 }); p().cur = p().arsenal.length - 1; p().reloading = 0; p().fireCd = 0;
  await wait(200);
  const g0 = st().grenades.length; const frag = p().arsenal[p().cur]; const fragMag0 = frag.mag;
  const trace = []; const tr = (tag) => trace.push(tag + ':' + p().arsenal[p().cur].mag + '/' + g.input.aimWasPushed + '/' + g.input.throwPolls + '/' + t.aim.active);
  tr('before'); stick(0, -1); for (let i = 0; i < 16; i++) { await wait(50); tr('h' + i); } 
  out.grenadesWhileHeld = fragMag0 - frag.mag; out.dbg = { holding: g.input.holdingThrown, reloading: p().reloading, cd: p().fireCd, cur: p().arsenal[p().cur].id, mag: p().arsenal[p().cur].mag };
  stick(0, 0); await wait(300);
  out.grenadesAfterRelease = st().grenades.length - g0; out.fragsUsed = fragMag0 - frag.mag;
  if (out.grenadesWhileHeld !== 0) out.bad.push('threw while the stick was held');
  if (out.fragsUsed !== 1) out.bad.push('letting go threw ' + out.fragsUsed);
  // 5. auto-attack off: the stick fires as before
  g.input.aimOnly = false;
  p().cur = 1; const pist = p().arsenal[1]; pist.mag = 10; p().reloading = 0; p().fireCd = 0; await wait(50); pist.mag = 10; p().reloading = 0;
  stick(1, 0); for (let i = 0; i < 10; i++) { clear(); await wait(100); }
  out.autoOffShots = 10 - pist.mag;
  if (out.autoOffShots <= 0 && pist.mag !== 0) out.bad.push('with auto-attack off the stick no longer fires');
  stick(0, 0); clearInterval(keep);
  return out;
}
"""
with sync_playwright() as pw:
    b = pw.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox', '--use-gl=swiftshader', '--enable-unsafe-swiftshader'])
    ctx = b.new_context(viewport={'width': 844, 'height': 390}, device_scale_factor=2, has_touch=True, is_mobile=True)
    pg = ctx.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto('file://' + src); pg.wait_for_timeout(1200)
    # get a template zombie: let the night spawn one
    pg.evaluate("""async () => { const g = window.__game; g.startRun(1); for (let i = 0; i < 100 && g.state.enemies.length === 0; i++) { const q = g.state.players[0]; q.hp = 1e9; g.state.pending.length = 0; g.state.paused = false; g.mode = 'playing'; await new Promise(r => setTimeout(r, 100)); } window.__tmpl = g.state.enemies.find(e => e.kind === 'shambler') || g.state.enemies[0]; }""")
    res = pg.evaluate(JS); res['errors'] = errs
    print(json.dumps(res))
    b.close()
