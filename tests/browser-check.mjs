// Optional integration check. Driver install is isolated in ignored .local/.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
const require = createRequire(import.meta.url);
const { chromium } = require('../.local/browser-tools/node_modules/playwright-core');
const executablePath = [process.env.BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome','/usr/bin/chromium'].find(file => file && existsSync(file));
assert.ok(executablePath, 'Set BROWSER to an installed Chrome/Edge executable');
mkdirSync('.local', {recursive:true});
const server = spawn(process.env.PYTHON || 'python', ['collector/serve.py','--port','8765'], {stdio:'ignore',windowsHide:true});
let browser;
try {
  for (let i=0;i<60;i++) {
    const ready = await new Promise(resolve => http.get('http://127.0.0.1:8765/', response => { response.resume(); resolve(response.statusCode === 200); }).on('error',()=>resolve(false)));
    if (ready) break;
    if (i===59) throw new Error('Preview server did not start');
    await delay(100);
  }
  browser = await chromium.launch({executablePath,headless:true});
  const page = await browser.newPage({viewport:{width:1440,height:1100}});
  await page.clock.install({time:new Date()});
  const errors = [];
  page.on('pageerror',error => { errors.push(error.message); console.error('Browser error:', error.message); });
  page.on('console',message => { if (message.type() === 'error') console.error('Browser console:', message.text()); });
  page.on('requestfailed',request => console.error('Request failed:', request.url(), request.failure()?.errorText));
  // Detail fixtures avoid repeatedly calling the market provider during checks.
  await page.route('https://auctionhouse.tk.gg/api/m/*/item/*', async route => {
    const url = new URL(route.request().url()), id = Number(url.pathname.split('/').at(-1));
    const key = url.pathname.split('/')[3], now = Date.now();
    await route.fulfill({json:{house:{key,snapshot:now},item:{id},book:[[6658,14,14],[6659,1,1]],bookT:now,bookMore:0,
      series:{t:[now-7200000,now-3600000,now],ask:[6600,6658,6658]}}});
  });
  await page.goto('http://127.0.0.1:8765/#arbitrage');
  await page.waitForFunction(() => document.getElementById('arb-match-count').textContent !== '—', null, {timeout:10000});
  assert.equal(await page.locator('[role=tab]').count(),3);
  assert.ok(await page.locator('.arb-item-button').count() > 0);
  await page.evaluate(() => { window.refreshMarker = 'same-page'; });
  const refreshResponse = page.waitForResponse(response => response.url().includes('/data/latest.json'));
  await page.clock.fastForward(301000);
  assert.ok((await refreshResponse).ok());
  assert.equal(await page.evaluate(() => window.refreshMarker),'same-page');
  await page.locator('#arb-search').fill('Stylish Black Shirt');
  assert.equal(await page.locator('.arb-item-button').count(),1);
  assert.equal(await page.locator('.arb-item-button').textContent(),'Stylish Black Shirt');
  await page.locator('#arb-route').selectOption('horde-neutral');
  assert.equal(await page.locator('.arb-item-button').count(),0);
  await page.locator('#arb-route').selectOption('alliance-neutral');
  await page.locator('.arb-item-button').click();
  await page.locator('#arb-chart svg').waitFor();
  await page.locator('#arb-quantity').fill('20');
  assert.match(await page.locator('#arb-depth-result').textContent(),/Only 15 of 20/);
  await page.locator('#arb-detail-close').click();
  const downloadPromise = page.waitForEvent('download');
  await page.locator('#arb-export').click();
  assert.match((await downloadPromise).suggestedFilename(),/alliance-neutral\.csv$/);
  await page.locator('#arb-search').fill('');
  await page.screenshot({path:'.local/arbitrage-desktop.png'});
  await page.setViewportSize({width:390,height:844});
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),'Mobile viewport overflow');
  await page.screenshot({path:'.local/arbitrage-mobile.png',fullPage:true});
  await page.locator('#tab-arbitrage').focus();
  await page.keyboard.press('ArrowLeft');
  assert.equal(await page.locator('.panel.active').getAttribute('id'),'panel-ballin');
  await page.locator('#tab-cem').click();
  assert.ok(Number(await page.locator('#cem-days').textContent()) > 0);
  // A missing deployment must have an explicit empty/error state, not fake prices.
  await page.route('**/data/latest.json*',route => route.fulfill({status:404,body:'not collected'}));
  await page.goto('http://127.0.0.1:8765/?test=missing#arbitrage');
  await page.waitForFunction(() => document.getElementById('arb-status').textContent.includes('first snapshot'));
  assert.equal(await page.locator('#arb-freshness').textContent(),'Data unavailable');
  assert.deepEqual(errors,[]);
  console.log('Browser checks passed: live data, automatic refresh without reload, three tabs, search, routes, detail chart/depth, CSV, mobile layout, timers, and missing-data state.');
} catch (error) {
  const page = browser?.contexts()[0]?.pages()[0];
  if (page) {
    console.error(await page.evaluate(() => ({url:location.href,status:document.getElementById('arb-status')?.textContent,active:document.querySelector('.panel.active')?.id})));
    await page.screenshot({path:'.local/browser-error.png'}).catch(()=>{});
  }
  throw error;
} finally {
  if (browser) await browser.close();
  server.kill();
}
