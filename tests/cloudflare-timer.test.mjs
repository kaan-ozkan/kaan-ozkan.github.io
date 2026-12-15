import test from 'node:test';
import assert from 'node:assert/strict';
import worker, {refreshDue, checkAndDispatch, providerVersions} from '../ops/cloudflare-auction-timer/worker.js';
const NOW=Date.UTC(2026,11,15,16);
const env={GITHUB_TOKEN:'test-only-credential'};
const versions={alliance:NOW-3600000,horde:NOW-3600000,neutral:NOW-3600000};
const keys={alliance:'eu-2-111',horde:'eu-2-114',neutral:'eu-2-117'};
const status=age=>({schemaVersion:1,checkedAt:new Date(NOW-age*60000).toISOString(),publishedAt:new Date(NOW).toISOString(),markets:{...versions}});
const index=(values=versions)=>({houses:Object.entries(values).map(([name,snapshot])=>({key:keys[name],snapshot}))});
const json=value=>new Response(JSON.stringify(value),{headers:{'Content-Type':'application/json'}});
function mock({published=status(20),provider=index(),runs=[],dispatchStatus=204}={}) {
  const calls=[];
  return {calls,fetcher:async(url,options)=>{
    calls.push({url,options});
    if(url.includes('github.io/data/status')) {
      if(published==='network')throw new Error('offline');
      return published==='invalid'?new Response('invalid JSON'):json(published);
    }
    if(url.includes('auctionhouse.tk.gg')) {
      if(provider==='network')throw new Error('offline');
      return json(provider);
    }
    if(url.includes('/runs?'))return json({workflow_runs:runs});
    if(url.endsWith('/dispatches'))return new Response(null,{status:dispatchStatus});
    throw new Error(`Unexpected URL: ${url}`);
  }};
}

test('external clock retains the hourly recovery guard when metadata is unavailable',()=>{
  assert.equal(refreshDue(status(58.99),NOW).due,false);
  for(const age of [59,60,120])assert.equal(refreshDue(status(age),NOW).due,true);
  for(const value of [null,{},status(-60),{schemaVersion:1,checkedAt:123}])assert.equal(refreshDue(value,NOW).due,true);
});

test('provider index validates all three exact markets and safe timestamps',()=>{
  assert.deepEqual(providerVersions(index(),NOW),versions);
  for(const value of [null,{},index({alliance:NOW}),{houses:[...index().houses,index().houses[0]]},
    index({...versions,neutral:NOW+600000}),index({...versions,alliance:NaN}),
    {houses:index().houses.map(house=>({...house,key:house.key.replace('eu','us')}))}]) {
    assert.equal(providerVersions(value,NOW),null);
  }
});

test('new snapshot bypasses elapsed hour while equal versions never request another full collection',async()=>{
  const updated={...versions,alliance:NOW};
  assert.equal(refreshDue(status(10),NOW,updated).due,true);
  assert.equal(refreshDue(status(120),NOW,versions).due,false);
  const same=mock({published:status(120)});
  assert.equal((await checkAndDispatch(env,same.fetcher,NOW)).action,'skipped');
  assert.equal(same.calls.length,2);
});

test('fresh status does not dispatch or expose credentials to either public source',async()=>{
  const {calls,fetcher}=mock();
  const result=await checkAndDispatch(env,fetcher,NOW);
  assert.equal(result.action,'skipped');assert.equal(calls.length,2);
  for(const call of calls)assert.equal(call.options.headers?.Authorization,undefined);
});

test('new provider version dispatches collection directly without another timer hop',async()=>{
  const {calls,fetcher}=mock({provider:index({...versions,neutral:NOW})});
  const result=await checkAndDispatch(env,fetcher,NOW);
  assert.equal(result.action,'dispatched');assert.equal(calls.length,4);
  assert.match(calls[2].url,/auction-house.yml\/runs\?branch=main/);
  assert.equal(calls[3].url,'https://api.github.com/repos/kaan-ozkan/kaan-ozkan.github.io/actions/workflows/auction-house.yml/dispatches');
  assert.deepEqual(JSON.parse(calls[3].options.body),{ref:'main'});
  for(const call of calls.slice(2)) {
    assert.equal(call.options.headers.Authorization,'Bearer test-only-credential');
    assert.equal(call.options.redirect,'manual');
  }
  assert.ok(!JSON.stringify(result).includes(env.GITHUB_TOKEN));
});

test('active collection and deployment suppress duplicate minute ticks',async()=>{
  for(const state of ['queued','in_progress','pending','waiting','requested']) {
    const {calls,fetcher}=mock({provider:index({...versions,neutral:NOW}),runs:[{head_branch:'main',status:state}]});
    assert.equal((await checkAndDispatch(env,fetcher,NOW)).action,'skipped');
    assert.equal(calls.length,3);
  }
});

test('metadata outages use hourly recovery, without increasing full-feed polling',async()=>{
  for(const provider of [null,{},'network']) {
    const fresh=mock({provider});
    assert.equal((await checkAndDispatch(env,fresh.fetcher,NOW)).action,'skipped');
    const overdue=mock({provider,published:status(75)});
    assert.equal((await checkAndDispatch(env,overdue.fetcher,NOW)).action,'dispatched');
  }
});

test('missing or unavailable publication status recovers from provider metadata',async()=>{
  for(const published of [null,'invalid','network']) {
    const {fetcher}=mock({published});
    assert.equal((await checkAndDispatch(env,fetcher,NOW)).action,'dispatched');
  }
});

test('temporary verification exercises dispatch while collector still deduplicates source versions',async()=>{
  const active=mock();
  const result=await checkAndDispatch({...env,VERIFY_UNTIL:new Date(NOW+60000).toISOString()},active.fetcher,NOW);
  assert.equal(result.action,'dispatched');assert.equal(result.due,false);assert.equal(result.verification,true);
  const expired=mock();
  assert.equal((await checkAndDispatch({...env,VERIFY_UNTIL:new Date(NOW-60000).toISOString()},expired.fetcher,NOW)).action,'skipped');
});

test('dispatch denial is visible and never prints credentials',async()=>{
  const {fetcher}=mock({published:status(75),provider:null,dispatchStatus:403});
  await assert.rejects(checkAndDispatch(env,fetcher,NOW),error=>{
    assert.match(error.message,/HTTP 403/);assert.ok(!error.message.includes(env.GITHUB_TOKEN));return true;
  });
  await assert.rejects(checkAndDispatch({},()=>{throw new Error('Unexpected network');},NOW),/not configured/);
});

test('public health endpoint is read-only and reports minute detection',async()=>{
  assert.equal((await worker.fetch(new Request('https://clock.example/run',{method:'POST'}),env)).status,404);
  assert.equal((await worker.fetch(new Request('https://clock.example/health'),{})).status,503);
  const response=await worker.fetch(new Request('https://clock.example/health'),env);
  const body=await response.json();
  assert.equal(response.status,200);assert.equal(body.intervalMinutes,1);
  assert.equal(body.collectionMode,'new-provider-snapshot');assert.ok(!JSON.stringify(body).includes(env.GITHUB_TOKEN));
});
