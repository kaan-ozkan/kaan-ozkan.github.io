// Purpose-built browser fixtures: stock and order counts intentionally differ.
export const FIELDS = [
  'ask', 'ask2', 'listed', 'listings', 'depth5', 'median', 'vol24', 'sure24',
  'flowHours', 'lastSoldT', 'lastSoldP', 'added24', 'cancelled24', 'expired24',
  'avgListed24', 'open24', 'open7d', 'hi24', 'lo24', 'soldHour', 'listedDelta', 'unitsDelta',
];

const SPECS = {
  alliance: { key: 'eu-2-111', house: 111, label: 'Alliance', fee: .05 },
  horde: { key: 'eu-2-114', house: 114, label: 'Horde', fee: .05 },
  neutral: { key: 'eu-2-117', house: 117, label: 'Blackwater', fee: .15 },
};

const ITEMS = {
  3427: { name: 'Stylish Black Shirt', category: 'Armor', quality: 'COMMON', nonCommodity: true, vendorCopper: 1500, vendorBuyCopper: 6000 },
  14342: { name: 'Mooncloth', category: 'Trade Goods', quality: 'COMMON', nonCommodity: false, vendorCopper: 5000, vendorBuyCopper: null },
  2589: { name: 'Linen Cloth', category: 'Trade Goods', quality: 'COMMON', nonCommodity: false, vendorCopper: 13, vendorBuyCopper: null },
  6358: { name: 'Oily Blackmouth', category: 'Trade Goods', quality: 'COMMON', nonCommodity: false, vendorCopper: 4, vendorBuyCopper: null },
  900001: { name: 'Sparse Orders Test', category: 'Trade Goods', quality: 'COMMON', nonCommodity: false, vendorCopper: 100, vendorBuyCopper: null },
  900002: { name: 'Inflated 999 Gold Test', category: 'Trade Goods', quality: 'COMMON', nonCommodity: false, vendorCopper: 100, vendorBuyCopper: null },
  900003: { name: 'Legitimate Expensive Test', category: 'Armor', quality: 'EPIC', nonCommodity: true, vendorCopper: 10000, vendorBuyCopper: null },
  900004: { name: 'No Demand Test', category: 'Armor', quality: 'UNCOMMON', nonCommodity: true, vendorCopper: 100, vendorBuyCopper: null },
};

// ask, units, orders, inferred units/day, normal recent sale price
const QUOTES = {
  alliance: {
    6358: [80, 500, 50, 2000, 80],
    3427: [6658, 38, 38, 20, 6658], 14342: [400000, 200, 50, 90, 410000],
    2589: [26, 24673, 379, 8000, 27], 900001: [10000, 100, 2, 40, 10000],
    900002: [10000, 60, 20, 24, 10000], 900003: [12000000, 5, 5, 2, 12000000],
    900004: [10000, 30, 10, 0, 10000],
  },
  horde: {
    6358: [70, 450, 40, 1500, 70],
    3427: [22200, 6, 6, 4, 22200], 14342: [500000, 800, 500, 65, 490000],
    2589: [38, 12000, 250, 5500, 37], 900001: [18000, 40, 8, 20, 18000],
    900002: [14500, 50, 10, 20, 14000], 900003: [14000000, 6, 6, 2, 14000000],
    900004: [20000, 20, 5, 0, 20000],
  },
  neutral: {
    6358: [40, 400, 30, 500, 40],
    3427: [11500, 28, 14, 21, 12500], 14342: [510000, 90, 20, 80, 490000],
    2589: [45, 3000, 85, 5000, 44], 900001: [17000, 400, 200, 30, 16000],
    900002: [9990000, 30, 15, 12, 15000], 900003: [16000000, 5, 5, 2, 16000000],
    900004: [30000, 20, 5, 0, 30000],
  },
};

export function makeWorkspaceFixture(now = Date.now()) {
  const stamp = now - 10 * 60000;
  const markets = {};
  for (const [name, spec] of Object.entries(SPECS)) {
    const rows = Object.entries(QUOTES[name]).map(([id, [ask, units, orders, volume, trade]]) => {
      const stats = {
        ask, ask2: ask + 1, listed: units, listings: orders, depth5: Number(id)===6358 ? name==='neutral' ? 10 : 100 : Math.min(units, 20),
        median: ask, vol24: volume, sure24: ITEMS[id].nonCommodity ? 0 : Math.floor(volume * .8),
        flowHours: 24, lastSoldT: volume ? stamp - 3600000 : stamp - 7 * 86400000,
        lastSoldP: trade, added24: Math.max(volume, 10), cancelled24: 2, expired24: 2,
        avgListed24: units, open24: trade, open7d: trade, hi24: ask, lo24: trade,
        soldHour: Math.floor(volume / 24), listedDelta: -1, unitsDelta: -2,
      };
      return [Number(id), ...FIELDS.map(field => stats[field] ?? null)];
    });
    const historyStats=Object.fromEntries(Object.entries(QUOTES[name]).map(([id,quote])=>[id,{historyMedian:quote[4],historyP25:quote[4],priceSamples:48,salesPerDay:quote[3],salesDays:2,salesCoverageHours:48}]));
    markets[name] = { ...spec, snapshot: stamp, previousSnapshot: stamp - 3600000, rows, historyStats,
      auctionCount: rows.reduce((sum,row) => sum + row[1 + FIELDS.indexOf('listings')],0),
      unitCount: rows.reduce((sum,row) => sum + row[1 + FIELDS.indexOf('listed')],0), sourceItemCount: rows.length, coverageHours: 24 };
  }
  return {
    schemaVersion: 1, region: 'EU', ruleset: 'Normal', fetchedAt: new Date(now).toISOString(),
    fingerprint: 'browser-fixture', retentionDays: 7, staleAfterHours: 3, fields: FIELDS,
    source: {name:'AuctionHouse',url:'https://auctionhouse.tk.gg',sales:'Provider-inferred units'},
    capabilities:{individualAuctions:false,auctionExpiry:false,priceLevelBooksOnDemand:true},
    items: structuredClone(ITEMS), markets, warnings: [],
    history:{baseUrl:'data/history/',simulationUrl:'data/simulation-history.json',retentionDays:7,hourlyHours:24,firstObservation:stamp-47*3600000,pointCount:48*3*Object.keys(ITEMS).length,source:'collected'},
    storage:{gzipBytes:611092,sevenDayBytes:102663456,thirtyDayBytes:439986240},
  };
}

export function makeDetailFixture(key, id, now = Date.now()) {
  const name = Object.keys(SPECS).find(name => SPECS[name].key === key);
  const quote = QUOTES[name]?.[id] || QUOTES[name]?.[3427];
  const [ask, units, orders, volume, normal] = quote;
  const times = Array.from({length:8},(_,index) => now - (7-index) * 86400000);
  const prices = times.map((_,index) => index === 3 ? null : index === 7 ? ask : Math.round(normal * (0.96 + index * .005)));
  return {
    house:{...SPECS[name],snapshot:now},item:{id,...ITEMS[id]},f:['ask','listed','listings','sold','sure'],
    book:id===6358 ? name==='neutral' ? [[40,10,2],[44,5,1],[65,385,27]] : [[ask,100,10],[name==='alliance'?90:80,units-100,orders-10]] : [[ask,Math.min(units,14),Math.min(orders,14)],[ask+1,Math.min(Math.max(units-14,0),1),1]],
    bookT:now,bookMore:id===6358 ? 0 : units>15?1:0,series:{t:times,ask:prices,listed:times.map(()=>units),listings:times.map(()=>orders),sold:times.map(()=>Math.floor(volume/24)),sure:times.map(()=>0)},
    trades:[[now,normal,1,0]],daily:{f:['d','open','high','low','close','vol','value','listed','hours','sure'],rows:times.map((t,index)=>[t,prices[index],prices[index],prices[index],prices[index],volume,volume*normal,units,24,0])},
    method:{v:2,since:times[0]},siblings:[],of:FIELDS,
  };
}

export function makeCollectedHistoryFixture(id, now = Date.now()) {
  const stamp=now-10*60000;
  const fields=['ask','median','listed','listings','soldHour','vol24','sure24','flowHours'];
  const dailyFields=['open','high','low','close','soldUnits','salesCoverageHours','priceSamples','sureUnits','periodStart'];
  const markets={};
  for(const [name,spec] of Object.entries(SPECS)) {
    const [ask,units,orders,volume,normal]=QUOTES[name][id];
    const points=Array.from({length:48},(_,index)=>{
      const price=index===47?ask:Math.round(normal*(.98+(index%5)*.005));
      return [stamp-(47-index)*3600000,price,price,units,orders,volume/24,volume,ITEMS[id].nonCommodity?0:volume*.8,24];
    });
    const groups=new Map();
    for(const point of points) {
      const day=Math.floor(point[0]/86400000)*86400000;
      if(!groups.has(day))groups.set(day,[]);
      groups.get(day).push(point);
    }
    const daily=[...groups].map(([periodStart,observations])=>{
      const prices=observations.map(point=>point[1]);
      return [observations.at(-1)[0],prices[0],Math.max(...prices),Math.min(...prices),prices.at(-1),
        observations.reduce((sum,point)=>sum+point[5],0),observations.length,observations.length,
        ITEMS[id].nonCommodity?0:observations.length*volume*.8/24,periodStart];
    });
    markets[name]={key:spec.key,points,daily};
  }
  return {schemaVersion:1,itemId:id,source:'collected',fields,dailyFields,markets};
}

export function makeSimulationHistoryFixture(now = Date.now()) {
  return {schemaVersion:1,source:'collected',selection:{method:'browser-fixture',limit:200,eligibleItems:Object.keys(ITEMS).length,totalItems:Object.keys(ITEMS).length,selectionBias:'Synthetic acceptance fixture, not real market performance.'},byItem:Object.fromEntries(Object.keys(ITEMS).map(id=>[id,makeCollectedHistoryFixture(Number(id),now)]))};
}

export function makeCatalogFixture() {
  return {schemaVersion:1,items:structuredClone(ITEMS)};
}
