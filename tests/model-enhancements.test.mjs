import test from 'node:test';
import assert from 'node:assert/strict';
import {getMarketIndex, decodeMarket, marketItems, opportunities, filterRows, sortRows,
  assessPrice, estimateDeposit, salesPerDay} from '../assets/arbitrage-model.js';

const NOW = Date.UTC(2026,11,15,8);
const fields = ['ask','listed','listings','depth5','vol24','flowHours','lastSoldP','lastSoldT','sure24','avgListed24'];
function fixture() {
  const make = (ask,fee) => ({snapshot:NOW,fee,rows:[[3427,ask,38,10,20,24,24,12000,NOW,15,40]]});
  return {schemaVersion:1,fields,staleAfterHours:3,items:{3427:{name:'Stylish Black Shirt',category:'Armor',nonCommodity:true,vendorCopper:1500,vendorBuyCopper:6000}},
    markets:{alliance:make(6658,.05),horde:make(22000,.05),neutral:make(11500,.15)}};
}

test('compact market decoding is cached per immutable snapshot',()=>{
  const data=fixture(), a=getMarketIndex(data), b=getMarketIndex(data);
  assert.equal(a,b); assert.equal(decodeMarket(data,'alliance'),a.markets.alliance);
  assert.equal(marketItems(data),a.rows);
  assert.equal(a.rows[0].markets.horde.listings,10);
  assert.notEqual(getMarketIndex(structuredClone(data)),a);
});
test('minimum orders filters auction counts independently from quantities',()=>{
  const data=fixture(); data.markets.alliance.rows[0][3]=1;
  const rows=opportunities(data,{},NOW);
  assert.equal(rows[0].buy.listed,38);
  assert.equal(filterRows(rows,{minBuyOrders:2}).length,0);
  assert.equal(filterRows(rows,{minSellOrders:10}).length,1);
  assert.equal(filterRows(rows,{minSellOrders:11}).length,0);
});
test('market sorting supports prices, orders, stock and estimated sales; unknowns last',()=>{
  const rows=[{id:1,markets:{alliance:{ask:200,listings:2,listed:20,estimatedSalesPerDay:10}}},
    {id:2,markets:{alliance:{ask:100,listings:5,listed:30,estimatedSalesPerDay:20}}},{id:3,markets:{}}];
  assert.deepEqual(sortRows(rows,'alliance-price',1).map(r=>r.id),[2,1,3]);
  assert.deepEqual(sortRows(rows,'alliance-orders',-1).map(r=>r.id),[2,1,3]);
  assert.deepEqual(sortRows(rows,'alliance-stock',1).map(r=>r.id),[1,2,3]);
  assert.deepEqual(sortRows(rows,'alliance-sales',-1).map(r=>r.id),[2,1,3]);
  assert.deepEqual(rows.map(r=>r.id),[1,2,3]);
});
test('a 999g spike is flagged against recent prices while legitimately expensive goods remain',()=>{
  const spike={ask:9990000,lastSoldP:10000,lastSoldT:NOW,vol24:1,listings:1};
  const assessment=assessPrice(spike,{}, {snapshotTime:NOW});
  assert.equal(assessment.suspicious,true); assert.equal(assessment.conservativePrice,10000);
  const expensive=assessPrice({ask:20000000,lastSoldP:19000000,lastSoldT:NOW,vol24:10,listings:5},{vendorCopper:10},{snapshotTime:NOW});
  assert.equal(expensive.suspicious,false); assert.equal(expensive.conservativePrice,19000000);
});
test('unsupported extreme asks need no hard maximum on ordinary prices',()=>{
  assert.equal(assessPrice({ask:9990000,listings:1,vol24:0},{},{snapshotTime:NOW}).suspicious,true);
  assert.equal(assessPrice({ask:9990000,listings:8,vol24:12},{},{snapshotTime:NOW}).suspicious,false);
});
test('future sale references are ignored and reliable recorded median caps a spike',()=>{
  const future=assessPrice({ask:100000,lastSoldP:100,lastSoldT:NOW+3600000},{},{snapshotTime:NOW});
  assert.equal(future.conservativePrice,100000); assert.equal(future.hasRecentTrade,false);
  const past=assessPrice({ask:100000,historyMedian:10000,priceSamples:12},{},{snapshotTime:NOW});
  assert.equal(past.conservativePrice,10000); assert.equal(past.suspicious,true);
});
test('partial calendar days do not override well-covered rolling sales',()=>{
  assert.equal(salesPerDay({salesPerDay:999,salesDays:1,salesCoverageHours:2,vol24:24}),24);
  assert.equal(salesPerDay({salesPerDay:48,salesDays:2,salesCoverageHours:36,vol24:24}),48);
  assert.equal(salesPerDay({vol24:null}),null);
});
test('deposit minimum and rounding apply per posting for non-commodities',()=>{
  assert.equal(estimateDeposit({vendorCopper:0,nonCommodity:true},'neutral',10),10);
  assert.equal(estimateDeposit({vendorCopper:13,nonCommodity:true},'alliance',20),20);
  assert.equal(estimateDeposit({vendorCopper:13,nonCommodity:false},'alliance',20),13);
  assert.equal(estimateDeposit({vendorCopper:13,nonCommodity:false,stackSize:20},'alliance',40),26);
  assert.equal(estimateDeposit({vendorCopper:1500,nonCommodity:true},'neutral',2,{durationHours:8}),3000);
  assert.equal(estimateDeposit({vendorCopper:null},'neutral',1),null);
  assert.equal(estimateDeposit({vendorCopper:100},'neutral',1,{durationHours:3}),null);
});
test('historical stats become available to market comparison without mutating source rows',()=>{
  const data=fixture(); data.markets.neutral.historyStats={3427:{historyMedian:10000,priceSamples:24,salesPerDay:48,salesCoverageHours:24}};
  const rows=opportunities(data,{},NOW);
  assert.equal(rows[0].sellPrice,10000); assert.equal(rows[0].estimatedSalesPerDay,48);
  assert.equal(data.markets.neutral.rows[0][1],11500);
});

test('Joker exposes a tenfold repricing and supports selling below the inflated ask',()=>{
  const data=fixture(), at=name=>1+data.fields.indexOf(name);
  const buy=data.markets.alliance.rows.find(r=>r[0]===3427), sell=data.markets.neutral.rows.find(r=>r[0]===3427);
  buy[at('ask')]=600; sell[at('ask')]=6000; sell[at('lastSoldP')]=600; sell[at('lastSoldT')]=NOW;
  const conservative=opportunities(data,{route:'alliance-neutral'},NOW).find(r=>r.id===3427);
  assert.equal(conservative.sellPrice,600);assert.ok(conservative.profit<0);
  const joker=opportunities(data,{route:'alliance-neutral',pricingMode:'joker'},NOW).find(r=>r.id===3427);
  assert.equal(joker.sellPrice,6000);assert.equal(joker.conservativeSellPrice,600);
  assert.equal(joker.profit,4500);assert.equal(joker.suspicious,true);
  assert.equal(filterRows([joker],{hideSuspicious:false}).length,1);
  assert.equal(filterRows([joker],{hideSuspicious:true}).length,0);
  const discounted=opportunities(data,{route:'alliance-neutral',pricingMode:'joker',jokerSellFraction:1/3},NOW).find(r=>r.id===3427);
  assert.equal(discounted.sellPrice,2000);assert.equal(discounted.profit,1100);
  const percentage=opportunities(data,{route:'alliance-neutral',pricingMode:'joker',jokerSellFraction:33.3/100},NOW).find(r=>r.id===3427);
  assert.equal(percentage.sellPrice,1998,'Percentage conversion must not lose a copper to floating-point error');
  assert.equal(sell[at('ask')],6000,'Resale target must not mutate collected prices');
  assert.equal(opportunities(data,{pricingMode:'joker',jokerSellFraction:2},NOW).length,0);
});
