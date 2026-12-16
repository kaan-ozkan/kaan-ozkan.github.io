// Deterministic end-to-end acceptance checks; no live provider calls are needed.
// Run after collector/build_site.py and installing the isolated Playwright driver.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { gzipSync } from 'node:zlib';
import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { FIELDS, makeWorkspaceFixture, makeDetailFixture, makeCollectedHistoryFixture, makeSimulationHistoryFixture } from './fixtures/workspace-fixture.mjs';

const { chromium }=createRequire(import.meta.url)('../.local/browser-tools/node_modules/playwright-core');
// Both transports use intercepted fake replies: never call a real model here.
const hostedChat=process.env.LUSUS_TEST_HOSTED==='1';
const chatEndpoint=hostedChat?'https://forever-lusus.kozkan5624.workers.dev':'http://127.0.0.1:8766';
const executablePath=[process.env.BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome','/usr/bin/chromium'].find(file=>file&&existsSync(file));
assert.ok(executablePath,'Set BROWSER to an installed Chrome/Edge executable');
mkdirSync('.local',{recursive:true});
const server=spawn(process.env.PYTHON||'python',['collector/serve.py','--port','8765'],{stdio:'ignore',windowsHide:true});
let browser;

async function waitForServer() {
  for(let attempt=0;attempt<60;attempt++) {
    const ready=await new Promise(resolve=>{
      const request=http.get('http://127.0.0.1:8765/',response=>{response.resume();resolve(response.statusCode===200);});
      request.on('error',()=>resolve(false));request.setTimeout(1000,()=>{request.destroy();resolve(false);});
    });
    if(ready)return;
    await delay(100);
  }
  throw new Error('Preview server did not start');
}

async function ids(page,table='#arb-rows') {
  return page.locator(`${table} tr`).evaluateAll(rows=>rows.map(row=>Number(row.querySelector('a[data-item-id]')?.dataset.itemId)).filter(Boolean));
}
async function expectIds(page,expected,table='#arb-rows') {
  await page.waitForFunction(({expected,table})=>{
    const actual=Array.from(document.querySelectorAll(`${table} tr`)).map(row=>Number(row.querySelector('a[data-item-id]')?.dataset.itemId)).filter(Boolean);
    return JSON.stringify(actual.sort((a,b)=>a-b))===JSON.stringify([...expected].sort((a,b)=>a-b));
  },{expected,table});
}
async function setControl(page,id,value) {
  const control=page.locator(`#${id}`);
  if(!(await control.isVisible())) {
    const disclosures=control.locator('xpath=ancestor::details');
    for(let index=0;index<await disclosures.count();index++) {
      const disclosure=disclosures.nth(index);
      if(!(await disclosure.evaluate(node=>node.open))) await disclosure.locator(':scope > summary').click();
    }
  }
  if(await control.evaluate(node=>node.tagName==='SELECT')) await control.selectOption(String(value));
  else await control.fill(String(value));
}
async function responseFor(route,data) {
  if(new URL(route.request().url()).pathname.endsWith('.gz')) {
    await route.fulfill({status:200,contentType:'application/gzip',body:gzipSync(Buffer.from(JSON.stringify(data)))});
  } else await route.fulfill({json:data});
}

try {
  await waitForServer();
  browser=await chromium.launch({executablePath,headless:true,ignoreDefaultArgs:['--hide-scrollbars']});
  const context=await browser.newContext({viewport:{width:1440,height:1000},acceptDownloads:true});
  const now=Date.now();
  let latest=makeWorkspaceFixture(now-74*60000), latestRequests=0, statusRequests=0, missingData=false;
  for(const item of Object.values(latest.items)) item.iconPath='data/icons/000000000000000000000000.jpg';
  const externalDetails=[]; let inlineFailure=false;
  await context.route('**/data/latest.json*',async route=>{
    latestRequests++;
    if(missingData)return route.fulfill({status:404,body:'not collected'});
    await responseFor(route,latest);
  });
  await context.route('**/data/status.json*',route=>{
    statusRequests++;
    if(missingData)return route.fulfill({status:404,body:'missing'});
    return responseFor(route,{schemaVersion:1,checkedAt:latest.fetchedAt,publishedAt:latest.fetchedAt,
      markets:Object.fromEntries(Object.entries(latest.markets).map(([name,market])=>[name,market.snapshot]))});
  });
  await context.route('**/data/catalog.json*',route=>responseFor(route,{schemaVersion:1,items:latest.items}));
  const chatRequests=[];let busyFailure=false,chatConfigured=true,activationCount=0;
  const browserToken='ai1.controlled-browser-session';
  await context.route('**/assets/research-config.json*',route=>route.fulfill({json:{endpoint:chatEndpoint}}));
  await context.route(chatEndpoint+'/**',async route=>{
    const path=new URL(route.request().url()).pathname;
    if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'Content-Type,Authorization'}});
    if(path==='/health')return route.fulfill({json:{service:'lusus',configured:chatConfigured,model:'lusus-test',backend:hostedChat?'zerogpu':'local',nativeSearch:false}});
    if(path==='/activate'&&hostedChat){activationCount++;return route.fulfill({json:{authenticated:true,token:browserToken}});}
    if(route.request().headers().authorization!==`Bearer ${hostedChat?browserToken:'controlled-private-code'}`)return route.fulfill({status:401,json:{error:{code:'unauthorized',message:hostedChat?'Activate AI to continue.':'Incorrect private access code.'}}});
    if(path==='/session')return route.fulfill({json:{authenticated:true}});
    assert.equal(path,'/chat');chatRequests.push(route.request().postDataJSON());
    if(busyFailure)return route.fulfill({status:429,json:{error:{code:'busy',message:'Lusus is answering another question. No cloud fallback is enabled.'}}});
    await delay(100);
    const request=chatRequests.at(-1),cut=Math.floor(80*(request.fee??.05));
    return route.fulfill({json:{text:'**Watch**: Oily Blackmouth is used for Blackmouth Oil [1]. Check the 10 cheap units before buying. <img src=x onerror=alert(1)>',model:'lusus-local',calculations:[{itemId:6358,name:'Oily Blackmouth',route:request.route,buyCopper:40,targetCopper:80,netCopper:80-cut-40,maxBreakEvenBuyCopper:80-cut,nearAskUnits:10,totalListed:400,sellSnapshot:now}],references:[{title:'ForeverDB item reference',url:'https://foreverdb.net/item/6358',checkedAt:new Date(now).toISOString()}]}});
  });
  await context.route('**/data/history/*',route=>{
    const match=/\/(\d+)\.json(?:\.gz)?$/.exec(new URL(route.request().url()).pathname);
    return match?responseFor(route,makeCollectedHistoryFixture(Number(match[1]),now)):route.fulfill({status:404,body:'unknown item'});
  });
  let simulationHistory=makeSimulationHistoryFixture(now);
  await context.route('**/data/simulation-history.json*',route=>responseFor(route,simulationHistory));
  const tinyPng=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+iWQAAAABJRU5ErkJggg==','base64');
  await context.route('**/data/icons/*',route=>route.fulfill({status:200,contentType:'image/png',body:tinyPng}));
  await context.route('https://auctionhouse.tk.gg/api/m/*/item/*',route=>{
    const url=new URL(route.request().url()),parts=url.pathname.split('/');
    const key=parts[3],itemId=Number(parts.at(-1));externalDetails.push({key,itemId,hours:Number(url.searchParams.get('hours'))});
    if (inlineFailure && itemId===14342) return route.fulfill({status:503,body:'Temporary history outage'});
    const detail=makeDetailFixture(key,itemId,now),market=Object.values(latest.markets).find(market=>market.key===key);
    detail.bookT=market.snapshot;detail.house.snapshot=market.snapshot;
    return responseFor(route,detail);
  });
  const page=await context.newPage(),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.clock.install({time:new Date(now)});

  // Basic tabs stay independent of market downloads and decorative GPU work.
  await page.goto('http://127.0.0.1:8765/#cem');
  await page.waitForTimeout(400);
  assert.equal(latestRequests,0,'Opening a timer tab must not download market data');
  assert.equal(await page.locator('.tabs > [role=tab]').count(),3);
  await page.locator('#tab-arbitrage').click();
  await page.waitForSelector('#arb-rows a[data-item-id]');
  assert.ok(latestRequests>0);
  assert.match(await page.locator('#arb-freshness').textContent(),/1\.4h old/,'Acceptance starts with the reported stale browser snapshot');
  assert.ok(await page.evaluate(()=>document.getAnimations().every(animation=>animation.effect.getTiming().iterations===1 && animation.effect.getTiming().duration<=250)),'Only short, finite tab fades are allowed');
  await page.waitForTimeout(260);
  assert.equal(await page.evaluate(()=>document.getAnimations().filter(animation=>animation.playState==='running').length),0);
  assert.equal(await page.evaluate(()=>getComputedStyle(document.querySelector('main')).backdropFilter),'none');

  // A same-fingerprint refresh must preserve existing rows and the page context.
  await page.evaluate(()=>{window.refreshMarker='same-page';document.querySelector('#arb-rows tr').dataset.qaSentinel='kept';});
  const beforeRequests=latestRequests;
  const refresh=page.waitForResponse(response=>response.url().includes('/data/status.json'));
  await page.clock.fastForward(361000);
  assert.ok((await refresh).ok());
  assert.equal(latestRequests,beforeRequests,'An unchanged publication should not download another full market payload');
  assert.ok(statusRequests>0);
  assert.equal(await page.evaluate(()=>window.refreshMarker),'same-page');
  assert.equal(await page.locator('#arb-rows tr').first().getAttribute('data-qa-sentinel'),'kept','An unchanged snapshot should not rebuild the result table');

  // New published data is recognized immediately on focus, even within five
  // minutes of the prior payload, and replaces stale rows without a reload.
  latest=structuredClone(latest);latest.fetchedAt=new Date(now+60000).toISOString();latest.fingerprint='newly-published-fixture';
  for(const market of Object.values(latest.markets))market.snapshot=now-9*60000;
  const updated=page.waitForResponse(response=>response.url().includes('/data/latest.json'));
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  assert.ok((await updated).ok());
  await page.waitForFunction(()=>!document.querySelector('#arb-rows tr')?.dataset.qaSentinel);
  assert.ok(latestRequests>beforeRequests);
  assert.match(await page.locator('#arb-freshness').textContent(),/m old/,'New publication replaces the 1.4-hour-old snapshot');
  assert.match(await page.locator('#arb-sync-status').textContent(),/Collector check:.*Page check:/);

  // Compact coin presentation retains full accessible amounts.
  await page.locator('#arb-search').fill('Stylish Black Shirt');
  await expectIds(page,[3427]);
  assert.ok(await page.locator('#arb-rows .coin-silver').count()>0);
  assert.ok(await page.locator('#arb-rows .coin-copper').count()>0);
  assert.ok(await page.locator('#arb-rows .money[aria-label]').count()>0);
  assert.ok(!(await page.locator('#arb-rows .money').allTextContents()).some(text=>text.includes('0.6658')),'Prices should use coin units, not decimal gold');
  await setControl(page,'arb-sell-value',1.15);await expectIds(page,[3427]);
  await setControl(page,'arb-sell-value',1.1501);await expectIds(page,[]);
  assert.equal(await page.locator('#arb-profit').inputValue(),'0','Sell floor must not change net-profit filter');
  await setControl(page,'arb-sell-value',0);await expectIds(page,[3427]);
  const edge=await page.evaluate(()=>({width:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,color:getComputedStyle(document.documentElement).scrollbarColor,background:getComputedStyle(document.documentElement).backgroundColor}));
  assert.ok(edge.scroll<=edge.width+1);assert.notEqual(edge.color,'auto');assert.notEqual(edge.background,'rgba(0, 0, 0, 0)','Native page scrollbar must not expose the white browser canvas');

  // Inline history is lazy, stays in this list, and fetches longer ranges only
  // when requested. Changing the interval and reopening reuse cached history.
  assert.equal(externalDetails.length,0,'Collapsed rows must not load item history');
  const listHash=await page.evaluate(()=>location.hash), itemTabsBefore=await page.locator('[data-item-tab]').count();
  const toggle=page.locator('#arb-rows button[data-inline-history="3427"]');
  await toggle.click();
  const inline=page.locator('#arb-inline-opportunities-3427');
  await inline.locator('.arb-chart:not(.arb-sales-chart) svg').waitFor();
  await page.waitForFunction(()=>!document.querySelector('#arb-inline-opportunities-3427 [role="status"]').textContent.includes('Loading'));
  assert.equal(await inline.locator('[data-inline-control="range"]').inputValue(),'24');
  assert.equal(await inline.locator('[data-inline-control="interval"]').inputValue(),'1');
  assert.equal(externalDetails.length,3);assert.ok(externalDetails.every(call=>call.hours===24));
  assert.equal(await page.evaluate(()=>location.hash),listHash);
  assert.equal(await page.locator('[data-item-tab]').count(),itemTabsBefore);
  assert.equal(await inline.locator('.arb-chart:not(.arb-sales-chart) .arb-chart-legend span').count(),3);
  assert.equal(await inline.locator('.arb-sales-chart .arb-chart-legend span').count(),3);
  assert.ok(await inline.locator('.arb-sales-chart svg[aria-label*="Estimated units sold"]').count());
  // Force SVG letterboxing to reproduce the reported pointer/crosshair mismatch.
  // Keep the override across a responsive redraw; SVG nodes can be replaced
  // by ResizeObserver after a layout change.
  await page.addStyleTag({content:'#arb-inline-opportunities-3427 .arb-chart:not(.arb-sales-chart) svg { height:230px; width:100%; }'});
  const hoverSvg=inline.locator('.arb-chart:not(.arb-sales-chart) svg');
  await hoverSvg.click({trial:true});const hoverBox=await hoverSvg.boundingBox();
  const mouseX=hoverBox.x+hoverBox.width*.43,mouseY=hoverBox.y+hoverBox.height*.5;
  await page.mouse.move(mouseX,mouseY);
  await page.waitForFunction(x=>{
    const svg=document.querySelector('#arb-inline-opportunities-3427 .arb-chart:not(.arb-sales-chart) svg'),line=svg?.querySelector('[stroke-dasharray]');
    return line?.getAttribute('visibility')==='visible' && Math.abs(new DOMPoint(Number(line.getAttribute('x1')),0).matrixTransform(svg.getScreenCTM()).x-x)<1;
  },mouseX);
  const actualX=await hoverSvg.evaluate(svg=>{const line=svg.querySelector('[stroke-dasharray]');return new DOMPoint(Number(line.getAttribute('x1')),0).matrixTransform(svg.getScreenCTM()).x;});
  assert.ok(Math.abs(actualX-mouseX)<1,'Hover crosshair must follow the pointer under SVG letterboxing');
  const tip=await inline.locator('.arb-chart:not(.arb-sales-chart) .arb-chart-tooltip').boundingBox();
  assert.ok(Math.abs(tip.x-mouseX)<400,'Tooltip must follow the pointer rather than stick to the right edge');
  await page.mouse.move(hoverBox.x+2,hoverBox.y+2);
  await page.waitForFunction(()=>document.querySelector('#arb-inline-opportunities-3427 .arb-chart-tooltip').hidden);
  await inline.getByRole('button',{name:'7 days',exact:true}).click();
  assert.equal(await inline.locator('[data-inline-control="range"]').inputValue(),'168');
  await page.waitForFunction(()=>document.querySelector('#arb-inline-opportunities-3427 [role="status"]').textContent.includes('Hourly prices') && !document.querySelector('#arb-inline-opportunities-3427 [role="status"]').textContent.includes('Loading'));
  assert.equal(externalDetails.length,6);
  await inline.locator('[data-inline-control="interval"]').selectOption('24');
  assert.match(await inline.locator('[role="status"]').innerText(),/24-hour closing prices/);
  assert.equal(externalDetails.length,6);
  await page.setViewportSize({width:390,height:844});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await page.waitForTimeout(150);
  const chartBox=await inline.locator('.arb-chart').first().boundingBox();assert.ok(chartBox.width<390,'Inline chart must fit the visible mobile table viewport');
  await page.screenshot({path:'.local/inline-history-mobile.png',fullPage:true});
  await page.setViewportSize({width:1440,height:1000});await page.waitForTimeout(150);
  await page.screenshot({path:'.local/inline-history-desktop.png'});
  await toggle.click();assert.equal(await inline.count(),0);
  await toggle.click();await inline.locator('.arb-chart:not(.arb-sales-chart) svg').waitFor();
  await page.waitForFunction(()=>!document.querySelector('#arb-inline-opportunities-3427 [role="status"]').textContent.includes('Loading'));
  assert.equal(externalDetails.length,6,'Reopening should reuse cached history');
  await toggle.click();

  // Order-count filters operate on auctions, not total unit inventory.
  for(const [id,value] of [['arb-profit',0],['arb-roi',0],['arb-volume',0],['arb-buy-orders',0],['arb-sell-orders',0],['arb-max-supply',0]]) await setControl(page,id,value);
  await page.locator('#arb-search').fill('Sparse Orders Test');
  await expectIds(page,[900001]);
  await setControl(page,'arb-buy-orders',3);await expectIds(page,[]);
  await setControl(page,'arb-buy-orders',0);await expectIds(page,[900001]);
  await setControl(page,'arb-sell-orders',201);await expectIds(page,[]);
  await setControl(page,'arb-sell-orders',0);
  await page.locator('#arb-search').fill('No Demand Test');
  await page.locator('#arb-quiet').check();await expectIds(page,[]);

  // Inflated asks are excluded by evidence; legitimate expensive items survive.
  await page.locator('#arb-hide-suspicious').check();
  await page.locator('#arb-search').fill('Inflated 999 Gold Test');await expectIds(page,[]);
  await page.locator('#arb-search').fill('Legitimate Expensive Test');await expectIds(page,[900003]);

  // Joker keeps the inflated market visible and models a chosen resale target.
  await page.locator('[data-preset="joker"]').click();
  await page.locator('#arb-search').fill('Inflated 999 Gold Test');
  await expectIds(page,[900002]);
  assert.equal(await page.locator('#arb-hide-suspicious').isChecked(),false);
  assert.ok(await page.locator('#arb-joker-info').isVisible());
  assert.match(await page.locator('#arb-rows').innerText(),/Ask .*× ref/);
  const fullTarget=await page.locator('#arb-rows td').nth(2).locator('.money').first().getAttribute('aria-label');
  await setControl(page,'arb-joker-target',33.3);
  const discountedTarget=await page.locator('#arb-rows td').nth(2).locator('.money').first().getAttribute('aria-label');
  assert.notEqual(discountedTarget,fullTarget,'Resale target must change visible prices even when the item list is unchanged');
  await page.setViewportSize({width:390,height:844});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await page.screenshot({path:'.local/joker-mobile.png',fullPage:true});
  await page.setViewportSize({width:1440,height:1000});
  await page.screenshot({path:'.local/joker-desktop.png'});
  await page.locator('[data-preset="balanced"]').click();
  await expectIds(page,[]);
  assert.ok(!(await page.locator('#arb-joker-info').isVisible()));
  // Restore the broad controls used by the following market-sort checks.
  await page.locator('[data-preset="wide"]').click();

  // Every market's order sort is tested against different, known order rankings.
  await page.locator('#arb-search').fill('');
  await page.locator('#arb-tab-market').click();
  await page.waitForSelector('#arb-market-rows a[data-item-id]');
  // The 40c quote covers ten near-price units, not the 400 listed overall.
  // Comparisons and optional depth filters work without bulk detail requests.
  await page.locator('#arb-search').fill('Oily Blackmouth');await expectIds(page,[6358],'#arb-market-rows');
  await setControl(page,'arb-sell-value',.0041);await expectIds(page,[],'#arb-market-rows');
  await setControl(page,'arb-sell-value',.004);await expectIds(page,[6358],'#arb-market-rows');
  await setControl(page,'arb-sell-value',0);
  const oily=page.locator('#arb-market-rows tr[data-item="6358"]');
  assert.match(await oily.locator('.arb-gap-badges').innerText(),/A ↓50%/);
  assert.match(await oily.locator('.arb-gap-badges').innerText(),/H ↓42\.9%/);
  const near=oily.locator('[data-depth-market="neutral"]');
  assert.match(await near.innerText(),/10 within \+5%.*thin/);
  assert.match(await oily.innerText(),/400 total listed/);
  const beforeDepthCalls=externalDetails.length;
  await setControl(page,'arb-gap-direction','cheaper');await expectIds(page,[6358],'#arb-market-rows');
  await setControl(page,'arb-gap-direction','higher');await expectIds(page,[],'#arb-market-rows');
  await setControl(page,'arb-gap-direction','any');await setControl(page,'arb-depth-min',20);await expectIds(page,[],'#arb-market-rows');
  assert.equal(externalDetails.length,beforeDepthCalls,'Summary depth filters must not fetch any item books');
  await setControl(page,'arb-depth-min',0);await expectIds(page,[6358],'#arb-market-rows');
  await setControl(page,'arb-depth-percent',10);
  await page.waitForFunction(()=>document.querySelector('[data-depth-item="6358"][data-depth-market="neutral"]')?.textContent.startsWith('≥10'));
  await setControl(page,'arb-depth-min',20);await expectIds(page,[6358],'#arb-market-rows');
  await page.locator('#arb-depth-unchecked').uncheck();await expectIds(page,[],'#arb-market-rows');
  await page.locator('#arb-depth-unchecked').check();await expectIds(page,[6358],'#arb-market-rows');
  await setControl(page,'arb-depth-min',0);
  await near.click();
  await page.waitForFunction(()=>document.querySelector('[data-depth-item="6358"][data-depth-market="neutral"]')?.dataset.exact==='true');
  assert.match(await near.innerText(),/15 within \+10%/);
  const levels=page.locator('#arb-inline-market-6358 .arb-inline-depth-card.market-neutral');
  await levels.locator('summary').click();
  await page.waitForFunction(()=>document.querySelectorAll('#arb-inline-market-6358 .market-neutral .arb-book-levels>div').length===3);
  assert.match(await levels.locator('.arb-book-levels').innerText(),/385 units/);
  await page.locator('#arb-inline-market-6358').getByRole('button',{name:'Close chart'}).click();
  await setControl(page,'arb-depth-min',16);await expectIds(page,[],'#arb-market-rows');
  await setControl(page,'arb-depth-min',0);await setControl(page,'arb-depth-percent',5);await expectIds(page,[6358],'#arb-market-rows');
  await page.screenshot({path:'.local/market-depth-desktop.png'});
  // Real in-site conversations use a controlled backend; no paid/model calls occur.
  assert.equal(await page.evaluate(()=>performance.getEntriesByType('resource').some(entry=>entry.name.includes('item-research.js'))),false);
  await oily.locator('[data-research-id="6358"]').click();
  const research=page.locator('#arb-research-panel');await research.waitFor({state:'visible'});
  await page.waitForFunction(()=>document.querySelector('#arb-research-panel [role="status"]')?.textContent.startsWith('Market context ready'));
  if(hostedChat) {
    assert.ok(await research.getByLabel('Private Lusus access code').isHidden());
    await research.getByRole('button',{name:'Activate AI',exact:true}).click();
    await research.getByText('AI active · ZeroGPU',{exact:true}).waitFor();
    assert.equal(activationCount,1);assert.equal(chatRequests.length,0,'Activation must not generate an AI reply');
  } else {
    await research.getByLabel('Private Lusus access code').fill('wrong');await research.getByRole('button',{name:'Unlock chat'}).click();
    await research.getByText('Incorrect private access code.').waitFor();
    await research.getByLabel('Private Lusus access code').fill('controlled-private-code');await research.getByRole('button',{name:'Unlock chat'}).click();
  }
  await research.getByLabel('Ask Lusus about this item').fill('Does alchemy demand justify this flip?');
  await setControl(page,'arb-route','neutral-alliance');
  await page.waitForFunction(()=>document.querySelector('[aria-label="Prepared research prompt"]')?.value.includes('Blackwater → Alliance'));
  assert.match(await research.getByLabel('Prepared research prompt').inputValue(),/Selected destination AH cut: 5%/);
  await setControl(page,'arb-route','alliance-neutral');
  await page.waitForFunction(()=>document.querySelector('[aria-label="Prepared research prompt"]')?.value.includes('Alliance → Blackwater'));
  const prepared=await research.getByLabel('Prepared research prompt').inputValue();
  assert.match(prepared,/400 total units listed/);assert.match(prepared,/exactly 10 units/);assert.match(prepared,/Use supplied item references/);
  const pageCount=context.pages().length,urlBeforeChat=page.url();
  await research.getByRole('button',{name:'Ask Lusus',exact:true}).click();
  assert.ok(await research.getByRole('button',{name:hostedChat?'Stop waiting':'Stop',exact:true}).isVisible());
  // Reopening a busy item must retain its request and receive its actual reply.
  await research.getByRole('button',{name:'Close item research'}).click();
  await oily.locator('[data-research-id="6358"]').click();
  await research.locator('.arb-chat-assistant').waitFor();
  assert.equal(context.pages().length,pageCount);assert.equal(page.url(),urlBeforeChat);
  assert.equal(chatRequests.length,1);assert.equal(chatRequests[0].itemId,6358);assert.equal(chatRequests[0].messages.length,1);
  assert.match(await research.getByRole('log').innerText(),/Blackmouth Oil/);
  if(hostedChat) {
    assert.ok(await research.getByText('Open the local dashboard ↗').isHidden());
    assert.ok(await research.getByText('AI active · ZeroGPU',{exact:true}).count());
  }
  assert.ok(await research.locator('.arb-chat-calculations').first().evaluate(node=>node.open));
  assert.match(await research.locator('.arb-chat-calculations').first().innerText(),/Max\. zero-margin buy/);
  assert.equal(await research.getByRole('log').locator('img').count(),0,'Model HTML must remain inert text');
  assert.equal(await research.locator('.arb-chat-text a').getAttribute('href'),'https://foreverdb.net/item/6358');
  await research.getByLabel('Ask Lusus about this item').fill('How many units?');
  await research.getByLabel('Ask Lusus about this item').press('Enter');
  await page.waitForFunction(()=>document.querySelectorAll('.arb-chat-assistant').length===2);
  assert.equal(chatRequests[1].messages.length,3);assert.equal(chatRequests[1].messages[1].role,'assistant');
  busyFailure=true;await research.getByLabel('Ask Lusus about this item').fill('What if the price falls?');
  await research.getByRole('button',{name:'Ask Lusus',exact:true}).click();
  await research.getByRole('alert').waitFor();assert.match(await research.getByRole('alert').innerText(),/Lusus is answering another question/);
  assert.equal(await research.locator('.arb-chat-assistant').count(),2,'Quota error cannot produce an invented assistant reply');
  assert.equal(await research.getByLabel('Ask Lusus about this item').inputValue(),'What if the price falls?');busyFailure=false;
  await research.getByLabel('Ask Lusus about this item').fill('Does alchemy demand justify this flip?');
  await research.locator('.arb-research-preview summary').click();
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async()=>{throw new Error('Clipboard denied for acceptance check');}}}));
  await research.getByRole('button',{name:'Copy item briefing'}).click();
  assert.match(await research.locator('[role="status"]').first().innerText(),/Select and copy/);
  await page.evaluate(()=>{delete navigator.clipboard;document.querySelector('.arb-research-preview').open=false;});
  await page.screenshot({path:'.local/research-desktop.png'});
  await page.setViewportSize({width:390,height:844});
  assert.ok((await research.boundingBox()).width<=390);await page.screenshot({path:'.local/research-mobile.png'});
  await research.getByLabel('Ask Lusus about this item').press('Escape');assert.equal(await research.isVisible(),false);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Comparison and depth controls must wrap on mobile');
  await page.screenshot({path:'.local/market-depth-mobile.png',fullPage:true});
  await page.setViewportSize({width:1440,height:1000});
  await page.locator('#arb-search').fill('');
  await setControl(page,'arb-gap-sort','alliance-discount');
  await page.waitForTimeout(150);
  const gapOrder=await ids(page,'#arb-market-rows');
  const gapValue=id=>{const ask=name=>latest.markets[name].rows.find(row=>row[0]===id)[1+FIELDS.indexOf('ask')];return ask('neutral')/ask('alliance')-1;};
  assert.ok(gapOrder.every((id,i)=>!i||gapValue(id)>=gapValue(gapOrder[i-1])),'Discount ranking must compare numeric faction-relative gaps');
  await setControl(page,'arb-gap-sort','column');
  for(const market of ['alliance','horde','neutral']) {
    await page.locator(`[data-market-sort="${market}-orders"]`).click();
    await page.waitForTimeout(100);
    const visible=await ids(page,'#arb-market-rows');
    const byId=new Map(latest.markets[market].rows.map(row=>[row[0],row[1+FIELDS.indexOf('listings')]]));
    const orders=visible.map(id=>byId.get(id));
    assert.ok(orders.length>=5);
    assert.ok(orders.every((value,index)=>index===0||value<=orders[index-1])||orders.every((value,index)=>index===0||value>=orders[index-1]),`${market} order sort must be numeric for that market`);
  }

  // Keyboard selection must open the chosen suggestion, not always the first.
  await page.locator('#arb-search').fill('Test');
  await page.waitForFunction(()=>document.querySelectorAll('#arb-search-results [role=option]').length>=2);
  const firstSuggestion=await page.locator('#arb-search-results [role=option]').first().getAttribute('href');
  await page.locator('#arb-search').press('ArrowDown');
  await page.locator('#arb-search').press('ArrowDown');
  const chosenSuggestion=await page.locator('#arb-search-results [aria-selected="true"]').getAttribute('href');
  assert.notEqual(chosenSuggestion,firstSuggestion);
  await page.locator('#arb-search').press('Enter');
  await page.waitForURL(url=>url.hash===chosenSuggestion);
  const selectedItemUrl=page.url();
  await page.locator('#arb-search').fill('');
  await page.waitForTimeout(150);
  await page.locator('#arb-search').press('Enter');
  await page.waitForTimeout(100);
  assert.equal(page.url(),selectedItemUrl,'Submitting an empty search must not reopen a stale result');
  await page.locator('#arb-tab-market').click();
  await page.waitForSelector('#arb-market-rows a[data-item-id="3427"]');

  // All markets supports the same keyboard disclosure, with local-history
  // fallback and an explicit retry when provider history temporarily fails.
  await page.locator('#arb-market-rows button[data-inline-history="3427"]').press('Enter');
  const marketInline=page.locator('#arb-inline-market-3427');await marketInline.locator('.arb-chart:not(.arb-sales-chart) svg').waitFor();
  await marketInline.getByRole('button',{name:'Close chart'}).click();assert.equal(await marketInline.count(),0);
  inlineFailure=true;
  await page.locator('#arb-market-rows button[data-inline-history="14342"]').click();
  const fallback=page.locator('#arb-inline-market-14342');
  await page.waitForFunction(()=>document.querySelector('#arb-inline-market-14342 [role="status"]')?.textContent.includes('3 history source(s) unavailable'));
  assert.equal(await fallback.locator('.arb-chart:not(.arb-sales-chart) .arb-chart-legend span').count(),3);
  assert.ok(await fallback.locator('svg path').count()>0,'Collected history must remain visible during a provider outage');
  inlineFailure=false;
  await fallback.getByRole('button',{name:'Retry history'}).click();
  await page.waitForFunction(()=>{const text=document.querySelector('#arb-inline-market-14342 [role="status"]')?.textContent;return text && !text.includes('Loading') && !text.includes('unavailable');});
  await fallback.getByRole('button',{name:'Close chart'}).click();

  // Real item links create routable, persistent internal tabs and all-market charts.
  const shirt=page.locator('#arb-market-rows a[data-item-id="3427"]').first();
  assert.match(await shirt.getAttribute('href'),/#arbitrage\/item\/3427$/);
  await shirt.click();
  await page.waitForSelector('#arb-view-item:not([hidden])');
  await page.waitForSelector('#arb-item-chart svg, #arb-item-chart canvas');
  assert.match(await page.locator('#arb-item-title').textContent(),/Stylish Black Shirt/);
  await page.locator('#arb-item-research-action button').click();
  await page.waitForFunction(()=>document.querySelector('#arb-research-panel h3')?.textContent==='Stylish Black Shirt');
  assert.equal(await page.locator('#arb-research-panel [data-research-item]').count(),2);
  assert.equal(await page.locator('#arb-research-panel .arb-chat-assistant').count(),0,'Each item has its own conversation');
  await page.locator('#arb-research-panel [data-research-item="6358"]').click();
  assert.equal(await page.locator('#arb-research-panel .arb-chat-assistant').count(),2);
  assert.equal(await page.locator('#arb-research-panel').getByLabel('Ask Lusus about this item').inputValue(),'Does alchemy demand justify this flip?');
  await page.getByRole('button',{name:'Close item research'}).click();
  await page.locator('#arb-research-action button').click();
  await page.waitForFunction(()=>document.querySelector('#arb-research-panel h3')?.textContent==='Market advice');
  await page.locator('#arb-research-panel').getByLabel('Ask Lusus about this item').fill('What opportunities stand out in the latest snapshot?');
  await page.locator('#arb-research-panel').getByRole('button',{name:'Ask Lusus',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('#arb-research-panel .arb-chat-assistant'));
  assert.equal(chatRequests.at(-1).scope,'market');assert.equal(chatRequests.at(-1).itemId,null);
  assert.match(chatRequests.at(-1).briefing,/Browser snapshot:/);assert.equal(JSON.parse(chatRequests.at(-1).briefing).itemId,0);
  const oldRoute=chatRequests.at(-1).route;
  const reverse=oldRoute==='alliance-neutral'?'neutral-alliance':'alliance-neutral';
  const nextQuestion=reverse==='neutral-alliance'?'blackkwater to alliance route?':'alliance to blackwater route?';
  await research.getByLabel('Ask Lusus about this item').fill(nextQuestion);
  await research.getByRole('button',{name:'Ask Lusus',exact:true}).click();
  await page.waitForFunction(()=>document.querySelectorAll('#arb-research-panel .arb-chat-assistant').length===2);
  assert.equal(chatRequests.at(-1).route,reverse);
  assert.equal(chatRequests.at(-1).messages.length,1,'Reversing a route must not submit the old analysis');
  assert.equal(chatRequests.at(-1).fee,reverse==='neutral-alliance'?.05:.15);
  assert.equal(await page.locator('#arb-route').inputValue(),reverse);
  await page.getByRole('button',{name:'Close item research'}).click();
  assert.ok(await page.locator('a[data-item-tab="3427"]').count()>0);
  for(const market of ['alliance','horde','neutral']) assert.ok(await page.locator(`#arb-view-item [data-market="${market}"]`).count()>0);
  assert.ok(await page.locator('#arb-search').isVisible());
  await page.screenshot({path:'.local/item-desktop.png',fullPage:true});
  await page.setViewportSize({width:390,height:844});
  await page.waitForTimeout(180);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Item view must fit mobile width');
  await page.screenshot({path:'.local/item-mobile.png',fullPage:true});
  await page.setViewportSize({width:1440,height:1000});
  await page.locator('#arb-search').fill('Mooncloth');
  await page.waitForFunction(()=>document.getElementById('arb-search-results').textContent.includes('Mooncloth'));
  await page.keyboard.press('Enter');
  await page.waitForURL('**/#arbitrage/item/14342');
  assert.ok(await page.locator('a[data-item-tab="3427"]').count()>0);
  assert.ok(await page.locator('a[data-item-tab="14342"]').count()>0);
  await page.reload();
  await page.waitForSelector('#arb-view-item:not([hidden])');
  assert.match(await page.locator('#arb-item-title').textContent(),/Mooncloth/);
  assert.ok(await page.locator('a[data-item-tab="3427"]').count()>0,'Open item tabs should survive reload');
  const restoredChat=await context.newPage();
  await restoredChat.goto('http://127.0.0.1:8765/#arbitrage/item/6358');
  await restoredChat.locator('#arb-item-research-action button').click();
  await restoredChat.waitForFunction(()=>document.querySelectorAll('#arb-research-panel .arb-chat-assistant').length===2);
  assert.equal(await restoredChat.locator('#arb-research-panel .arb-chat-assistant').count(),2,'Real conversations must survive reload');
  if(hostedChat) {
    const restoredPanel=restoredChat.locator('#arb-research-panel');
    await restoredPanel.getByText('AI active · ZeroGPU',{exact:true}).waitFor();
    assert.equal(activationCount,1,'A new tab must restore activation without another click');
    await restoredPanel.locator('.arb-chat-connection > summary').click();
    await restoredPanel.getByRole('button',{name:'Deactivate AI',exact:true}).click();
    assert.equal(await restoredChat.evaluate(()=>localStorage.getItem('forever-lusus-browser-session-v1')),null);
    assert.ok(await restoredPanel.getByRole('button',{name:'Ask Lusus',exact:true}).isDisabled());
    await restoredPanel.getByRole('button',{name:'Activate AI',exact:true}).click();
    await restoredPanel.getByText('AI active · ZeroGPU',{exact:true}).waitFor();
    assert.equal(activationCount,2);
  }
  await restoredChat.close();
  await page.locator('[data-close-item="14342"]').click();
  assert.equal(await page.locator('a[data-item-tab="14342"]').count(),0);
  await page.locator('a[data-item-tab="3427"]').click();
  await page.locator('#arb-tab-market').click();
  await page.goBack();
  await page.waitForURL('**/#arbitrage/item/3427');

  // Direct opening works without prior browsing, and search is still present.
  const direct=await context.newPage();
  direct.on('pageerror',error=>errors.push(error.message));
  await direct.goto('http://127.0.0.1:8765/#arbitrage/item/3427');
  await direct.waitForSelector('#arb-view-item:not([hidden])');
  assert.match(await direct.locator('#arb-item-title').textContent(),/Stylish Black Shirt/);
  assert.ok(await direct.locator('#arb-search').isVisible());
  await direct.close();

  // Worker simulation uses starting cash, deposit/fee assumptions, and delayed sales.
  await page.locator('#arb-tab-simulation').click();
  assert.deepEqual(await page.locator('#sim-form :invalid').evaluateAll(controls=>controls.map(control=>({id:control.id,message:control.validationMessage}))),[],'Simulation defaults must satisfy native input validation');
  for(const [id,value] of [['sim-start-gold',25],['sim-hours',6],['sim-wait-hours',1],['sim-duration',2],['sim-market-share',25],['sim-max-item',5]]) await setControl(page,id,value);
  await setControl(page,'sim-route','alliance-neutral');
  const modes=await page.locator('#sim-mode option').evaluateAll(options=>options.map(option=>option.value));
  if(modes.includes('expected')) await setControl(page,'sim-mode','expected');
  assert.deepEqual(await page.locator('#sim-form :invalid').evaluateAll(controls=>controls.map(control=>({id:control.id,message:control.validationMessage}))),[],'Valid scenario values must submit without a native step mismatch');
  await page.locator('#sim-run').click();
  await page.waitForSelector('#sim-ledger tr[data-operation]');
  const operations=await page.locator('#sim-ledger tr[data-operation]').evaluateAll(rows=>rows.map(row=>({type:row.dataset.operation,hour:Number(row.dataset.hour)})));
  assert.ok(operations.some(operation=>operation.type==='buy'));
  const sales=operations.filter(operation=>['sale','settle'].includes(operation.type));
  assert.ok(sales.length>0,'A liquid acceptance fixture should produce delayed sale/settlement operations');
  assert.ok(sales.every(operation=>operation.hour>=1),'Sale proceeds cannot be reinvested in the purchase hour');
  await page.waitForFunction(()=>Array.from(document.querySelector('#sim-saved-runs').options).some(option=>option.value));
  const savedId=await page.locator('#sim-saved-runs').inputValue();
  assert.ok(savedId,'A completed simulation should be selected in saved runs');
  assert.ok((await page.locator('#sim-results').textContent()).trim().length>0);
  await page.screenshot({path:'.local/simulation-desktop.png',fullPage:true});
  await page.setViewportSize({width:390,height:844});
  await page.waitForTimeout(180);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Simulation view must fit mobile width');
  await page.screenshot({path:'.local/simulation-mobile.png',fullPage:true});
  await page.setViewportSize({width:1440,height:1000});
  await page.reload();
  await page.waitForFunction(id=>Array.from(document.querySelector('#sim-saved-runs').options).some(option=>option.value===id),savedId);
  await page.locator('#sim-saved-runs').selectOption(savedId);
  await page.waitForSelector('#sim-ledger tr[data-operation]');
  page.once('dialog',dialog=>dialog.accept());
  await page.locator('#sim-delete').click();
  await page.waitForFunction(id=>!Array.from(document.querySelector('#sim-saved-runs').options).some(option=>option.value===id),savedId);
  await setControl(page,'sim-max-item',1);
  assert.match(await page.locator('#sim-status').textContent(),/Settings changed/);
  await page.locator('#sim-run').click();
  await page.waitForFunction(()=>document.querySelector('.sim-run-summary')?.textContent.startsWith('This run: 1 max.'));
  assert.ok(await page.locator('#sim-results').getByText(/Purchase limits encountered/).isVisible());
  // A failed replay must clear old numbers instead of making them look like
  // the outcome of the newly edited inputs.
  simulationHistory=makeSimulationHistoryFixture(now);
  for(const item of Object.values(simulationHistory.byItem)) for(const market of Object.values(item.markets)) {
    market.points=[market.points[0],market.points[7]];
  }
  await setControl(page,'sim-data-mode','replay');
  await page.locator('#sim-run').click();
  await page.waitForFunction(()=>document.querySelector('#sim-status').textContent.includes('two consecutive'));
  assert.equal(await page.locator('.sim-result-card').count(),0,'Failed replay must not leave previous totals visible');
  assert.equal(await page.locator('#sim-ledger tr[data-operation]').count(),0);
  await setControl(page,'sim-data-mode','snapshot');
  await setControl(page,'sim-start-gold',50);
  await setControl(page,'sim-market-share',25);
  await page.locator('#sim-run').click();
  await page.waitForFunction(()=>document.querySelector('.sim-run-summary')?.textContent.includes('starting capital 50g'));
  await page.waitForFunction(()=>document.querySelector('#sim-status').textContent.includes('completed'));
  assert.ok(await page.locator('#sim-ledger tr[data-operation]').count()>0);
  await setControl(page,'sim-market-share',0);
  await page.locator('#sim-run').click();
  await page.waitForFunction(()=>document.querySelector('#sim-status').textContent.includes('completed'));
  assert.equal(await page.locator('#sim-ledger tr[data-operation]').count(),0,'Zero demand must produce a different worker result with no trades');
  await setControl(page,'sim-market-share',25);
  await page.locator('#sim-run').click();
  await page.waitForFunction(()=>document.querySelector('#sim-status').textContent.includes('completed'));
  assert.ok(await page.locator('#sim-ledger tr[data-operation]').count()>0,'Restoring demand must restore actual trade operations');

  // Desktop/mobile layout and original timer navigation remain usable.
  await page.locator('#arb-tab-opportunities').click();await page.locator('#arb-search').fill('');
  await page.waitForSelector('#arb-rows a[data-item-id]');
  await page.screenshot({path:'.local/arbitrage-desktop.png'});
  await page.setViewportSize({width:390,height:844});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'The page must not overflow the mobile viewport');
  await page.screenshot({path:'.local/arbitrage-mobile.png',fullPage:true});
  await page.locator('#tab-arbitrage').focus();await page.keyboard.press('ArrowLeft');
  assert.equal(await page.locator('.panel.active').getAttribute('id'),'panel-ballin');
  await page.locator('#tab-cem').click();assert.equal(await page.locator('.panel.active').getAttribute('id'),'panel-cem');

  if(hostedChat) {
    const callsBeforeRecovery=chatRequests.length;
    await page.evaluate(()=>localStorage.setItem('forever-lusus-browser-session-v1','expired-browser-session'));
    await page.goto('http://127.0.0.1:8765/?test=expired#arbitrage/item/6358');
    await page.locator('#arb-item-research-action button').click();
    const recovery=page.locator('#arb-research-panel');
    await recovery.getByRole('button',{name:'Activate AI',exact:true}).waitFor();
    await page.waitForFunction(()=>localStorage.getItem('forever-lusus-browser-session-v1')===null);
    assert.ok(await recovery.getByRole('button',{name:'Ask Lusus',exact:true}).isDisabled());
    await recovery.getByRole('button',{name:'Activate AI',exact:true}).click();
    await recovery.getByText('AI active · ZeroGPU',{exact:true}).waitFor();
    assert.equal(chatRequests.length,callsBeforeRecovery,'Restoring activation must not generate a reply');
  }

  // Unavailable hosting is an explicit setup state; the UI cannot fake a reply.
  chatConfigured=false;const callsBeforeSetup=chatRequests.length;
  await page.goto('http://127.0.0.1:8765/?test=setup#arbitrage/item/6358');
  await page.locator('#arb-item-research-action button').click();
  await page.getByText('Lusus is not ready yet.',{exact:false}).waitFor();
  assert.ok(await page.getByRole('button',{name:'Ask Lusus',exact:true}).isDisabled());
  assert.equal(chatRequests.length,callsBeforeSetup);
  await page.getByRole('button',{name:'Close item research'}).click();

  // Initial collection failure remains explicit rather than inventing prices.
  missingData=true;
  await page.goto('http://127.0.0.1:8765/?test=missing#arbitrage');
  await page.waitForFunction(()=>/unavailable|first snapshot|not published|could not|failed/i.test(document.getElementById('arb-status').textContent));
  assert.equal(await page.locator('#arb-rows a[data-item-id]').count(),0);
  assert.deepEqual(errors,[]);
  console.log('Browser checks passed: lazy loading, refresh, independent sell-price/profit filters, market sorts/depth, outlier handling, item tabs/history, authenticated in-site Lusus conversations/follow-ups/persistence, quota/setup errors, mobile layout, simulation and timers.');
} catch(error) {
  const page=browser?.contexts()[0]?.pages()[0];
  if(page) {
    console.error(await page.evaluate(()=>({url:location.href,status:document.getElementById('arb-status')?.textContent,view:document.querySelector('#panel-arbitrage [id^=arb-view-]:not([hidden])')?.id})));
    await page.screenshot({path:'.local/browser-error.png'}).catch(()=>{});
  }
  throw error;
} finally {
  if(browser)await browser.close();server.kill();
}
