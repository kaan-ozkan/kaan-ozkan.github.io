// Local integration/performance budget check. Uses the staged, real market data.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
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
mkdirSync('.local', { recursive: true });
const server = spawn(process.env.PYTHON || 'python', ['collector/serve.py','--port','8771'], { stdio:'ignore', windowsHide:true });
let browser;
const report = { viewport:{width:1440,height:1000}, devicePixelRatio:2, checks:[] };

async function waitForServer() {
  for (let attempt=0;attempt<60;attempt++) {
    const ready = await new Promise(resolve => {
      const request = http.get('http://127.0.0.1:8771/', response => { response.resume(); resolve(response.statusCode===200); });
      request.on('error',()=>resolve(false));
      request.setTimeout(1000,()=>{request.destroy();resolve(false);});
    });
    if (ready) return;
    await delay(100);
  }
  throw new Error('Preview server did not start');
}

async function scrollSample(page, cdp) {
  const before = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(metric=>[metric.name,metric.value]));
  const frames = await page.evaluate(() => new Promise(resolve => {
    const extent = Math.max(0,document.documentElement.scrollHeight-innerHeight);
    let start, previous, finished=false;
    const gaps=[];
    function done() {
      if (finished) return;
      finished=true;
      gaps.sort((a,b)=>a-b);
      resolve({extent,frameSamples:gaps.length,p95Ms:gaps[Math.floor(gaps.length*.95)] ?? 0,maxMs:gaps.at(-1) ?? 0,over33ms:gaps.filter(value=>value>33.4).length});
    }
    const timer=setTimeout(done,5000);
    function frame(timestamp) {
      if (finished) return;
      if (start===undefined) start=timestamp;
      if (previous!==undefined) gaps.push(timestamp-previous);
      previous=timestamp;
      const elapsed=timestamp-start;
      scrollTo(0,extent*(.5-.5*Math.cos(elapsed/3000*Math.PI*4)));
      if (elapsed<3000) requestAnimationFrame(frame);
      else {clearTimeout(timer);done();}
    }
    requestAnimationFrame(frame);
  }));
  const after = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(metric=>[metric.name,metric.value]));
  return {...frames,mainThreadMs:Math.round((after.TaskDuration-before.TaskDuration)*1000),styleMs:Math.round((after.RecalcStyleDuration-before.RecalcStyleDuration)*1000)};
}

try {
  await waitForServer();
  browser = await chromium.launch({executablePath,headless:true});
  const context = await browser.newContext({viewport:report.viewport,deviceScaleFactor:report.devicePixelRatio});
  const page = await context.newPage();
  const errors=[], requests=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',request=>requests.push(request.url()));
  await page.addInitScript(() => {
    window.__qaLongTasks=[];
    new PerformanceObserver(list => window.__qaLongTasks.push(...list.getEntries().map(entry=>({start:entry.startTime,duration:entry.duration})))).observe({type:'longtask',buffered:true});
  });
  const cdp=await context.newCDPSession(page);
  await cdp.send('Performance.enable');
  await page.goto('http://127.0.0.1:8771/#cem');
  await page.waitForTimeout(700);
  const basicDataRequests=requests.filter(url=>url.includes('/data/latest.json')).length;
  assert.equal(basicDataRequests,0,'Opening a timer tab should not download market data');
  const timerScroll=await scrollSample(page,cdp);
  const basicEffects=await page.evaluate(()=>({
    backgroundAnimation:getComputedStyle(document.body,'::before').animationName,
    backdrop:getComputedStyle(document.querySelector('main')).backdropFilter,
    animations:document.getAnimations().filter(animation=>animation.playState==='running').length,
  }));
  report.timer={dataRequests:basicDataRequests,effects:basicEffects,scroll:timerScroll};

  await page.locator('#tab-arbitrage').click();
  await page.waitForSelector('#arb-rows a[data-item-id]');
  await page.waitForTimeout(350);
  const layout=await page.evaluate(()=>{
    const row=document.querySelector('#arb-rows tr');
    const cell=row?.querySelector('td');
    return {firstRowTop:row?.getBoundingClientRect().top,rowHeight:row?.getBoundingClientRect().height,fontSize:parseFloat(getComputedStyle(cell).fontSize),activeAnimations:document.getAnimations().filter(animation=>animation.playState==='running').length,backdrop:getComputedStyle(document.querySelector('main')).backdropFilter};
  });
  report.arbitrage={layout};
  assert.equal(layout.activeAnimations,0,'Arbitrage should have no persistent decorative animations');
  assert.equal(layout.backdrop,'none','The large market panel should not continuously blur its backdrop');
  assert.ok(layout.fontSize>=13,'Table body text should remain readable');
  assert.ok(layout.rowHeight<=56,`Market rows should be compact (measured ${layout.rowHeight}px)`);
  assert.ok(layout.firstRowTop<460,'The market data should not be pushed below a large hero/stat block');

  const synchronousInput=await page.evaluate(()=>{
    const search=document.getElementById('arb-search');
    return ['m','mo','moo','moon',''].map(value=>{
      const start=performance.now();search.value=value;search.dispatchEvent(new Event('input',{bubbles:true}));
      return {value,durationMs:performance.now()-start};
    });
  });
  await page.waitForTimeout(500);
  assert.ok(Math.max(...synchronousInput.map(sample=>sample.durationMs))<20,'Search input handlers should not synchronously rebuild the full dataset');
  await page.locator('#arb-search').fill('Mooncloth');
  await page.waitForTimeout(300);
  const queryFrames=await page.evaluate(()=>document.querySelectorAll('#arb-rows tr').length);
  await page.locator('#arb-search').fill('');
  await page.waitForTimeout(350);
  const dashboardScroll=await scrollSample(page,cdp);
  await page.evaluate(()=>scrollTo(0,document.documentElement.scrollHeight));
  const stickySearch=await page.locator('#arb-search').boundingBox();
  assert.ok(stickySearch && stickySearch.y>=0 && stickySearch.y+stickySearch.height<=report.viewport.height,'Item search should remain accessible while scrolling long tables');
  report.arbitrage={layout,synchronousInput,queryRows:queryFrames,scroll:dashboardScroll,stickySearch};
  assert.equal(requests.filter(url=>url.includes('/data/commerce.json')).length,0,'Vendor and recipe data should load only when needed');
  report.commerce={};
  for(const kind of ['vendor','profession']) {
    const start=performance.now();await page.locator(`#arb-tab-${kind}`).click();
    await page.waitForSelector(`#arb-${kind}-rows tr[data-commerce-id]`);
    const elapsedMs=Math.round(performance.now()-start);
    const rows=await page.locator(`#arb-${kind}-rows>tr`).count();assert.ok(rows<=50,'Reference views must paginate their DOM');
    const searchMs=await page.evaluate(()=>{const input=document.getElementById('arb-search'),start=performance.now();input.value='Linen';input.dispatchEvent(new Event('input',{bubbles:true}));return performance.now()-start;});
    assert.ok(searchMs<20,'Reference search input must stay responsive');await page.waitForTimeout(200);
    await page.locator('#arb-search').fill('');await page.waitForTimeout(200);
    report.commerce[kind]={elapsedMs,rows,searchHandlerMs:searchMs,scroll:await scrollSample(page,cdp)};
    assert.equal(await page.evaluate(()=>document.getAnimations().filter(a=>a.playState==='running').length),0);
    await page.screenshot({path:`.local/${kind}-real-data.png`});
  }
  report.longTasks=await page.evaluate(()=>window.__qaLongTasks);
  report.errors=errors;
  assert.deepEqual(errors,[]);
  writeFileSync('.local/performance-check.json',JSON.stringify(report,null,2));
  console.log(JSON.stringify(report,null,2));
  console.log('Performance checks passed: lazy market loading, compact readable table, no decorative market animation/backdrop blur, and non-blocking search handlers.');
} catch (error) {
  report.error=error.message;
  writeFileSync('.local/performance-check.json',JSON.stringify(report,null,2));
  throw error;
} finally {
  if (browser) await browser.close();
  server.kill();
}
