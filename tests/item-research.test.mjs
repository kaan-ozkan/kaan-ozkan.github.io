import test from 'node:test';
import assert from 'node:assert/strict';
import {researchPrompt,prepareMessages,analysisBriefing,requestedRoute,requestContext,researchEndpoint} from '../assets/item-research.js';
const context={item:{id:6358,name:'Oily Blackmouth',category:'Trade Goods',vendorCopper:4,vendorBuyCopper:null},route:['neutral','alliance'],costs:{fee:.05,otherCopper:0},
 markets:{neutral:{snapshot:Date.UTC(2026,11,16),ask:40,stock:400,orders:30,sales:500,reference:40,depth:{percent:10,units:10,exact:false,cap:44},levels:[[40,10],[44,5],[65,385]],url:'https://auctionhouse.tk.gg/m/eu-2-117/6358'}},history:{neutral:[[Date.UTC(2026,11,16),40]]}};
test('model briefing keeps checked depth and recent chart points without duplicating the scanner prompt',()=>{
 const data=structuredClone(context);data.history.neutral=Array.from({length:24},(_,i)=>[i*3600000,40+i]);
 const brief=JSON.parse(analysisBriefing(data));assert.equal(brief.itemId,6358);assert.equal(brief.markets.neutral.depth.units,10);
 assert.equal(brief.recordedPrices.neutral.length,8);assert.equal(brief.recordedPrices.neutral.at(-1)[1],63);
 assert.deepEqual(brief.markets.neutral.checkedLevels,context.markets.neutral.levels);assert.ok(analysisBriefing(data).length<researchPrompt(data).length);
});
test('item research preserves game scope, route, costs and the distinction between cheap depth and total stock',()=>{
 const prompt=researchPrompt(context);
 for(const expected of ['official Blizzard game, EU, Normal','Oily Blackmouth (ID 6358)','Blackwater → Alliance','5%','400 total units listed','at least 10 units','NOT the quantity available at the minimum','vendor purchase value: unknown','inferred','Use supplied item references','Do not claim a live Google Search','Buy / Watch / Pass','one-hour sale-mail delay'])assert.ok(prompt.includes(expected),expected);
});
test('verified quantities are explicit and item-specific questions are included',()=>{
 const data=structuredClone(context);data.markets.neutral.depth={...data.markets.neutral.depth,exact:true,units:15};
 const prompt=researchPrompt(data,'Which alchemy recipes use this?');
 assert.match(prompt,/exactly 15 units/);assert.match(prompt,/Which alchemy recipes use this\?/);
 data.costs.pricingMode='joker';data.costs.resalePercent=33.3;
 assert.match(researchPrompt(data),/resale target is 33\.3%/);
});
test('follow-ups carry recent real turns without reference metadata and keep the latest question separate',()=>{
 const previous=[{role:'user',text:'Initial question'},{role:'assistant',text:'Actual reply',references:[{url:'https://example.com'}]}];
 assert.deepEqual(prepareMessages(previous,' Follow up? '),[{role:'user',text:'Initial question'},{role:'assistant',text:'Actual reply'},{role:'user',text:'Follow up?'}]);
 assert.equal(previous.length,2);assert.ok(!researchPrompt(context).includes('My question:'));
});
test('bounded chat context drops complete oldest pairs, preserves role order, and rejects empty or oversized input',()=>{
 const turns=Array.from({length:16},(_,i)=>({role:i%2?'assistant':'user',text:String(i).repeat(3000)}));
 const prepared=prepareMessages(turns,'Next');assert.ok(prepared.length<=9);assert.ok(prepared.reduce((n,m)=>n+m.text.length,0)<=20000);
 assert.deepEqual(prepared.map(m=>m.role),prepared.map((_,i)=>i%2?'assistant':'user'));assert.equal(prepared.at(-1).text,'Next');
 assert.throws(()=>prepareMessages([],''));assert.throws(()=>prepareMessages([],'x'.repeat(2001)));
});

test('route changes including blackkwater typo isolate previous model replies',()=>{
 const old=requestContext(context),next={...old,route:'alliance-neutral',fee:.15};
 const messages=[{role:'user',text:'First',context:old},{role:'assistant',text:'Previous analysis',context:old}];
 assert.equal(prepareMessages(messages,'Same route',old).length,3);
 assert.deepEqual(prepareMessages(messages,'Other way',next),[{role:'user',text:'Other way'}]);
 assert.equal(prepareMessages(messages.map(({context,...rest})=>rest),'Legacy',old).length,1);
 for(const [text,route] of [['blackkwater to alliance route?','neutral-alliance'],['Alliance → Blackwater','alliance-neutral'],['HORDE -> bw','horde-neutral']])assert.equal(requestedRoute(text,''),route);
 assert.throws(()=>requestedRoute('Alliance to Horde','neutral-alliance'));
 assert.equal(requestedRoute('How much?',old.route),old.route);
 assert.equal(requestedRoute('What about the other way around?','neutral-alliance'),'alliance-neutral');
});

test('chat secrets are sent only to the pinned hosted bridge or explicit loopback config',()=>{
 assert.deepEqual(researchEndpoint('https://forever-lusus.kozkan5624.workers.dev'),{endpoint:'https://forever-lusus.kozkan5624.workers.dev',local:false});
 assert.equal(researchEndpoint('http://127.0.0.1:8766').local,true);
 for(const url of ['https://evil.example','https://forever-lusus.kozkan5624.workers.dev/evil','https://secret@forever-lusus.kozkan5624.workers.dev','http://localhost:8000','http://forever-lusus.kozkan5624.workers.dev'])assert.throws(()=>researchEndpoint(url));
});
