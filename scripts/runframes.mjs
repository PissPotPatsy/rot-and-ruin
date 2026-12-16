/* Headless harness: installs just enough DOM for the renderer, then drives the
   real game modules through a bundle produced by esbuild. */
import { writeFileSync } from 'node:fs';
import { createCanvas, GlobalFonts, Path2D } from '@napi-rs/canvas';

globalThis.__ROT_HEADLESS = true;
// the browser canvas has Path2D; the shim must too, or a game path that uses
// it would be slow in the harness and fast in the game.
globalThis.Path2D = Path2D;

function canvas(w = 1, h = 1) {
  const c = createCanvas(w, h);
  c.style = {};
  if (!c.addEventListener) c.addEventListener = () => {};
  if (!c.removeEventListener) c.removeEventListener = () => {};
  return c;
}

function stubEl() {
  return {
    style: {},
    textContent: '',
    innerHTML: '',
    dataset: {},
    children: [],
    classList: { add() {}, remove() {}, contains() { return false; }, toggle() {} },
    appendChild() {},
    remove() {},
    addEventListener() {},
    removeEventListener() {},
    querySelector() { return stubEl(); },
    querySelectorAll() { return []; },
    getContext() { return null; },
    firstElementChild: null
  };
}

const gameCanvas = canvas(1440, 900);

globalThis.__canvasFactory = canvas;
globalThis.document = {
  readyState: 'complete',
  createElement(tag) {
    if (tag === 'canvas') return canvas();
    return stubEl();
  },
  getElementById(id) {
    if (id === 'game') return gameCanvas;
    return stubEl();
  },
  querySelector() { return stubEl(); },
  querySelectorAll() { return []; },
  addEventListener() {},
  hidden: false
};

globalThis.window = {
  innerWidth: 1440,
  innerHeight: 900,
  devicePixelRatio: 1,
  addEventListener() {},
  removeEventListener() {},
  matchMedia() { return { matches: false, addEventListener() {} }; },
  localStorage: {
    store: new Map(),
    getItem(k) { return this.store.has(k) ? this.store.get(k) : null; },
    setItem(k, v) { this.store.set(k, String(v)); },
    removeItem(k) { this.store.delete(k); }
  },
  requestAnimationFrame() { return 0; },
  setTimeout,
  clearTimeout,
  AudioContext: undefined,
  navigator: { getGamepads: () => [] }
};
globalThis.localStorage = window.localStorage;
try {
  Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
} catch {
  /* node may expose a read-only navigator; the renderer does not need it */
}
globalThis.requestAnimationFrame = () => 0;
globalThis.HTMLCanvasElement = function () {};
globalThis.Image = function () {};

try {
  if (GlobalFonts) {
    for (const [file, alias] of [
      ['scripts/fonts/Oswald.ttf', 'Arial Narrow'],
      ['scripts/fonts/Oswald.ttf', 'Roboto Condensed'],
      ['scripts/fonts/RobotoMono.ttf', 'Menlo'],
      ['scripts/fonts/RobotoMono.ttf', 'ui-monospace'],
      ['scripts/fonts/RobotoMono.ttf', 'monospace']
    ]) {
      try {
        GlobalFonts.registerFromPath(file, alias);
      } catch {
        /* alias not needed */
      }
    }
  }
} catch {
  /* ignore */
}

if (process.argv[2] === 'townmap') {
  const f = await import('../.tmp/frame.mjs');
  console.log(f.townMap());
  process.exit(0);
}

if (process.argv[2] === 'bench') {
  const b = await import('../.tmp/bench.mjs');
  const out = b.bench();
  writeFileSync('.tmp/bench.json', JSON.stringify(out, null, 2));
  const budget = out.budget;
  console.log('performance budget: limit = baseline + tolerance');
  for (const r of budget.rows) console.log(b.budgetLine(r));
  console.log(JSON.stringify(out, null, 1));
  if (!budget.ok) {
    const over = budget.rows.filter((r) => !r.ok).map((r) => r.label).join(', ');
    const noRow = budget.unbudgeted.length ? `; no budget row: ${budget.unbudgeted.join(', ')}` : '';
    console.error(`performance budget FAILED: ${over}${noRow}`);
    process.exit(1);
  }
  process.exit(0);
}

const mod = await import('../.tmp/frame.mjs');
if (process.argv[2] === 'save') {
  const ok = mod.saveFormatCheck() && mod.damagedSaveCheck();
  console.log(JSON.stringify({ saveOk: ok }));
  if (!ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'coop') {
  const ok = mod.coopResumeCheck() && mod.localCoopCheck();
  console.log(JSON.stringify({ coopResumeOk: ok }));
  if (!ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'wall') {
  const ok = mod.wallShopCheck();
  console.log(JSON.stringify({ wallShopOk: ok }));
  if (!ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'light') {
  const cone = mod.flashlightConeCheck();
  const day = mod.flashlightDayCheck();
  console.log(JSON.stringify({ flashlightConeOk: cone, flashlightDayOk: day }));
  if (!cone || !day) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'flare') {
  const ok = mod.flareCheck();
  console.log(JSON.stringify({ flareOk: ok }));
  if (!ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'behemoth') {
  const ok = mod.behemothCheck();
  console.log(JSON.stringify({ behemothOk: ok }));
  if (!ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'dog') {
  const ok = mod.dogCheck();
  console.log(JSON.stringify({ dogOk: ok }));
  if (!ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'reach') {
  const r = mod.cullReachCheck();
  console.log(JSON.stringify({
    cullReachOk: r.ok,
    frames: r.frames,
    perKind: r.perKind,
    shipped: r.shipped,
    worst: r.worst,
    runnerFarRing: r.runnerFarRing,
    rendererEdge: r.rendererEdge
  }));
  if (!r.ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'hospital') {
  const ok = mod.hospitalCheck();
  console.log(JSON.stringify({ hospitalOk: ok }));
  if (!ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'baby') {
  const ok = mod.babyCheck();
  console.log(JSON.stringify({ babyOk: ok }));
  if (!ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'interior') {
  const audit = mod.interiorAuditCheck();
  const interior = mod.interiorCheck();
  const margin = mod.flowMarginCheck();
  const ok = audit.ok && interior && margin;
  for (const c of audit.coverage) {
    console.log(`interior ${c.interior}: rooms ${c.rooms}, furniture ${c.furniture}, ` +
      `required ${c.required}, under ${c.underRooms}, empty ${c.emptyRooms}`);
  }
  for (const f of audit.furnish) {
    console.log(`furnish ${f.type} ${f.room}: rooms ${f.rooms}, furniture ${f.furniture}, ` +
      `kinds ${f.kinds}, min ${f.minPieces}, baseline ${f.baseline}${f.ok ? '' : ' FAIL'}`);
  }
  console.log(JSON.stringify({
    interiorOk: interior && audit.ok,
    flowMarginOk: margin,
    interiorAudit: {
      ok: audit.ok, structures: audit.structures, types: audit.types, rooms: audit.rooms,
      goreSites: audit.goreSites, roles: audit.roles, bad: audit.bad,
      counts: audit.counts, coverageCount: audit.coverage.length,
      furnish: audit.furnish,
      failures: audit.failures
    }
  }));
  if (!ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'furnishshots') {
  const ok = mod.furnishShots();
  if (!ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'interiorbatch') {
  const ok = mod.interiorBatch();
  if (!ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'interiorbatch2') {
  const ok = mod.interiorBatch2();
  if (!ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'housewalk') {
  const ok = mod.houseWalkAudit();
  console.log(JSON.stringify({ houseWalkOk: ok }));
  if (!ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'walkin') {
  const ok = mod.walkinCheck();
  console.log(JSON.stringify({ walkinOk: ok }));
  if (!ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'corridorshots') {
  const r = mod.corridorShots();
  console.log(JSON.stringify(r));
  if (!r.ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'stairshots') {
  const r = mod.stairShots();
  console.log(JSON.stringify(r));
  if (!r.ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'visibility') {
  const ok = mod.visibilityCheck();
  console.log(JSON.stringify({ visibilityOk: ok }));
  if (!ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'town') {
  const ok = mod.townCheck();
  console.log(JSON.stringify({ townOk: ok }));
  if (!ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'generation') {
  const ok = mod.generationCheck();
  console.log(JSON.stringify({ generationOk: ok }));
  if (!ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'features') {
  const r = mod.featureAudit();
  console.log(JSON.stringify({ featuresOk: r.ok, ...r }));
  if (!r.ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'transition') {
  const ok = await mod.walkinTransitionCheck();
  console.log(JSON.stringify({ walkinTransitionOk: ok }));
  if (!ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'perf') {
  const audit = mod.runtimePerfAudit();
  console.log(JSON.stringify({ perfOk: audit.ok, perf: audit }));
  if (!audit.ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'equivalence') {
  const audit = mod.steeringEquivalenceAudit();
  console.log(JSON.stringify({ equivalenceOk: audit.ok, equivalence: audit }));
  if (!audit.ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'lifecycle') {
  const audit = mod.lifecycleAudit();
  console.log(JSON.stringify({ lifecycleOk: audit.ok, lifecycle: audit }));
  if (!audit.ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'audio') {
  const audio = await mod.audioCheck();
  const corpse = mod.corpseClipCheck();
  const audit = await mod.audioAudit();
  const ok = audio && corpse && audit.ok;
  console.log(JSON.stringify({ audioOk: ok, audioRestartOk: audio, corpseClipOk: corpse, audioAudit: audit }));
  if (!ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'layout') {
  const r = mod.layoutAudit();
  console.log(JSON.stringify({ layoutOk: r.ok, layout: r }));
  if (!r.ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'layoutshots') {
  const r = mod.layoutShots();
  console.log(JSON.stringify(r));
  if (!r.ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'frontage') {
  const r = mod.frontageCheck();
  console.log(JSON.stringify({ frontageOk: r.ok, frontage: r }));
  if (!r.ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'frontageshots') {
  const r = mod.frontageShots();
  console.log(JSON.stringify(r));
  if (!r.ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'impact') {
  const r = mod.impactFeedbackCheck();
  console.log(JSON.stringify({ impactFeedbackOk: r.ok, impact: r }));
  if (!r.ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'impactshots') {
  const r = mod.impactShots();
  console.log(JSON.stringify(r));
  if (!r.ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'feeding') {
  const r = mod.feedingCheck();
  console.log(JSON.stringify({ feedingOk: r.ok, feeding: r.cases, interrupt: r.interrupt, failures: r.failures }));
  if (!r.ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'feedingshots') {
  const r = mod.feedingShots();
  console.log(JSON.stringify(r));
  if (!r.ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'corpse') {
  const r = mod.corpseCheck();
  console.log(JSON.stringify({ corpseOk: r.ok, corpse: r.cases, cramped: r.cramped, art: r.art, failures: r.failures }));
  if (!r.ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'corpseshots') {
  const r = mod.corpseShots();
  console.log(JSON.stringify(r));
  if (!r.ok) process.exitCode = 1;
  process.exit();
}
if (process.argv[2] === 'online') {
  const ok = mod.onlineCheck() && mod.downedMateCheck();
  console.log(JSON.stringify({ onlineOk: ok }));
  if (!ok) process.exitCode = 1;
  process.exit();
}
const info = mod.renderShots('shots');
writeFileSync('.tmp/shots.json', JSON.stringify(info, null, 2));
if (!info.densePathOk || !info.ceilingOk || !info.qualityFallbackOk || !info.spawnRingOk || !info.fpsReadoutOk || !info.cashPopupOk || !info.flashlightConeOk || !info.flashlightDayOk || !info.flareOk || !info.behemothOk || !info.dogOk || !info.hospitalOk || !info.babyOk || !info.onlineOk || !info.saveOk || !info.damagedSaveOk || !info.wallShopOk) {
  console.error('render checks FAILED', JSON.stringify({
    densePathOk: info.densePathOk,
    ceilingOk: info.ceilingOk,
    qualityFallbackOk: info.qualityFallbackOk,
    spawnRingOk: info.spawnRingOk,
    fpsReadoutOk: info.fpsReadoutOk,
    cashPopupOk: info.cashPopupOk,
    flashlightConeOk: info.flashlightConeOk,
    flareOk: info.flareOk,
    behemothOk: info.behemothOk,
    dogOk: info.dogOk,
    hospitalOk: info.hospitalOk,
    babyOk: info.babyOk,
    onlineOk: info.onlineOk,
    saveOk: info.saveOk,
    damagedSaveOk: info.damagedSaveOk,
    coopResumeOk: info.coopResumeOk,
    wallShopOk: info.wallShopOk
  }));
  process.exitCode = 1;
}
const soak = mod.soak();
writeFileSync('.tmp/soak.json', JSON.stringify(soak, null, 2));
const seams = mod.seams();
writeFileSync('.tmp/seams.json', JSON.stringify(seams, null, 2));
const drill = mod.drill();
writeFileSync('.tmp/drill.json', JSON.stringify(drill, null, 2));
const cadence = mod.cadence();
writeFileSync('.tmp/cadence.json', JSON.stringify(cadence, null, 2));
if (!cadence.ok) {
  console.error('cadence FAILED', JSON.stringify(cadence.rows.filter((r) => !r.ok), null, 1));
  process.exitCode = 1;
}
console.log(JSON.stringify({ shots: info, soak: soak.soak, drill, cadence: cadence.rows }, null, 1));
