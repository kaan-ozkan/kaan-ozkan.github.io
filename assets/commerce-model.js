import { MARKET_NAMES, getMarketIndex, assessPrice } from './arbitrage-model.js?v=20261220-commerce1';
const integer=value=>Number.isSafeInteger(value)&&value>=0;
const positive=value=>integer(value)&&value>0;
const money=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0;
const price=value=>money(value)&&value>0;
export const TRADEABLE_BINDS=new Set(['none','boe','bou','equip','use']);

export function purchaseConditions(vendor) {
  return [...new Set([...(vendor?.purchaseRequirements||[]),...(vendor?.offers||[]).flatMap(offer=>offer.requirements||[]),
    ...(vendor?.priceDisputed?['Vendor prices disagree']:[]),...(vendor?.bind==='bop'?['Binds on pickup; cannot be resold']:[])])];
}

/** Vendor money is a price for ONE PURCHASE, not necessarily for ONE ITEM. */
export function vendorQuote(vendor,{side='any',quantity=1,materials=false,includeLimited=true}={}) {
  if(!vendor||!positive(quantity)||vendor.bind==='bop'||vendor.bind==='quest')return null;
  const candidates=[];
  for(const offer of vendor.offers||[]) {
    if(offer.mechanism==='auction')continue;
    if(!integer(offer.bundleCopper)||!positive(offer.bundleQuantity)||offer.currencies?.length||offer.tokens?.length)continue;
    if(side!=='any'&&!['both',side].includes(offer.faction))continue;
    if(!includeLimited&&offer.limited===true)continue;
    if(materials) {
      const unknownStock=offer.limited==null&&vendor.limitedVendorCount!==0;
      const special=(offer.requirements||[]).filter(text=>!text.endsWith(' vendor access'));
      if(vendor.purchaseRequirements?.length||special.length||offer.limited===true||unknownStock||offer.disputed||vendor.priceDisputed||!['official','corroborated'].includes(offer.confidence))continue;
      if(offer.faction==='unknown'||(side==='any'&&offer.faction!=='both'))continue;
    }
    const packs=Math.ceil(quantity/offer.bundleQuantity),cost=offer.bundleCopper*packs;
    if(!integer(cost))continue;
    candidates.push({cost,packs,packCopper:offer.bundleCopper,packQuantity:offer.bundleQuantity,
      purchased:packs*offer.bundleQuantity,leftover:packs*offer.bundleQuantity-quantity,
      unitCopper:offer.bundleCopper/offer.bundleQuantity,offer,
      conditional:Boolean(vendor.purchaseRequirements?.length||(offer.requirements||[]).length||offer.disputed||!['official','corroborated'].includes(offer.confidence))});
  }
  candidates.sort((a,b)=>a.cost-b.cost||a.unitCopper-b.unitCopper||Number(a.conditional)-Number(b.conditional));
  return candidates[0]||null;
}

export function vendorRows(snapshot,reference,options={}) {
  const index=getMarketIndex(snapshot),keys=options.marketOnly===false?Object.keys(reference.vendorIndex||{}):[...index.items.keys()].map(String).filter(key=>reference.vendorIndex?.[key]);
  return keys.map(key=>{
    const vendor=reference.vendors?.[key],meta={...(reference.vendorIndex?.[key]||{}),...(reference.items?.[key]||{}),...vendor,id:Number(key)};
    const quote=vendorQuote(vendor,{side:options.side,includeLimited:options.includeLimited!==false});
    const markets=Object.fromEntries(MARKET_NAMES.map(name=>{
      const stats=index.markets[name].get(Number(key)),ask=price(stats?.ask)?stats.ask:null;
      const fee=snapshot.markets[name]?.fee,assessment=assessPrice(stats,meta,{snapshotTime:snapshot.markets[name]?.snapshot});
      const gross=quote&&ask?Math.floor(ask*quote.packQuantity):null;
      const net=integer(gross)&&money(fee)&&fee<1?gross-Math.floor(gross*fee)-quote.packCopper:null;
      return [name,{ask,orders:stats?.listings??null,stock:stats?.listed??null,
        cheaper:Boolean(ask&&quote&&quote.packCopper<ask*quote.packQuantity),net,packQuantity:quote?.packQuantity,suspicious:assessment.suspicious}];
    }));
    return {...meta,vendor,quote,markets,conditions:purchaseConditions(vendor),unverified:!vendor||vendor.offers?.some(offer=>!['official','corroborated'].includes(offer.confidence)),
      bestNet:Math.max(...MARKET_NAMES.map(name=>markets[name].net??-Infinity)),matched:MARKET_NAMES.some(name=>markets[name].cheaper)};
  });
}

function ingredientCost(ingredient,market,index,reference,options) {
  const quantity=ingredient.quantity*options.crafts,stats=index.markets[market].get(ingredient.id);
  if(!positive(quantity))return {...ingredient,quantity,cost:null,reason:'Invalid reagent quantity'};
  const quote=options.vendorMaterials?vendorQuote(reference.vendors?.[ingredient.id],{side:options.side,quantity,materials:true,includeLimited:false}):null;
  const ahCost=price(stats?.ask)&&money(stats?.listed)&&stats.listed>=quantity?Math.ceil(stats.ask*quantity):null;
  const ahKnown=integer(ahCost);
  if(quote&&(!ahKnown||quote.cost<ahCost))return {...ingredient,quantity,cost:quote.cost,source:'vendor',quote,depthKnown:true};
  if(ahKnown)return {...ingredient,quantity,cost:ahCost,source:'auction',ask:stats.ask,
    depthKnown:false,nearUnits:stats.depth5??null,thin:!money(stats.depth5)||stats.depth5<quantity,
    reason:money(stats.depth5)&&stats.depth5<quantity?'Required quantity exceeds the recorded +5% stock':'Minimum-ask estimate; exact fill prices are unverified'};
  return {...ingredient,quantity,cost:null,source:null,depthKnown:false,
    reason:price(stats?.ask)&&money(stats?.listed)&&stats.listed<quantity?'Insufficient total AH stock':'No AH price or eligible unrestricted vendor price'};
}

/** Each market buys its own reagents. No hidden cross-faction shopping or free missing materials. */
export function recipeRows(snapshot,reference,{crafts=1,side='alliance',vendorMaterials=true,conservative=true}={}) {
  if(!positive(crafts)||crafts>10000)return [];
  const index=getMarketIndex(snapshot),options={crafts,side,vendorMaterials};
  return (reference.recipes||[]).map(recipe=>{
    const outputId=recipe.output?.id,meta=reference.items?.[outputId]||recipe.output||{};
    const yieldMin=recipe.yieldMin,yieldMax=recipe.yieldMax;
    const validYield=positive(yieldMin)&&positive(yieldMax)&&yieldMax>=yieldMin;
    const blocked=['bop','pickup','quest','boa'].includes(meta.bind),yieldUnits=validYield?yieldMin*crafts:null;
    // Duplicate reagent lines are combined before assessing stock and vendor packs.
    const amounts=new Map();for(const ingredient of recipe.reagents||[]) {
      const previous=amounts.get(ingredient.id);amounts.set(ingredient.id,{...ingredient,quantity:(previous?.quantity||0)+ingredient.quantity});
    }
    const markets=Object.fromEntries(MARKET_NAMES.map(name=>{
      const ingredients=[...amounts.values()].map(ingredient=>ingredientCost(ingredient,name,index,reference,options));
      const complete=!recipe.invalidReagents&&ingredients.length>0&&ingredients.every(row=>integer(row.cost));
      const cost=complete?ingredients.reduce((sum,row)=>sum+row.cost,0):null;
      const stats=index.markets[name].get(outputId),assessment=assessPrice(stats,meta,{snapshotTime:snapshot.markets[name]?.snapshot});
      const ask=price(stats?.ask)?stats.ask:null,target=conservative?(assessment.suspicious&&!price(assessment.referencePrice)?null:assessment.conservativePrice):ask;
      const gross=!blocked&&yieldUnits&&price(target)?Math.floor(target*yieldUnits):null,fee=snapshot.markets[name]?.fee;
      const cut=integer(gross)&&money(fee)&&fee<1?Math.floor(gross*fee):null;
      const net=integer(cost)&&integer(gross)&&integer(cut)?gross-cut-cost:null;
      return [name,{ask,target,cost,gross,cut,net,ingredients,missing:ingredients.filter(row=>row.cost==null),
        estimated:ingredients.some(row=>row.source==='auction'),thin:ingredients.some(row=>row.thin),
        suspicious:assessment.suspicious,profitable:net!==null&&net>0,orders:stats?.listings??null}];
    }));
    return {...recipe,output:recipe.output?{...recipe.output,...meta}:null,outputId,crafts,yieldUnits,validYield,variableYield:validYield&&yieldMin!==yieldMax,blocked,markets,
      bestNet:Math.max(...MARKET_NAMES.map(name=>markets[name].net??-Infinity)),matched:MARKET_NAMES.some(name=>markets[name].profitable)};
  });
}

export function filterCommerce(rows,{search='',profession='all',onlyMatches=false,requirements='all'}={}) {
  const query=search.trim().toLocaleLowerCase();
  return rows.filter(row=>{
    if(profession!=='all'&&row.profession!==profession)return false;
    if(onlyMatches&&!row.matched)return false;
    if(requirements==='special'&&!row.conditions?.length)return false;
    if(requirements==='plain'&&(row.conditions?.length||row.unverified))return false;
    if(!query)return true;
    const text=[row.name,row.id,row.output?.name,row.profession,...(row.reagents||[]).map(x=>x.name),...(row.vendor?.offers||[]).flatMap(x=>[x.npc,x.zone]),...(row.conditions||[])].join(' ').toLocaleLowerCase();
    return text.includes(query);
  });
}

export function sortCommerce(rows,key='bestNet',direction=-1) {
  const value=row=>{
    if(key==='name'||key==='profession')return row[key]||'';
    if(key==='vendorBuy')return row.quote?.unitCopper??null;
    if(key==='vendorSell')return row.vendor?.sellCopper??null;
    if(key==='skill')return row.skill??null;
    if(key==='bestNet')return Number.isFinite(row.bestNet)?row.bestNet:null;
    const [market,field]=key.split(':');return row.markets?.[market]?.[field]??null;
  };
  return [...rows].sort((a,b)=>{
    const av=value(a),bv=value(b);
    if(av===null||bv===null)return av===bv?a.name.localeCompare(b.name):av===null?1:-1;
    const compared=typeof av==='string'?av.localeCompare(bv):av-bv;
    return compared*direction||a.name.localeCompare(b.name)||String(a.id).localeCompare(String(b.id));
  });
}
