import test from 'node:test';
import assert from 'node:assert/strict';
import {priceHistory} from '../assets/history-model.js';
const HOUR=3600000, NOW=Date.UTC(2026,11,16,12);
const details=points=>({alliance:{series:{t:points.map(p=>p[0]),ask:points.map(p=>p[1])}}});

test('inline price history defaults to the last day and excludes future and unknown prices',()=>{
  const result=priceHistory({now:NOW,details:details([[NOW-25*HOUR,10],[NOW-23*HOUR,20],[NOW-HOUR,null],[NOW,30],[NOW+HOUR,40]])});
  assert.deepEqual(result.series.alliance.map(p=>p.ask),[20,30]);
  assert.deepEqual(result.series.horde,[]);assert.equal(result.count,2);
});

test('larger history intervals use observed closing prices without filling missing buckets',()=>{
  const points=Array.from({length:24},(_,i)=>[NOW-(24-i)*HOUR,100+i]);
  const result=priceHistory({now:NOW,details:details(points),intervalHours:6});
  assert.deepEqual(result.series.alliance.map(p=>p.ask),[105,111,117,123]);
  assert.equal(result.series.alliance.at(-1).t,NOW-HOUR);
  const sparse=priceHistory({now:NOW,details:details([points[0],points.at(-1)]),intervalHours:6});
  assert.equal(sparse.count,2);
});

test('collected observations override provider duplicates and snapshot data adds only its real timestamp',()=>{
  const result=priceHistory({now:NOW,itemId:1,details:details([[NOW-HOUR,100]]),
    collected:{fields:['ask'],markets:{alliance:{points:[[NOW-HOUR,200]]}}},
    snapshot:{fields:['ask'],markets:{alliance:{snapshot:NOW,rows:[[1,300]]}}}});
  assert.deepEqual(result.series.alliance,[{t:NOW-HOUR,ask:200},{t:NOW,ask:300}]);
  assert.deepEqual(result.series.neutral,[]);
});

test('daily summaries do not masquerade as hourly data or override days with hourly observations',()=>{
  const day=Date.UTC(2026,11,14),collected={fields:['ask'],dailyFields:['close'],markets:{alliance:{
    points:[[day+2*HOUR,150]],daily:[[day+23*HOUR,500],[day-1,250]]}}};
  const result=priceHistory({now:NOW,collected,hours:168});
  assert.equal(result.dailyCount,1);
  assert.deepEqual(result.series.alliance,[{t:day-1,ask:250,daily:true},{t:day+2*HOUR,ask:150}]);
});

test('provider daily candles use the completed day and longer selected ranges retain older points',()=>{
  const day=Date.UTC(2026,11,13);
  const input={now:NOW,details:{neutral:{daily:{f:['d','close'],rows:[[day,600],[NOW,900]]}}}};
  assert.equal(priceHistory(input).count,0);
  const result=priceHistory({...input,hours:168,intervalHours:24});
  assert.deepEqual(result.series.neutral,[{t:day+24*HOUR-1,ask:600,daily:true}]);
});
