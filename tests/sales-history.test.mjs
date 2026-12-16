import test from 'node:test';
import assert from 'node:assert/strict';
import {salesHistory} from '../assets/history-model.js';
const HOUR=3600000,NOW=Date.UTC(2026,11,16,12),day=Date.UTC(2026,11,14);

test('sales history preserves valid zeros, ignores missing/future values, and never multiplies hourly counts',()=>{
 const collected={fields:['vol24','soldHour'],markets:{alliance:{points:[[NOW-HOUR,0,80],[NOW,null,100],[NOW+HOUR,200,10]]}}};
 assert.deepEqual(salesHistory({collected,now:NOW}).series.alliance,[{t:NOW-HOUR,sales:0}]);
 assert.equal(salesHistory({details:{alliance:{series:{t:[NOW],sold:[100]}}},now:NOW}).count,0);
});
test('daily volume needs sufficient coverage and uses a rate without filling missing hours',()=>{
 const collected={fields:['vol24'],dailyFields:['soldUnits','salesCoverageHours'],markets:{neutral:{daily:[[day,180,18],[day+HOUR,600,10],[day+2*HOUR,null,24]]}}};
 assert.deepEqual(salesHistory({collected,now:NOW,hours:168}).series.neutral,[{t:day,sales:240,coverage:18,daily:true}]);
});
test('recorded 24h estimates close into larger intervals instead of being summed',()=>{
 const collected={fields:['vol24','flowHours'],markets:{horde:{points:Array.from({length:6},(_,i)=>[NOW-(6-i)*HOUR,100+i,24])}}};
 assert.deepEqual(salesHistory({collected,now:NOW,intervalHours:6}).series.horde,[{t:NOW-HOUR,sales:105,coverage:24}]);
});
test('collected rates override provider duplicates, snapshot adds its timestamp, and daily overlap is suppressed',()=>{
 const collected={fields:['vol24'],dailyFields:['soldUnits','salesCoverageHours'],markets:{alliance:{points:[[NOW-HOUR,200]],daily:[[NOW-2*HOUR,10000,24]]}}};
 const details={alliance:{series:{t:[NOW-HOUR],vol24:[100]}}};
 const snapshot={fields:['vol24'],markets:{alliance:{snapshot:NOW,rows:[[1,300]]}}};
 assert.deepEqual(salesHistory({collected,details,snapshot,itemId:1,now:NOW}).series.alliance,[{t:NOW-HOUR,sales:200},{t:NOW,sales:300}]);
});
test('completed provider daily records can extend a seven-day range without inventing current-day totals',()=>{
 const details={neutral:{daily:{f:['d','vol','hours'],rows:[[day,120,24],[NOW,999,24]]}}};
 assert.equal(salesHistory({details,now:NOW}).count,0);
 assert.deepEqual(salesHistory({details,now:NOW,hours:168}).series.neutral,[{t:day+24*HOUR-1,sales:120,coverage:24,daily:true}]);
});
