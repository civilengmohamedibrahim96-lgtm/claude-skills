// Screenshots: an admin account with no column of its own sees the padlock hint and "One column".
// Run from app/ after `npx vite build`, with `npx vite preview --port 4173` running.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import { seedState } from '../src/data/seed.js';
import { MOCK_KEY } from '../src/data/mock.js';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const OUT = process.argv[2] || 'tests/output/lock';
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 760 }, deviceScaleFactor: 2 });
const st = seedState();   // demo "me" is the admin, who has no column
await ctx.addInitScript(([k, v]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, [MOCK_KEY, JSON.stringify(st)]);
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto('http://localhost:4173/');
await page.waitForSelector('.col');
await page.click('.col[data-col="u1"] [data-lockinfo]');
await page.waitForTimeout(500);
await page.screenshot({ path: `${OUT}/11-admin-padlock-hint.png` });
await page.click('#mineBtn');
await page.waitForSelector('#menu');
await page.waitForTimeout(250);
await page.screenshot({ path: `${OUT}/12-admin-one-column-menu.png` });
await page.click('#menu button:nth-child(2)');
await page.waitForTimeout(500);
await page.screenshot({ path: `${OUT}/13-admin-one-column.png` });
console.log(errors.length ? 'page errors: ' + errors.join(' | ') : 'no page errors');
await browser.close();
