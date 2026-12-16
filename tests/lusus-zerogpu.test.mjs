import test from 'node:test';
import assert from 'node:assert/strict';
import worker,{authorized,callSpace,completed,spaceOrigin,browserSession,validBrowserSession} from '../ops/lusus-zerogpu/worker.js';

const endpoint='https://forever-lusus.kozkan5624.workers.dev';
const origin='https://kaan-ozkan.github.io';
const code='test-code',hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(code))),x=>x.toString(16).padStart(2,'0')).join('');
const env={CHAT_ACCESS_SHA256:hash,HF_SPACE_URL:'https://test-lusus.hf.space',HF_TOKEN:'test-hf-secret',LUSUS_BACKEND_TOKEN:'test-backend-secret',LUSUS_ENABLED:'1'};
const payload={scope:'market',route:'neutral-alliance',briefing:'{}',messages:[{role:'user',text:'Candidates?'}]};
const request=(path,body={},extra={})=>new Request(endpoint+path,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',Authorization:'Bearer '+code,...extra},body:JSON.stringify(body)});

test('unconfigured and disabled health never touch providers or local GPU',async()=>{
 const result=await worker.fetch(new Request(endpoint+'/health'),{});assert.equal(result.status,200);
 const data=await result.json();assert.equal(data.configured,false);assert.equal(data.backend,'zerogpu');assert.equal(data.local,false);
 const blocked=await worker.fetch(request('/chat',payload),{...env,LUSUS_ENABLED:'0'});assert.equal(blocked.status,503);
});
test('private code and pinned site are required before any hosted call',async()=>{
 assert.equal(await authorized(request('/session'),env),true);
 assert.equal(await authorized(request('/session',{}, {Authorization:'Bearer wrong'}),env),false);
 assert.equal((await worker.fetch(request('/chat',payload,{Origin:'https://evil.example'}),env)).status,403);
 assert.equal((await worker.fetch(request('/chat',payload,{Authorization:'Bearer wrong'}),env)).status,401);
 assert.equal((await worker.fetch(request('/session'),env)).status,200);
 assert.equal((await worker.fetch(request('/chat',{...payload,model:'paid'}),env)).status,400);
});
test('Gradio queue and complete event are parsed without browser credential leakage',async()=>{
 const calls=[];
 const fetcher=async(url,options)=>{calls.push({url,options});return calls.length===1?Response.json({event_id:'abc123'}):new Response('event: heartbeat\ndata: null\n\nevent: complete\ndata: [{"text":"Current route", "_status":200}]\n\n');};
 const result=await callSpace(env,payload,fetcher);assert.equal(result.text,'Current route');assert.equal(calls.length,2);
 assert.equal(calls[0].options.headers.Authorization,'Bearer test-hf-secret');
 assert.deepEqual(JSON.parse(calls[0].options.body).data,['test-backend-secret',JSON.stringify(payload)]);
 assert.ok(calls.every(call=>call.url.startsWith(env.HF_SPACE_URL+'/gradio_api/call/chat')));
});
test('provider errors or incomplete streams do not fabricate replies or fall back',async()=>{
 for(const data of ['event: error\ndata: "quota"\n\n','event: heartbeat\ndata: null\n\n','event: complete\ndata: [null]\n\n'])await assert.rejects(()=>completed(new Response(data).body));
 let calls=0;await assert.rejects(()=>callSpace(env,payload,async()=>{calls++;return new Response('quota',{status:429});}));assert.equal(calls,1);
 for(const url of ['http://test.hf.space','https://evil.example','https://test.hf.space/chat','https://secret@test.hf.space'])assert.throws(()=>spaceOrigin(url));
});
test('hosted stop is honest about a request possibly continuing remotely',async()=>{
 const result=await worker.fetch(request('/cancel'),env);assert.equal((await result.json()).cancelled,false);
});

test('redirects are rejected with no credential forwarding using the supported Worker mode',async()=>{
 const calls=[];
 await assert.rejects(()=>callSpace(env,payload,async(url,options)=>{calls.push({url,options});return new Response(null,{status:302,headers:{Location:'https://evil.example'}});}),error=>error.stage==='queue_http_302');
 assert.equal(calls.length,1);assert.equal(calls[0].options.redirect,'manual');
});

test('one-click activation creates a browser session without returning provider or master secrets',async()=>{
 const original=globalThis.fetch;globalThis.fetch=()=>assert.fail('Activation must not call an AI provider');
 try {
  const response=await worker.fetch(request('/activate',{}, {Authorization:''}),env);
  assert.equal(response.status,200);const data=await response.json();assert.equal(data.authenticated,true);
  assert.equal(await authorized(request('/session',{}, {Authorization:'Bearer '+data.token}),env),true);
  assert.equal((await worker.fetch(request('/session',{}, {Authorization:'Bearer '+data.token}),env)).status,200);
  for(const secret of [env.HF_TOKEN,env.LUSUS_BACKEND_TOKEN,env.CHAT_ACCESS_SHA256])assert.ok(!JSON.stringify(data).includes(secret));
 } finally {globalThis.fetch=original;}
});

test('activation respects the pinned site and disabled service, even without a password',async()=>{
 assert.equal((await worker.fetch(request('/activate',{}, {Origin:'https://evil.example'}),env)).status,403);
 const missing=new Request(endpoint+'/activate',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
 assert.equal((await worker.fetch(missing,env)).status,403);
 assert.equal((await worker.fetch(request('/activate'),{...env,LUSUS_ENABLED:'0'})).status,503);
 assert.equal((await worker.fetch(request('/chat',payload,{Authorization:''}),env)).status,401);
});

test('remembered browser sessions reject tampering, expiry, wrong keys, and unissued tokens',async()=>{
 const now=Date.now(),token=await browserSession(env,now);
 assert.equal(await validBrowserSession(token,env,now+29*86400000),true);
 assert.equal(await validBrowserSession(token,env,now+30*86400000),false);
 assert.equal(await validBrowserSession(token,{...env,CHAT_ACCESS_SHA256:'different-key'},now),false);
 const parts=token.split('.');parts[2]='f'.repeat(32);assert.equal(await validBrowserSession(parts.join('.'),env,now),false);
 parts[1]=String(now+60*86400000);assert.equal(await validBrowserSession(parts.join('.'),env,now),false);
 assert.equal(await validBrowserSession('ai1.fake',env,now),false);
});
