import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {simulateTrades,replayFrames,replayCoverage} from '../assets/simulation.js';
import {runSimulationDiagnostic} from './simulation-diagnostic.mjs';

const HOUR=3600000, NOW=Date.UTC(2026,11,15,8);
const fields=['ask','listed','listings','depth5','vol24','flowHours','lastSoldP','lastSoldT','sure24','avgListed24','soldHour'];
function fixture({stock=10,daily=24,vendor=1000,buy=10000,sell=20000,stamp=NOW}={}) {
  const make=(ask,fee)=>({key:fee===.15?'eu-2-117':ask===buy?'eu-2-111':'eu-2-114',snapshot:stamp,fee,
    rows:[[1,ask,stock,10,stock,daily,24,sell,stamp,daily,stock,daily/24]]});
  return {schemaVersion:1,fields,staleAfterHours:3,items:{1:{name:'Test Cloth',category:'Trade Goods',nonCommodity:false,vendorCopper:vendor}},
    markets:{alliance:make(buy,.05),horde:make(sell,.05),neutral:make(sell,.15)}};
}
function run(options={}) {return simulateTrades({snapshot:fixture(),startingCopper:100000,hours:2,marketShare:1,maxCapitalFraction:1,...options});}
const near=(a,b,tolerance=1)=>assert.ok(Math.abs(a-b)<=tolerance,`${a} != ${b}`);

test('sale money and refundable deposit are unavailable until one hour after sale',()=>{
  const one=run({startingCopper:10750,hours:1});
  assert.equal(one.totals.cashCopper,0);
  assert.equal(one.totals.pendingProceedsCopper,17000);
  assert.equal(one.totals.pendingDepositCopper,250);
  assert.equal(one.totals.depositRefundedCopper,0);
  assert.equal(one.operations.find(op=>op.type==='sale').hour,1);
  assert.equal(one.operations.some(op=>op.type==='settle'),false);
  const three=run({startingCopper:10750,hours:3});
  assert.equal(three.operations.find(op=>op.type==='settle').hour,2);
  assert.equal(three.operations.find(op=>op.type==='settle').depositCopper,250);
  assert.equal(three.operations.filter(op=>op.type==='buy')[1].hour,2);
});
test('a purchase that cannot reserve its deposit is rejected',()=>{
  const result=run({startingCopper:10500});
  assert.equal(result.totals.unitsBought,0); assert.equal(result.totals.cashCopper,10500);
});
test('cash ledger and equity account for costs, fees, refunds, losses and unsold inventory',()=>{
  const result=run({snapshot:fixture({daily:6})});
  const t=result.totals;
  assert.equal(t.cashCopper,t.startingCopper+result.operations.reduce((sum,op)=>sum+op.cashDeltaCopper,0));
  near(t.finalEquityCopper,t.cashCopper+t.inventoryValueCopper+t.depositsHeldCopper+t.pendingProceedsCopper+t.pendingDepositCopper);
  near(t.netProfitCopper,t.realizedProfitCopper+t.unrealizedProfitCopper);
  assert.equal(t.depositPaidCopper-t.depositRefundedCopper-t.depositLostCopper,t.depositsHeldCopper+t.pendingDepositCopper);
  near(t.unitsBought,t.unitsSold+t.unsoldUnits,1e-6);
  assert.ok(t.inventoryCostCopper>0); assert.ok(t.depositLostCopper>0); assert.ok(t.feesCopper>0);
});
test('zero or unknown destination demand creates no invented sales or trades',()=>{
  const zero=run({snapshot:fixture({daily:0})});
  assert.equal(zero.totals.unitsBought,0); assert.equal(zero.totals.unitsSold,0);
  const missing=fixture(); missing.markets.neutral.rows[0][5]=null;
  const unknown=run({snapshot:missing});
  assert.equal(unknown.totals.unitsBought,0);
});
test('frozen snapshot stock is not replenished each cycle',()=>{
  const result=run({snapshot:fixture({stock:10,daily:2400}),startingCopper:1000000,hours:24,maxPerItem:1});
  assert.ok(result.totals.unitsBought<=10);
  assert.equal(result.dataMode,'snapshot-scenario');
  assert.ok(result.operations.some(op=>op.type==='sale'&&op.hour>3));
});
test('purchases and sales share the same limited item/hour market demand',()=>{
  const result=run({startingCopper:50000,hours:2,maxCapitalFraction:.5,marketShare:.5});
  assert.equal(result.totals.tradesOpened,1);
  const soldAtTwo=result.operations.filter(op=>op.type==='sale'&&op.hour===2).reduce((n,op)=>n+op.quantity,0);
  near(soldAtTwo,.5,1e-8);
});

test('inventory cap changes purchase sizes when recorded depth and demand allow it',()=>{
  const input={snapshot:fixture({stock:100,daily:2400}),hours:1,startingCopper:1000000};
  const small=run({...input,maxPerItem:1}),large=run({...input,maxPerItem:10});
  assert.equal(small.operations.find(op=>op.type==='buy').quantity,1);
  assert.equal(large.operations.find(op=>op.type==='buy').quantity,10);
  assert.ok(large.totals.unitsBought>small.totals.unitsBought);
});

test('low demand cannot justify a listing whose expected deposit loss exceeds margin',()=>{
  const result=run({snapshot:fixture({daily:.1,vendor:10000}),hours:24});
  assert.equal(result.totals.unitsBought,0);
  assert.ok(result.limits.depositRisk>0);
});

test('replay preserves recorded depth while old records retain the safe one-unit bound',()=>{
  const point=stamp=>[stamp,10000,10000,100,10,100,2400,2400,24,100];
  const history={byItem:{1:{fields:['ask','median','listed','listings','soldHour','vol24','sure24','flowHours','depth5'],markets:{
    alliance:{points:[point(NOW),point(NOW+HOUR)]},
    neutral:{points:[point(NOW).map((v,i)=>i===1||i===2?20000:v),point(NOW+HOUR).map((v,i)=>i===1||i===2?20000:v)]},
  }}}};
  const input={history,dataMode:'replay',hours:1,startingCopper:1000000,maxPerItem:10};
  assert.equal(run(input).operations.find(op=>op.type==='buy').quantity,10);
  const old=structuredClone(history); old.byItem[1].fields.pop();
  for(const market of Object.values(old.byItem[1].markets)) for(const row of market.points) row.pop();
  const legacy=run({...input,history:old});
  assert.equal(legacy.operations.find(op=>op.type==='buy').quantity,1);
  assert.ok(legacy.warnings.some(w=>w.includes('lack recorded auction depth')));
});
test('provided price depth finds only affordable profitable quantity',()=>{
  const result=run({startingCopper:500000,hours:1,books:{'alliance/1':[[10000,1],[30000,9]]}});
  assert.equal(result.totals.unitsBought,1);
  assert.equal(result.operations.find(op=>op.type==='buy').costCopper,10000);
});
test('unknown vendor value does not silently assume a zero deposit',()=>{
  const result=run({snapshot:fixture({vendor:null})});
  assert.equal(result.totals.unitsBought,0);
  assert.ok(result.warnings.some(w=>w.includes('unknown vendor')));
});
test('seeded mode is reproducible and uses integer sales quantities',()=>{
  const settings={snapshot:fixture({daily:100}),hours:12,seed:34,mode:'seeded',marketShare:.4};
  const a=run(settings),b=run(settings);
  assert.deepEqual(a,b);
  assert.ok(a.operations.filter(op=>op.type==='sale').every(op=>Number.isInteger(op.quantity)));
});
test('recorded replay never uses a future price to choose earlier buys',()=>{
  const first=fixture({stamp:NOW}),second=fixture({stamp:NOW+HOUR}),third=fixture({stamp:NOW+2*HOUR});
  const baseline=run({history:[first,second,third],dataMode:'replay',hours:2});
  const future=structuredClone(third); future.markets.neutral.rows[0][1]=10;
  const changed=run({history:[first,second,future],dataMode:'replay',hours:2});
  assert.deepEqual(baseline.operations.filter(op=>op.hour<2&&op.type==='buy'),changed.operations.filter(op=>op.hour<2&&op.type==='buy'));
  assert.ok(changed.totals.finalEquityCopper<baseline.totals.finalEquityCopper);
});
test('recorded market demand collapse expires stock and loses only its deposit',()=>{
  const first=fixture(),second=fixture({stamp:NOW+HOUR,daily:0}),third=fixture({stamp:NOW+2*HOUR,daily:0});
  const result=run({history:[first,second,third],dataMode:'replay',hours:2});
  assert.equal(result.totals.unitsSold,0);
  assert.equal(result.totals.depositLostCopper,result.totals.depositPaidCopper);
  assert.ok(result.totals.unsoldUnits>0);
  assert.equal(result.operations.filter(op=>op.type==='expire').length,result.totals.tradesOpened);
});
test('replay shortens to actual coverage and requires distinct recorded hours',()=>{
  const result=run({history:[fixture(),fixture({stamp:NOW+HOUR})],dataMode:'replay',hours:24});
  assert.equal(result.hours,1); assert.equal(result.requestedHours,24);
  assert.ok(result.warnings.some(w=>w.includes('shortened')));
  assert.throws(()=>run({history:[fixture()],dataMode:'replay'}),/two consecutive/);
});

test('seven-hour collection gap cannot silently generate zero-sale expiry losses',()=>{
  const history=[fixture(),fixture({stamp:NOW+7*HOUR})];
  assert.equal(replayCoverage(history,fixture()).continuousHours,0);
  assert.throws(()=>run({history,dataMode:'replay',hours:24}),/2 observations span 7h/);
  const auto=run({history,dataMode:'auto',hours:24});
  assert.equal(auto.dataMode,'snapshot-scenario');
  assert.ok(auto.warnings.some(w=>w.includes('Automatic mode used')));
  assert.ok(auto.totals.unitsSold>0);
});

test('actual published history reproducing the 48-purchase zero-sale report is blocked',()=>{
  const {snapshot,history}=JSON.parse(readFileSync(new URL('./fixtures/recorded-replay-gap.json',import.meta.url)));
  const input={snapshot,history,startingCopper:600000,hours:24,maxPerItem:100,minBuyOrders:3,minSellOrders:3};
  assert.throws(()=>simulateTrades({...input,dataMode:'replay'}),/2 observations span 7h, but there are 0 consecutive/);
  const automatic=simulateTrades({...input,dataMode:'auto'});
  assert.equal(automatic.dataMode,'snapshot-scenario');
  assert.ok(automatic.totals.unitsSold>0,'Planning must not inherit missing-hour replay demand');
});

test('replay selects a continuous segment rather than trading across a gap',()=>{
  const history=[fixture(),fixture({stamp:NOW+7*HOUR}),fixture({stamp:NOW+8*HOUR}),fixture({stamp:NOW+9*HOUR})];
  const result=run({history,dataMode:'replay',hours:24});
  assert.equal(result.startTime,NOW+7*HOUR);
  assert.equal(result.hours,2);
  assert.equal(result.requestedHours,24);
  assert.equal(result.coverage.excludedObservations,1);
  assert.ok(result.totals.unitsSold>0);
});

test('diagnostic sweep proves controls affect actual operations, not just echoed settings',()=>{
  const snapshot=fixture({stock:1000,daily:2400,vendor:100});
  const base={snapshot,startingCopper:1000000,hours:6,maxPerItem:10,marketShare:.5,maxCapitalFraction:1,dataMode:'snapshot'};
  const cases=[['baseline',{}],['cap',{maxPerItem:1}],['capital',{startingCopper:11000}],
    ['demand',{marketShare:0}],['hours',{hours:1}],['delay',{waitHours:6}],
    ['route',{route:'neutral-alliance'}],['duration',{listingDurationHours:24}],
    ['orders',{minBuyOrders:100}]];
  const report=runSimulationDiagnostic(base,cases);
  assert.ok(report.every(row=>row.status==='completed'));
  for(const row of report.slice(1)) assert.notEqual(row.fingerprint,report[0].fingerprint,`${row.label} must change operations in this fixture`);
  assert.deepEqual(runSimulationDiagnostic(base,cases),report,'Repeating identical deterministic inputs must reproduce results');
  const stochastic=runSimulationDiagnostic({...base,marketShare:.013},[
    ['expected',{}],['seed1',{mode:'seeded',seed:1}],['seed2',{mode:'seeded',seed:2}]]);
  assert.equal(new Set(stochastic.map(row=>row.fingerprint)).size,3,'Unsaturated demand must respond to outcome mode and random seed');
});
test('per-item histories create frames without future backfill',()=>{
  const history={selection:{limit:1},byItem:{1:{fields:['ask','listed','listings','soldHour','vol24','sure24','flowHours'],markets:{
    alliance:{points:[[NOW,10000,10,10,1,24,24,24],[NOW+HOUR,11000,10,10,1,24,24,24]]},
    horde:{points:[[NOW,20000,10,10,1,24,24,24],[NOW+HOUR,21000,10,10,1,24,24,24]]},
    neutral:{points:[[NOW,20000,10,10,1,24,24,24],[NOW+HOUR,21000,10,10,1,24,24,24]]},
  }}}};
  const frames=replayFrames(history,fixture({buy:9990000}));
  assert.equal(frames[0].snapshot.markets.alliance.rows[0][1],10000);
  assert.equal(frames[1].snapshot.markets.alliance.rows[0][1],11000);
  const result=run({history,dataMode:'replay',hours:1});
  assert.equal(result.dataMode,'recorded-replay');
  assert.ok(result.warnings.some(w=>w.includes('selection/survivorship')));
});
test('invalid inputs cannot bypass one-hour settlement, safe capital or duration rules',()=>{
  assert.throws(()=>run({waitHours:0}),/delay/);
  assert.throws(()=>run({startingCopper:Infinity}),/capital/);
  assert.throws(()=>run({hours:100000}),/horizon/);
  assert.throws(()=>run({listingDurationHours:3}),/duration/);
  assert.throws(()=>run({marketShare:1.1}),/share/);
});
test('unchanged historical destination timestamps do not repeat an hourly sales count',()=>{
  const first=fixture(),second=fixture({stamp:NOW+HOUR}),third=fixture({stamp:NOW+2*HOUR});
  second.markets.neutral=structuredClone(first.markets.neutral);
  const result=run({history:[first,second,third],dataMode:'replay',hours:2});
  assert.equal(result.operations.filter(op=>op.type==='sale'&&op.hour===1).length,0);
  assert.ok(result.operations.some(op=>op.type==='sale'&&op.hour===2));
});
test('fifty deterministic stress scenarios conserve cash, stock and deposits',()=>{
  for(let seed=1;seed<=50;seed++) {
    const snapshot=fixture({stock:seed%17+1,daily:[.25,1,10,24,240][seed%5],vendor:[0,13,100,1500][seed%4]});
    snapshot.items[1].nonCommodity=seed%2===0;
    const result=run({snapshot,startingCopper:seed*17513,hours:seed%24+1,marketShare:(seed%10+1)/10,
      maxPerItem:seed%9+1,maxCapitalFraction:(seed%4+1)/4,mode:seed%2?'expected':'seeded',seed});
    const t=result.totals;
    assert.ok(result.operations.every(op=>op.cashCopper>=0&&Number.isSafeInteger(op.cashCopper)));
    assert.equal(t.cashCopper,t.startingCopper+result.operations.reduce((n,op)=>n+op.cashDeltaCopper,0));
    near(t.unitsBought,t.unitsSold+t.unsoldUnits,1e-6);
    assert.ok(t.unitsBought<=snapshot.markets.alliance.rows[0][2]);
    assert.equal(t.depositPaidCopper-t.depositRefundedCopper-t.depositLostCopper,t.depositsHeldCopper+t.pendingDepositCopper);
    near(t.finalEquityCopper,t.cashCopper+t.inventoryValueCopper+t.depositsHeldCopper+t.pendingProceedsCopper+t.pendingDepositCopper);
    near(t.netProfitCopper,t.realizedProfitCopper+t.unrealizedProfitCopper,2);
  }
});
