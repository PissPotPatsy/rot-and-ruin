import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = 'shots';
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push('CONSOLE: ' + m.text());
});
page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message + '\n' + (e.stack || '')));

await page.goto('http://127.0.0.1:3000/', { waitUntil: 'networkidle' });
await page.waitForTimeout(1600);
await page.screenshot({ path: `${OUT}/01-title.png` });

await page.click('[data-act="play"]');
await page.waitForTimeout(1400);
await page.screenshot({ path: `${OUT}/02-start.png` });

// walk and shoot toward the right of the screen
await page.mouse.move(1000, 420);
await page.keyboard.down('d');
await page.waitForTimeout(700);
await page.keyboard.up('d');
await page.mouse.down();
await page.waitForTimeout(900);
await page.mouse.up();
await page.waitForTimeout(400);
await page.screenshot({ path: `${OUT}/03-play.png` });

// reload + dodge + knife
await page.keyboard.press('r');
await page.waitForTimeout(1300);
await page.keyboard.press('Space');
await page.waitForTimeout(300);
await page.screenshot({ path: `${OUT}/04-dodge.png` });

// wander for a while so the horde closes in
for (let i = 0; i < 5; i++) {
  await page.mouse.move(500 + Math.random() * 800, 200 + Math.random() * 500);
  await page.mouse.down();
  await page.waitForTimeout(700);
  await page.mouse.up();
  await page.keyboard.down(i % 2 ? 'a' : 's');
  await page.waitForTimeout(450);
  await page.keyboard.up(i % 2 ? 'a' : 's');
}
await page.waitForTimeout(600);
await page.screenshot({ path: `${OUT}/05-horde.png` });

const info = await page.evaluate(() => {
  const g = window.__game;
  return g && g.debugInfo ? g.debugInfo() : null;
});

const fps = await page.evaluate(async () => {
  let frames = 0;
  const start = performance.now();
  await new Promise((res) => {
    const tick = () => {
      frames++;
      if (performance.now() - start > 1500) res();
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  return Math.round((frames / (performance.now() - start)) * 1000);
});

// settings screen
await page.keyboard.press('Escape');
await page.waitForTimeout(400);
await page.screenshot({ path: `${OUT}/06-pause.png` });
await page.click('#pause [data-act="settings"]');
await page.waitForTimeout(300);
await page.screenshot({ path: `${OUT}/07-settings.png` });
await page.click('#settings [data-act="back"]');
await page.waitForTimeout(200);
await page.click('#pause [data-act="resume"]');
await page.waitForTimeout(300);
await page.screenshot({ path: `${OUT}/08-resume.png` });

console.log(JSON.stringify({ info, fps, errors }, null, 2));
await browser.close();
