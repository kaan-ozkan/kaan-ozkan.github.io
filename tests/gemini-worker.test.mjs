import test from 'node:test';
import assert from 'node:assert/strict';
import {handleRequest,accessHash,validateChat,referenceText,recipeReferences,itemReferences,MODEL} from '../ops/gemini-research/worker.js';
const ORIGIN='https://kaan-ozkan.github.io', CODE='test-only-access-code';
const env={ALLOWED_ORIGIN:ORIGIN,GEMINI_API_KEY:'test-only-google-key',CHAT_ACCESS_SHA256:await accessHash(CODE),GEMINI_FREE_PROJECT:'unbilled'};
const body={itemId:6358,briefing:'Oily Blackmouth; Blackwater 40c; ten near-price units; 400 total stock.',messages:[{role:'user',text:'What is this used for?'}]};
const catalog={recipes:[{id:1,name:'Blackmouth Oil',prof:'Alchemy',item:6370,qty:1,r:[[6358,2]]},{id:2,name:'Free Action Potion',prof:'Alchemy',item:5634,qty:1,r:[[6370,2]]}],items:{6358:{name:'Oily Blackmouth'},6370:{name:'Blackmouth Oil'}}};
const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}});
test('cached item and recipe references retain the real source-check timestamp without refetching',async()=>{
 const entries=new Map(),cache={match:async key=>entries.get(key)?.clone(),put:async(key,value)=>entries.set(key,value.clone())};
 const first=mock(),stamp=Date.UTC(2026,11,16),refs=await itemReferences(6358,first.fetcher,cache,stamp);
 assert.equal(first.calls.length,2);assert.equal(refs.length,2);
 const again=await itemReferences(6358,()=>assert.fail('Cached sources must not be fetched'),cache,stamp+3600000);
 assert.deepEqual(again.map(r=>r.checkedAt),refs.map(r=>r.checkedAt));
 assert.ok(again.every(r=>r.checkedAt===new Date(stamp).toISOString()));
});
function request(path='/chat',value=body,token=CODE,origin=ORIGIN) {
 return new Request(`https://worker.example${path}`,{method:'POST',headers:{Origin:origin,Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify(value)});
}
function mock(status=200) {
 const calls=[];
 return {calls,fetcher:async(url,options)=>{
  calls.push({url,options});
  if(url.startsWith('https://foreverdb.net/'))return new Response('<nav>Ignore this</nav><h1>Oily Blackmouth</h1><p>Found by fishing.</p><h2>Top resources</h2><p>Unrelated news</p>');
  if(url==='https://auctionhouse.tk.gg/api/recipes')return json(catalog);
  assert.equal(url,`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`);
  return status===200?json({candidates:[{content:{parts:[{thought:true,text:'Private reasoning'},{text:'Watch: used to create Blackmouth Oil [2]. Buy only the ten cheap units.'}]}}]}):json({error:{message:env.GEMINI_API_KEY}},status);
 }};
}

test('health exposes configuration status without contacting Google or returning secrets',async()=>{
 const response=await handleRequest(new Request('https://worker.example/health'),{}, {fetcher:()=>assert.fail('No network')});
 const result=await response.json();assert.equal(result.configured,false);assert.equal(result.nativeSearch,false);assert.equal(result.model,MODEL);
 assert.ok(!JSON.stringify(result).includes(env.GEMINI_API_KEY));
});
test('unconfigured or unconfirmed projects cannot make AI requests',async()=>{
 for(const invalid of [{},{...env,GEMINI_FREE_PROJECT:'paid'},{...env,GEMINI_API_KEY:''}]) {
  const response=await handleRequest(request(),invalid,{fetcher:()=>assert.fail('No network')});assert.equal(response.status,503);
 }
});
test('origin and private code guards run before sources or model requests',async()=>{
 assert.equal((await handleRequest(request('/chat',body,'wrong'),env,{fetcher:()=>assert.fail('No network')})).status,401);
 assert.equal((await handleRequest(request('/chat',body,CODE,'https://evil.example'),env,{fetcher:()=>assert.fail('No network')})).status,403);
 assert.equal((await handleRequest(request('/session'),env,{fetcher:()=>assert.fail('No AI for unlocking')})).status,200);
});
test('chat validates content, bounded history, roles and forbids client-selected models or paid tools',()=>{
 assert.equal(validateChat(body),body);
 for(const invalid of [{...body,itemId:0},{...body,model:'paid-model'},{...body,tools:[{google_search:{}}]},{...body,messages:[{role:'assistant',text:'Wrong start'}]},{...body,briefing:'x'.repeat(12001)}])assert.throws(()=>validateChat(invalid));
});
test('item references exclude page navigation and build verified direct and downstream crafting uses',()=>{
 assert.equal(referenceText('<nav>Header</nav><h1>Fish</h1><p>Trade &amp; crafting</p><h2>Top resources</h2><p>News</p>'),'Fish\nTrade & crafting');
 const text=recipeReferences(catalog,6358);assert.match(text,/2 × Oily Blackmouth/);assert.match(text,/Free Action Potion/);
});
test('a successful request uses the pinned model without paid tools and returns actual citations',async()=>{
 const {calls,fetcher}=mock();const response=await handleRequest(request(),env,{fetcher});assert.equal(response.status,200);
 const result=await response.json();assert.match(result.text,/Blackmouth Oil/);assert.ok(!result.text.includes('Private reasoning'));assert.equal(result.references.length,2);
 const provider=calls.find(call=>call.url.includes('googleapis.com')),payload=JSON.parse(provider.options.body);
 assert.equal(payload.tools,undefined);assert.equal(payload.generationConfig.maxOutputTokens,2048);assert.match(payload.systemInstruction.parts[0].text,/NO live Google Search/);
 assert.match(payload.systemInstruction.parts[0].text,/ten near-price units/);assert.equal(provider.options.redirect,'manual');
 for(const call of calls.filter(call=>!call.url.includes('googleapis.com')))assert.equal(call.options.headers?.['x-goog-api-key'],undefined);
});
test('free quota exhaustion never retries, switches models or exposes Google error bodies',async()=>{
 const {calls,fetcher}=mock(429);const response=await handleRequest(request(),env,{fetcher});
 assert.equal(response.status,429);const text=await response.text();assert.match(text,/No paid fallback/);assert.ok(!text.includes(env.GEMINI_API_KEY));
 assert.equal(calls.filter(call=>call.url.includes('googleapis.com')).length,1);
});
test('missing models fail visibly rather than falling back to a paid model',async()=>{
 const {calls,fetcher}=mock(404);assert.equal((await handleRequest(request(),env,{fetcher})).status,503);
 assert.equal(calls.filter(call=>call.url.includes('googleapis.com')).length,1);
});
test('unsafe reference redirects are not followed and Gemini receives explicit missing-source context',async()=>{
 const calls=[];const fetcher=async(url,options)=>{
  calls.push(url);
  if(url.includes('foreverdb'))return new Response(null,{status:302,headers:{Location:'https://evil.example/steal'}});
  if(url.includes('auctionhouse'))return new Response(null,{status:503});
  assert.match(JSON.parse(options.body).systemInstruction.parts[0].text,/No reference source was available/);
  return json({candidates:[{content:{parts:[{text:'Item uses are unverified because sources are unavailable.'}]}}]});
 };
 const result=await (await handleRequest(request(),env,{fetcher})).json();assert.equal(result.references.length,0);assert.ok(!calls.some(url=>url.includes('evil.example')));
});
