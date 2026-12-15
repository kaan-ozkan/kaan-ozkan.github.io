import test from 'node:test';
import assert from 'node:assert/strict';
import {nearPriceDepth,neutralGap,matchesNeutralGap,sortNeutralGaps,meetsNearMinimum} from '../assets/market-depth.js';
const stats={ask:40,listed:400,depth5:10},stamp=1000;
const book={bookT:stamp,bookMore:0,book:[[40,10,2],[44,5,1],[65,385,27]]};

test('the 400-unit cheap-quote regression exposes only 10 units near the minimum',()=>{
  const result=nearPriceDepth(stats);
  assert.equal(result.units,10);assert.equal(result.total,400);assert.equal(result.cap,42);assert.equal(result.exact,true);
});
test('custom bands stay lower bounds until a matching book verifies them',()=>{
  const unverified=nearPriceDepth(stats,{percent:10});assert.equal(unverified.units,10);assert.equal(unverified.exact,false);
  const verified=nearPriceDepth(stats,{percent:10,detail:book,snapshotTime:stamp});
  assert.equal(verified.units,15);assert.equal(verified.cap,44);assert.equal(verified.exact,true);
  assert.equal(nearPriceDepth(stats,{percent:100,detail:book,snapshotTime:stamp}).units,400);
});
test('bands smaller than 5 percent never extrapolate the summary, including exact-ask requests',()=>{
  assert.equal(nearPriceDepth(stats,{percent:0}).units,null);
  const exactAsk=nearPriceDepth(stats,{percent:0,detail:book,snapshotTime:stamp});
  assert.equal(exactAsk.units,10);assert.equal(exactAsk.exact,true);
});
test('truncated books prove low bands but never claim their last returned price covers the full band',()=>{
  const partial={bookT:stamp,bookMore:10,book:[[40,10],[44,5]]};
  const result=nearPriceDepth(stats,{percent:15,detail:partial,snapshotTime:stamp});
  assert.equal(result.units,15);assert.equal(result.exact,false);
  assert.equal(nearPriceDepth(stats,{percent:1,detail:partial,snapshotTime:stamp}).exact,true);
});
test('wrong timestamps, mismatched minima and malformed books cannot verify another snapshot',()=>{
  for(const bad of [{...book,bookT:stamp+1},{...book,book:[[41,400]]},{...book,book:[[40,10],[44,-1]]},{...book,book:[[40,10],[40,10]]},{...book,book:[null]}]) {
    assert.equal(nearPriceDepth(stats,{percent:10,detail:bad,snapshotTime:stamp}).exact,false);
  }
  assert.equal(nearPriceDepth({ask:null,listed:400}).units,null);
});
test('a partial book cannot override a stronger snapshot bound or invent the missing inventory',()=>{
  const partial={bookT:stamp,bookMore:0,book:[[40,5],[44,1]]};
  const result=nearPriceDepth(stats,{percent:15,detail:partial,snapshotTime:stamp});
  assert.equal(result.units,10);assert.equal(result.exact,false);
  assert.equal(nearPriceDepth({ask:1,listed:4,depth5:4},{percent:100}).exact,true);
});
test('optional minimum filters distinguish certain thin depth from unchecked volume and chosen route scope',()=>{
  const row={id:1},count=()=>nearPriceDepth(stats);
  assert.equal(meetsNearMinimum(row,{minimum:20},count),false);
  const bound=()=>nearPriceDepth(stats,{percent:10});
  assert.equal(meetsNearMinimum(row,{minimum:20},bound),true);
  assert.equal(meetsNearMinimum(row,{minimum:20,keepUnchecked:false},bound),false);
  assert.equal(meetsNearMinimum(row,{minimum:401},bound),false);
  const seen=[];assert.equal(meetsNearMinimum(row,{minimum:5,scope:'both',route:['neutral','horde']},(id,name)=>{seen.push(name);return {units:10,exact:true};}),true);
  assert.deepEqual(seen,['neutral','horde']);
});
test('neutral flags and filters compare both directions against the chosen faction without treating unknowns as zero',()=>{
  const markets={neutral:{ask:40},alliance:{ask:80},horde:{ask:70}};
  assert.equal(neutralGap(markets,'alliance'),-50);
  assert.equal(matchesNeutralGap(markets,{direction:'cheaper',minimum:40}),true);
  assert.equal(matchesNeutralGap(markets,{direction:'higher'}),false);
  assert.equal(matchesNeutralGap(markets,{direction:'cheaper',minimum:50}),false);
  assert.equal(matchesNeutralGap(markets,{direction:'cheaper',faction:'alliance',minimum:50}),true);
  assert.equal(neutralGap({},'alliance'),null);
  const rows=[{id:1,markets},{id:2,markets:{neutral:{ask:100},alliance:{ask:50}}},{id:3,markets:{}}];
  assert.deepEqual(sortNeutralGaps(rows,'alliance').map(row=>row.id),[1,2,3]);
  assert.deepEqual(sortNeutralGaps(rows,'alliance',-1).map(row=>row.id),[2,1,3]);
});
