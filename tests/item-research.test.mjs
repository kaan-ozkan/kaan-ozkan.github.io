import test from 'node:test';
import assert from 'node:assert/strict';
import {researchPrompt,chatgptUrl} from '../assets/item-research.js';
const context={item:{id:6358,name:'Oily Blackmouth',category:'Trade Goods',vendorCopper:4,vendorBuyCopper:null},route:['neutral','alliance'],costs:{fee:.05,otherCopper:0},
 markets:{neutral:{snapshot:Date.UTC(2026,11,16),ask:40,stock:400,orders:30,sales:500,reference:40,depth:{percent:10,units:10,exact:false,cap:44},levels:[[40,10],[44,5],[65,385]],url:'https://auctionhouse.tk.gg/m/eu-2-117/6358'}},history:{neutral:[[Date.UTC(2026,11,16),40]]}};
test('item research preserves game scope, route, costs and the distinction between cheap depth and total stock',()=>{
 const prompt=researchPrompt(context);
 for(const expected of ['official Blizzard game, EU, Normal','Oily Blackmouth (ID 6358)','Blackwater → Alliance','5%','400 total units listed','at least 10 units','NOT the quantity available at the minimum','vendor purchase value: unknown','inferred','Search the web and cite links','Buy / Watch / Pass','one-hour sale-mail delay'])assert.ok(prompt.includes(expected),expected);
});
test('verified quantities are explicit and item-specific questions are included',()=>{
 const data=structuredClone(context);data.markets.neutral.depth={...data.markets.neutral.depth,exact:true,units:15};
 const prompt=researchPrompt(data,'Which alchemy recipes use this?');
 assert.match(prompt,/exactly 15 units/);assert.match(prompt,/Which alchemy recipes use this\?/);
 data.costs.pricingMode='joker';data.costs.resalePercent=33.3;
 assert.match(researchPrompt(data),/resale target is 33\.3%/);
});
test('ChatGPT launch URLs encode content and cannot change the destination or inject parameters',()=>{
 const prompt='Oily Blackmouth & route=neutral #item? <script>';
 const url=new URL(chatgptUrl(prompt));assert.equal(url.origin,'https://chatgpt.com');assert.equal(url.searchParams.get('q'),prompt);assert.equal(url.searchParams.size,1);
});
test('overlong context keeps the full copyable prompt and falls back to ChatGPT instead of a broken or truncated launch URL',()=>{
 const prompt=researchPrompt(context,'測試'.repeat(1500));
 assert.ok(prompt.length>2000);assert.equal(chatgptUrl(prompt),'https://chatgpt.com/');
});
