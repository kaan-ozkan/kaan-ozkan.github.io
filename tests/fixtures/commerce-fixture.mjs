import {makeWorkspaceFixture,FIELDS} from './workspace-fixture.mjs';
export function makeCommerceFixture() {
  const snapshot=makeWorkspaceFixture();
  function add(id,name,prices,stock=1000) {
    snapshot.items[id]={name,category:'Trade Goods',quality:'COMMON'};
    for(const [index,market] of Object.values(snapshot.markets).entries()) {
      const stats={ask:prices[index],listed:stock,listings:20,depth5:stock,median:prices[index],lastSoldP:prices[index],vol24:100,sure24:90,flowHours:24,lastSoldT:market.snapshot};
      market.rows.push([id,...FIELDS.map(key=>stats[key]??null)]);
    }
  }
  add(159,'Refreshing Spring Water',[40,18,8]);add(2320,'Coarse Thread',[25,30,20]);add(1251,'Linen Bandage',[200,250,180]);
  const offer={kind:'vendor',entityKind:'npc',entityId:66,entityName:'Tharynn Bouden',npc:'Tharynn Bouden',npcId:66,zone:'Elwynn Forest',faction:'both',bundleCopper:25,bundleQuantity:5,currencies:[],tokens:[],requirements:[],limited:false,stock:null,grouped:1,disputed:false,confidence:'official',statedBy:['ingame-scan'],url:'https://www.azebott.com/npc/66'};
  const water={id:159,name:'Refreshing Spring Water',quality:'COMMON',bind:'none',sellCopper:1,bundleCopper:25,bundleQuantity:5,vendorCount:1,limitedVendorCount:0,offers:[offer],purchaseRequirements:[],useRequirements:[],checkedAt:snapshot.fetchedAt,url:'https://www.azebott.com/item/159'};
  const thread={...water,id:2320,name:'Coarse Thread',sellCopper:2,bundleCopper:10,bundleQuantity:1,limitedVendorCount:1,offers:[{...offer,bundleCopper:10,bundleQuantity:1,limited:true,stock:1,requirements:['Limited vendor stock','Reputation: Test · Honored']}]};
  const recipes=[{id:3275,name:'Linen Bandage',profession:'First Aid',skill:1,output:{id:1251,name:'Linen Bandage'},yieldMin:2,yieldMax:3,reagents:[{id:2589,name:'Linen Cloth',quantity:1},{id:159,name:'Refreshing Spring Water',quantity:1}],tools:[],learnedFrom:[],details:true,checkedAt:snapshot.fetchedAt,url:'https://www.azebott.com/recipe/3275'},
    {id:1234,name:'Unknown reagent test',profession:'Tailoring',output:{id:3427,name:'Stylish Black Shirt'},yieldMin:1,yieldMax:1,reagents:[{id:999999,name:'Unknown material',quantity:1}],details:false,tools:[],learnedFrom:[],url:'https://www.azebott.com/recipe/1234'}];
  const reference={schemaVersion:1,game:'Forever',checkedAt:snapshot.fetchedAt,items:{...snapshot.items},vendorIndex:{159:{id:159,name:water.name},2320:{id:2320,name:thread.name}},vendors:{159:water,2320:thread},recipes,warnings:[],coverage:{marketVendorCandidates:2,marketVendorDetails:2,recipes:2,detailedRecipes:1,vendorListComplete:true,recipeListComplete:true}};
  snapshot.commerce={version:snapshot.fetchedAt,url:'data/commerce.json.gz'};
  return {snapshot,reference};
}
