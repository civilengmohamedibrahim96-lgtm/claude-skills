// Screenshots of the column lock, the password eye and "Only mine" on the demo layer.
// Run from app/ after `npx vite build`, with `npx vite preview --port 4173` running.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import { seedState } from '../src/data/seed.js';
import { MOCK_KEY } from '../src/data/mock.js';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const OUT = process.argv[2] || 'tests/output/lock';
fs.mkdirSync(OUT, { recursive: true });
const URL_ = 'http://localhost:4173/';

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 860 }, deviceScaleFactor: 2 });
const st = seedState();
st.meId = 'u1';   // Eng. Ahmed Hassan, an engineer with a column
await ctx.addInitScript(([k, v]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, [MOCK_KEY, JSON.stringify(st)]);
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const shot = (name) => page.screenshot({ path: `${OUT}/${name}.png` });
const setMe = async (id) => {
  await page.evaluate(([k, id]) => { const s = JSON.parse(localStorage.getItem(k)); s.meId = id; localStorage.setItem(k, JSON.stringify(s)); }, [MOCK_KEY, id]);
  await page.reload();
  await page.waitForSelector('.col');
};

await page.goto(URL_);
await page.waitForSelector('.col');
await page.waitForTimeout(500);
await shot('1-board-open-lock');

// lock my column: password modal, eye shows what I typed
await page.click('.col[data-col="u1"] [data-lock]');
await page.fill('#lkP1', 'tender2026');
await page.fill('#lkP2', 'tender2026');
await page.click('#lkP1 + .pw-eye');
await page.waitForTimeout(300);
await shot('2-lock-modal-eye');
await page.click('#lkForm button[type="submit"]');
await page.waitForSelector('.col[data-col="u1"].locked');
await page.waitForTimeout(400);
await shot('3-board-locked');

// another engineer: lock icon, view only, project page banner
await setMe('u2');
await page.hover('.col[data-col="u1"] [data-lock]');
await page.waitForTimeout(300);
await shot('4-other-engineer-board');
await page.click('.col[data-col="u1"] .card');
await page.waitForSelector('.lock-banner');
await page.waitForTimeout(500);
await shot('5-other-engineer-project');
await page.click('#pClose');

// owner unlocks with the password
await setMe('u1');
await page.click('.col[data-col="u1"] [data-lock]');
await page.fill('#ulP', 'wrong-one');
await page.click('#ulForm button[type="submit"]');
await page.waitForTimeout(300);
await shot('6-unlock-wrong');
await page.click('#modal [data-close]');

// admin: unlock or reset a forgotten password
await setMe('u0');
await page.click('.col[data-col="u1"] [data-lock]');
await page.waitForSelector('#menu');
await page.waitForTimeout(200);
await shot('7-admin-menu');
await page.keyboard.press('Escape');
await page.mouse.click(5, 300);

// only mine
await setMe('u1');
await page.click('#mineBtn');
await page.waitForTimeout(500);
await shot('8-only-mine-board');
await page.click('[data-view="wall"]');
await page.waitForTimeout(900);
await shot('9-only-mine-whiteboard');
await page.click('[data-view="board"]');
await page.click('#mineBtn');

// phone
const m = await browser.newContext({ ...require('playwright').devices['iPhone 13'] });
await m.addInitScript(([k, v]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, [MOCK_KEY, JSON.stringify(st)]);
const mp = await m.newPage();
await mp.goto(URL_);
await mp.waitForSelector('.col');
await mp.click('.col[data-col="u1"] [data-lock]');
await mp.fill('#lkP1', 'tender2026');
await mp.click('#lkP1 + .pw-eye');
await mp.waitForTimeout(300);
await mp.screenshot({ path: `${OUT}/10-mobile-lock-modal.png` });

console.log(errors.length ? 'page errors: ' + errors.join(' | ') : 'no page errors');
await browser.close();
