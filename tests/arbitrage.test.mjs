import test from 'node:test';
import assert from 'node:assert/strict';
import { opportunities, filterRows, acquisitionCost, rowsToCsv, csvCell, daysOfSupply } from '../assets/arbitrage-model.js';

const NOW = Date.UTC(2026, 11, 15, 8);
function fixture() {
  const fields = ['ask','listed','vol24','flowHours','lastSoldP','lastSoldT','sure24','avgListed24'];
  const make = (ask, fee) => ({snapshot:NOW-3600000,fee,rows:[[3427,ask,38,20,24,12000,NOW-3600000,15,40]]});
  return {fields,staleAfterHours:3,items:{3427:{name:'Stylish Black Shirt',category:'Armor',nonCommodity:true}},
    markets:{alliance:make(6658,.05),horde:make(22000,.05),neutral:make(11500,.15)}};
}

test('destination cut is rounded down in copper', () => {
  const [row] = opportunities(fixture(), {}, NOW);
  assert.equal(row.profit, 11500 - 1725 - 6658);
  assert.equal(row.supplyDays, 2);
});
test('cost allowance and reverse-route faction fee', () => {
  const [row] = opportunities(fixture(), {route:'neutral-horde',costCopper:100}, NOW);
  // Recent trade caps the 22000 ask to 12000.
  assert.equal(row.sellPrice,12000);
  assert.equal(row.profit,12000 - 600 - 11500 - 100);
});
test('minimum sell value filters gross destination unit prices independently of net margin and stock', () => {
  const rows = opportunities(fixture(), {}, NOW);
  assert.equal(rows[0].sellPrice,11500);
  assert.equal(filterRows(rows,{minSellCopper:11500,minProfit:0}).length,1);
  assert.equal(filterRows(rows,{minSellCopper:11501}).length,0);
  assert.equal(filterRows(rows,{minSellCopper:0}).length,1);
  const reverse=opportunities(fixture(),{route:'neutral-horde'},NOW);
  assert.equal(filterRows(reverse,{minSellCopper:12001}).length,0,'Uses conservative displayed target, not inflated 22000c ask');
  const joker=opportunities(fixture(),{route:'neutral-horde',pricingMode:'joker',resalePercent:100},NOW);
  assert.equal(filterRows(joker,{minSellCopper:12001}).length,1);
});
test('missing summaries are not invented and zero buy prices cannot divide', () => {
  const data = fixture(); data.markets.alliance.rows[0][1] = null;
  assert.equal(opportunities(data,{},NOW).length,0);
});
test('unknown sales remain unknown and can be filtered explicitly', () => {
  const data = fixture(); data.markets.neutral.rows[0][3] = null;
  const rows = opportunities(data,{},NOW);
  assert.equal(rows[0].sell.vol24,null);
  assert.equal(rows[0].confidence,'Low');
  assert.equal(rows[0].supplyDays,null);
  assert.equal(filterRows(rows,{hideQuiet:true}).length,0);
  assert.equal(filterRows(rows,{hideQuiet:false}).length,1);
});
test('stale sources and missing coverage lower confidence', () => {
  assert.equal(opportunities(fixture(),{},NOW+4*3600000)[0].confidence,'Low');
  const data = fixture(); data.markets.neutral.rows[0][4] = 8;
  assert.equal(opportunities(data,{},NOW)[0].confidence,'Low');
  assert.equal(daysOfSupply(40,20,8),null);
});
test('quantity cost walks actual depth and reports shortfall', () => {
  const book = [[6658,14,14],[6659,1,1]];
  assert.deepEqual(acquisitionCost(book,15),{costCopper:14*6658+6659,filled:15,complete:true});
  assert.deepEqual(acquisitionCost(book,20),{costCopper:14*6658+6659,filled:15,complete:false});
  assert.equal(acquisitionCost(book,1.5),null);
});
test('CSV has numeric gold, timestamps and neutralizes formula-like names', () => {
  const data = fixture(); data.items[3427].name = '=DANGEROUS()';
  const csv = rowsToCsv(opportunities(data,{},NOW));
  assert.ok(csv.includes('"\'=DANGEROUS()"'));
  assert.ok(csv.includes('"0.6658"'));
  assert.ok(csv.includes('2026-12-15T07:00:00.000Z'));
  assert.equal(csvCell('a,"b"'),'"a,""b"""');
});
