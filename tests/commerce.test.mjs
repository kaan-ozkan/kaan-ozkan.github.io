import test from 'node:test';
import assert from 'node:assert/strict';
import {vendorQuote,vendorRows,recipeRows,filterCommerce,sortCommerce,purchaseConditions} from '../assets/commerce-model.js';
import {makeCommerceFixture} from './fixtures/commerce-fixture.mjs';
import {FIELDS} from './fixtures/workspace-fixture.mjs';
const setup=()=>makeCommerceFixture();
test('vendor prices distinguish bundle, per-unit sell and AH fees in all three markets',()=>{
 const {snapshot,reference}=setup(),row=vendorRows(snapshot,reference).find(r=>r.id===159);
 assert.equal(row.quote.unitCopper,5);assert.equal(row.vendor.sellCopper,1);
 assert.equal(row.markets.alliance.net,165);assert.equal(row.markets.neutral.net,9);
 assert.ok(row.markets.alliance.cheaper);assert.equal(row.quote.packQuantity,5);
});
test('material purchases charge whole vendor bundles and do not value leftovers',()=>{
 const {snapshot,reference}=setup(),row=recipeRows(snapshot,reference,{conservative:false})[0];
 assert.equal(row.markets.alliance.cost,51);assert.equal(row.markets.alliance.net,329);
 assert.equal(row.markets.alliance.ingredients[1].quote.leftover,4);
 assert.equal(row.yieldUnits,2);assert.ok(row.variableYield);
 const batch=recipeRows(snapshot,reference,{crafts:5,conservative:false})[0];
 assert.equal(batch.markets.alliance.cost,155);assert.equal(batch.markets.alliance.net,1745);
 assert.equal(batch.markets.neutral.cut,270);
});
test('recipe quantity and AH-only controls affect costs independently',()=>{
 const {snapshot,reference}=setup();
 assert.equal(recipeRows(snapshot,reference,{vendorMaterials:false,conservative:false})[0].markets.alliance.cost,66);
 // AH is cheaper for one water (10c) than a whole pack (25c).
 snapshot.markets.alliance.rows.find(r=>r[0]===159)[FIELDS.indexOf('ask')+1]=10;
 assert.equal(recipeRows(structuredClone(snapshot),reference)[0].markets.alliance.ingredients[1].source,'auction');
});
test('restricted, uncertain, limited and barter vendors cannot silently supply cheap crafting materials',()=>{
 const {reference}=setup(),vendor=reference.vendors[159];
 for(const patch of [{currencies:[{name:'Favor',quantity:3}],bundleCopper:0},{tokens:[{id:99,quantity:2}],bundleCopper:0},{mechanism:'auction'},{limited:true},{confidence:'single'},{disputed:true},{requirements:['Reputation: Honored']},{faction:'horde'}]) {
   const value={...vendor,offers:[{...vendor.offers[0],...patch}]};
   assert.equal(vendorQuote(value,{materials:true,side:'alliance'}),null,JSON.stringify(patch));
 }
 assert.equal(vendorQuote({...vendor,purchaseRequirements:['PvP rank 4']},{materials:true}),null);
 assert.equal(vendorQuote({...vendor,bind:'bop'}),null);
 assert.ok(purchaseConditions(reference.vendors[2320]).length);
});
test('unknown prices and insufficient stock are unknown, never free',()=>{
 const {snapshot,reference}=setup();
 assert.equal(recipeRows(snapshot,reference)[1].markets.alliance.net,null);
 snapshot.markets.alliance.rows.find(r=>r[0]===2589)[FIELDS.indexOf('listed')+1]=0;
 const row=recipeRows(structuredClone(snapshot),reference)[0].markets.alliance;
 assert.equal(row.cost,null);assert.equal(row.net,null);assert.ok(row.missing.length);
});
test('duplicate reagents are combined before rounding vendor packs',()=>{
 const {snapshot,reference}=setup();
 reference.recipes[0].reagents=[{id:159,name:'Water',quantity:3},{id:159,name:'Water',quantity:3}];
 const row=recipeRows(snapshot,reference,{conservative:false})[0].markets.alliance;
 assert.equal(row.ingredients.length,1);assert.equal(row.cost,50);assert.equal(row.ingredients[0].quote.leftover,4);
});
test('AH fractional unit asks use conservative copper rounding and flag unchecked depth',()=>{
 const {snapshot,reference}=setup();reference.recipes[0].reagents=[{id:2589,name:'Linen Cloth',quantity:3}];
 const stats=snapshot.markets.alliance.rows.find(r=>r[0]===2589);stats[FIELDS.indexOf('ask')+1]=26.1;stats[FIELDS.indexOf('depth5')+1]=1;
 const row=recipeRows(snapshot,reference)[0].markets.alliance;
 assert.equal(row.cost,79);assert.ok(row.thin);assert.ok(row.estimated);
});
test('binding, unknown yields and enchantment services do not acquire fictitious resale profit',()=>{
 for(const mutate of [r=>r.yieldMin=2.5,r=>r.output=null,r=>r.yieldMax=null]){
   const {snapshot,reference}=setup();mutate(reference.recipes[0]);assert.equal(recipeRows(snapshot,reference)[0].markets.alliance.net,null);
 }
 const {snapshot,reference}=setup();reference.items[1251].bind='bop';assert.equal(recipeRows(snapshot,reference)[0].markets.alliance.net,null);
});
test('an unsupported 999g output is not a conservative crafting profit',()=>{
 const {snapshot,reference}=setup();reference.recipes[0].output={id:900002,name:'Inflated 999 Gold Test'};
 const record=snapshot.markets.neutral.rows.find(r=>r[0]===900002);
 for(const field of ['lastSoldP','lastSoldT','open24','open7d','vol24'])record[FIELDS.indexOf(field)+1]=null;
 record[FIELDS.indexOf('listings')+1]=1;
 delete snapshot.markets.neutral.historyStats[900002];
 const safe=recipeRows(snapshot,reference)[0].markets.neutral;assert.ok(safe.suspicious);assert.equal(safe.net,null);
 assert.ok(recipeRows(snapshot,reference,{conservative:false})[0].markets.neutral.net>0,'Current-ask mode remains an explicit scenario');
});
test('filters search reagents and NPCs, positive results and requirements; unknown prices sort last',()=>{
 const {snapshot,reference}=setup(),vendors=vendorRows(snapshot,reference),recipes=recipeRows(snapshot,reference);
 assert.equal(filterCommerce(vendors,{requirements:'special'}).length,1);
 assert.equal(filterCommerce(vendors,{search:'Tharynn'}).length,2);
 assert.equal(filterCommerce(recipes,{search:'Linen Cloth',profession:'First Aid',onlyMatches:true}).length,1);
 assert.equal(sortCommerce(recipes,'alliance:net',1).at(-1).id,1234);
});
