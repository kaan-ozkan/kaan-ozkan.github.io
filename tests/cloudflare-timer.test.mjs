import test from 'node:test';
import assert from 'node:assert/strict';
import worker, {refreshDue, checkAndDispatch} from '../ops/cloudflare-auction-timer/worker.js';
const NOW=Date.UTC(2026,11,15,16);
const env={GITHUB_TOKEN:'test-only-credential'};
const status=age=>({schemaVersion:1,checkedAt:new Date(NOW-age*60000).toISOString(),publishedAt:new Date(NOW).toISOString()});
const json=value=>new Response(JSON.stringify(value),{headers:{'Content-Type':'application/json'}});

test('external clock uses actual check time and the hourly boundary',()=>{
  assert.equal(refreshDue(status(58.99),NOW).due,false);
  assert.equal(refreshDue(status(59),NOW).due,true);
  assert.equal(refreshDue(status(60),NOW).due,true);
  assert.equal(refreshDue(status(120),NOW).due,true,'Recent UI redeploy cannot conceal old collection');
  for(const value of [null,{},status(-60),{schemaVersion:1,checkedAt:123}]) assert.equal(refreshDue(value,NOW).due,true);
});
test('fresh status does not dispatch or expose credential to the public site',async()=>{
  const calls=[];
  const result=await checkAndDispatch(env,async(url,options)=>{calls.push({url,options});return json(status(20));},NOW);
  assert.equal(result.action,'skipped');assert.equal(calls.length,1);
  assert.equal(calls[0].options.headers.Authorization,undefined);
});
test('overdue status dispatches the main timer with correct scope and no redirects',async()=>{
  const calls=[];
  const result=await checkAndDispatch(env,async(url,options)=>{
    calls.push({url,options});return calls.length===1?json(status(75)):new Response(null,{status:204});
  },NOW);
  assert.equal(result.action,'dispatched');assert.equal(calls.length,2);
  assert.equal(calls[1].url,'https://api.github.com/repos/kaan-ozkan/kaan-ozkan.github.io/actions/workflows/auction-timer.yml/dispatches');
  assert.deepEqual(JSON.parse(calls[1].options.body),{ref:'main',inputs:{force:'false'}});
  assert.equal(calls[1].options.headers.Authorization,'Bearer test-only-credential');
  assert.equal(calls[1].options.redirect,'manual');
  assert.ok(!JSON.stringify(result).includes(env.GITHUB_TOKEN));
});
test('missing or unavailable status asks Actions to recover',async()=>{
  for(const failure of ['404','invalid','network']) {
    let count=0;
    const result=await checkAndDispatch(env,async()=>{
      if(++count>1)return new Response(null,{status:204});
      if(failure==='network')throw new Error('offline');
      return failure==='404'?new Response(null,{status:404}):new Response('invalid JSON');
    },NOW);
    assert.equal(result.action,'dispatched');
  }
});
test('short-lived verification tests dispatch without forcing collection or inventing stale data',async()=>{
  let count=0, body;
  const result=await checkAndDispatch({...env,VERIFY_UNTIL:new Date(NOW+60000).toISOString()},async(url,options)=>{
    if(++count===1)return json(status(5));
    body=JSON.parse(options.body);return new Response(null,{status:204});
  },NOW);
  assert.equal(result.action,'dispatched');assert.equal(result.due,false);assert.equal(result.verification,true);
  assert.equal(body.inputs.force,'false');
  const expired=await checkAndDispatch({...env,VERIFY_UNTIL:new Date(NOW-60000).toISOString()},async()=>json(status(5)),NOW);
  assert.equal(expired.action,'skipped');
});
test('dispatch denial is a visible failure and does not print tokens',async()=>{
  let count=0;
  await assert.rejects(checkAndDispatch(env,async()=>++count===1?json(status(75)):new Response('private response',{status:403}),NOW),error=>{
    assert.match(error.message,/HTTP 403/);assert.ok(!error.message.includes(env.GITHUB_TOKEN));return true;
  });
  await assert.rejects(checkAndDispatch({},()=>{throw new Error('Unexpected network');},NOW),/not configured/);
});
test('public health endpoint cannot be used to trigger jobs',async()=>{
  assert.equal((await worker.fetch(new Request('https://clock.example/run',{method:'POST'}),env)).status,404);
  assert.equal((await worker.fetch(new Request('https://clock.example/health'),{})).status,503);
  const response=await worker.fetch(new Request('https://clock.example/health'),env);
  assert.equal(response.status,200);assert.ok(!(await response.text()).includes(env.GITHUB_TOKEN));
});
