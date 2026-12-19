import {vendorRows,recipeRows,filterCommerce,sortCommerce} from './commerce-model.js?v=20261220-commerce1';
import {moneyNode,formatCount,formatTime} from './ui-money.js?v=20261220-commerce1';
const MARKETS=['alliance','horde','neutral'],LABELS={alliance:'Alliance',horde:'Horde',neutral:'Blackwater'};
const node=(tag,cls,text)=>{const element=document.createElement(tag);if(cls)element.className=cls;if(text!=null)element.textContent=text;return element;};
const button=(text,action,cls='arb-button')=>{const element=node('button',cls,text);element.type='button';element.addEventListener('click',action);return element;};
const known=value=>typeof value==='number'&&Number.isFinite(value);
function priced(label,value,cls='') {const line=node('div','commerce-price '+cls);if(label)line.append(node('small','arb-muted',label));line.append(known(value)?moneyNode(Math.ceil(value)):node('span','arb-muted','Unknown'));return line;}
function external(url,text) {let parsed;try{parsed=new URL(url);}catch{return node('span','',text);}if(parsed.protocol!=='https:'||!['www.azebott.com','auctionhouse.tk.gg','foreverdb.net','github.com','www.wowhead.com'].includes(parsed.hostname))return node('span','',text);const link=node('a','',text);link.href=parsed.href;link.target='_blank';link.rel='noopener noreferrer';return link;}

export function createCommerceViews({itemName,beforeRender=()=>{},onMetadata=()=>{}}) {
  let snapshot,reference,version='',request=null,active='vendor',search='',revision=0;
  const states={};
  function select(host,caption,values,value,change) {
    const label=node('label','',caption),input=node('select');
    input.setAttribute('aria-label',caption);
    for(const [key,text] of values){const option=node('option','',text);option.value=key;input.append(option);}
    input.value=value;input.addEventListener('change',change);label.append(input);host.append(label);return input;
  }
  function setup(kind) {
    const root=document.getElementById(`arb-${kind}-root`),title=node('h3','',kind==='vendor'?'Vendor desk':'Profession desk');
    const intro=node('p','arb-muted',kind==='vendor'?'Base vendor prices are normalized per item. Green outlines mark vendor purchases below that AH’s minimum ask; net figures also subtract its AH cut.':'Compare one recipe at a time across all three markets. Each AH supplies its own reagents; missing prices remain unknown.');
    const controls=node('div','commerce-controls'),status=node('p','arb-message'),coverage=node('p','arb-muted commerce-coverage');status.setAttribute('role','status');
    const state={kind,root,status,coverage,page:0,sort:'bestNet',direction:-1,cacheKey:'',renderKey:'',rows:[]};states[kind]=state;
    state.side=select(controls,'Vendor access',[['alliance','Alliance + neutral vendors'],['horde','Horde + neutral vendors'],['any','All vendors']], 'alliance',()=>reset(state));
    if(kind==='vendor') {
      state.requirements=select(controls,'Conditions',[['all','All conditions'],['special','With special conditions (!)'],['plain','No reported conditions']], 'all',()=>reset(state));
      state.scope=select(controls,'Items',[['market','Listed on at least one AH'],['all','Entire vendor catalog']], 'market',()=>reset(state));
    } else {
      state.profession=select(controls,'Profession',[['all','All professions']], 'all',()=>reset(state));
      state.materials=select(controls,'Materials',[['vendor','AH + unrestricted vendors'],['auction','AH only']], 'vendor',()=>reset(state));
      const label=node('label','','Crafts'),input=node('input');input.type='number';input.min='1';input.max='10000';input.value='1';input.setAttribute('aria-label','Number of crafts');
      let timer;input.addEventListener('input',()=>{clearTimeout(timer);timer=setTimeout(()=>reset(state),150);});label.append(input);controls.append(label);state.crafts=input;
      state.basis=select(controls,'Resale price',[['conservative','Conservative price reference'],['ask','Current minimum ask']], 'conservative',()=>reset(state));
    }
    const sortOptions=[['bestNet','Best net after AH cut'],['name','Name'],...(kind==='vendor'?[['vendorBuy','Vendor buy price'],['vendorSell','Vendor sell value']]:[['profession','Profession'],['skill','Required skill']]),...MARKETS.flatMap(name=>[[`${name}:ask`,`${LABELS[name]} · AH price`],[`${name}:net`,`${LABELS[name]} · net`],...(kind==='profession'?[[`${name}:cost`,`${LABELS[name]} · material cost`]]:[])])];
    state.sortSelect=select(controls,'Sort',sortOptions,'bestNet',()=>{state.sort=state.sortSelect.value;state.direction=['name','profession','skill','vendorBuy','vendorSell'].includes(state.sort)||state.sort.endsWith(':ask')||state.sort.endsWith(':cost')?1:-1;reset(state);});
    const matchLabel=node('label','arb-check'),match=node('input');match.type='checkbox';match.addEventListener('change',()=>reset(state));matchLabel.append(match,document.createTextNode(kind==='vendor'?'Only vendor-cheaper matches':'Only positive net estimates'));controls.append(matchLabel);state.matches=match;
    const retry=button('Retry reference data',()=>{version='';request=null;update(snapshot,search,active);});retry.hidden=true;state.retry=retry;
    const wrap=node('div','arb-table-wrap');wrap.tabIndex=0;wrap.setAttribute('aria-label',kind==='vendor'?'Vendor prices across three markets':'Profession costs and proceeds across three markets');
    const table=node('table','arb-table commerce-table'),head=node('thead'),heading=node('tr'),body=node('tbody');body.id=`arb-${kind}-rows`;state.body=body;state.heading=heading;
    const headers=kind==='vendor'?[['Item / purchase conditions','name'],['Vendor sells to you','vendorBuy'],['Vendor pays you','vendorSell']]:[['Recipe / crafted item','name'],['Skill / yield','skill']];
    for(const [text,key] of headers){const cell=node('th');cell.scope='col';cell.dataset.sortKey=key;cell.append(button(text,()=>{state.direction=state.sort===key?-state.direction:1;state.sort=key;state.sortSelect.value=key;reset(state);},''));heading.append(cell);}
    for(const market of MARKETS){const cell=node('th',`market-${market}`);cell.scope='col';cell.dataset.market=market;cell.append(button(LABELS[market],()=>{const key=market+':ask';state.direction=state.sort===key?-state.direction:1;state.sort=key;state.sortSelect.value=key;reset(state);},''));cell.append(button('Net',()=>{const key=market+':net';state.direction=state.sort===key?-state.direction:-1;state.sort=key;state.sortSelect.value=key;reset(state);},'arb-secondary-sort'));heading.append(cell);}
    head.append(heading);table.append(head,body);wrap.append(table);
    const pager=node('div','arb-pagination'),pageLabel=node('span'),pagerButtons=node('div');state.pageLabel=pageLabel;
    state.previous=button('Previous',()=>{state.page--;render(state);});state.next=button('Next',()=>{state.page++;render(state);});pagerButtons.append(state.previous,state.next);pager.append(pageLabel,pagerButtons);
    const note=node('p','arb-muted commerce-footnote',kind==='vendor'?'Prices are base prices for a whole vendor purchase; reputation discounts are not assumed. ! shows purchase/access/stock conditions; ? marks incomplete or unverified source data. AH listings do not prove a sale.':'Net is per selected crafting batch, after the AH cut and before deposits, expiry losses, travel, tools or learning costs. Variable yields use the minimum output. Vendor packs are bought whole; leftovers have zero value in this estimate. AH costs are minimum-ask estimates, not confirmed fills.');
    root.append(title,intro,controls,status,retry,coverage,wrap,pager,note);return state;
  }
  setup('vendor');setup('profession');
  function reset(state){state.page=0;render(state);}
  function metadataReady() {
    onMetadata(reference.items||{});
    const previous=states.profession.profession.value;
    states.profession.profession.replaceChildren();
    for(const name of ['all',...[...new Set(reference.recipes.map(row=>row.profession))].sort()]){const option=node('option','',name==='all'?'All professions':name);option.value=name;states.profession.profession.append(option);}
    states.profession.profession.value=[...states.profession.profession.options].some(x=>x.value===previous)?previous:'all';
  }
  async function load() {
    const requested=snapshot.commerce?.version||snapshot.fingerprint||'reference';if(reference&&version===requested)return;
    if(request)return request;
    const current=++revision;
    request=(async()=>{
      const path=snapshot.commerce?.url==='data/commerce.json.gz'?snapshot.commerce.url:'data/commerce.json.gz';
      const compressed=typeof DecompressionStream!=='undefined';
      const response=await fetch((compressed?path:path.replace(/\.gz$/,''))+'?v='+encodeURIComponent(requested),{cache:'no-cache',signal:AbortSignal.timeout(30000)});
      if(!response.ok)throw new Error('Vendor/recipe reference data is not available yet.');
      const value=!compressed||response.headers.get('Content-Encoding')?.includes('gzip')?await response.json():await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).json();
      if(value.schemaVersion!==1||value.game!=='Forever'||!Array.isArray(value.recipes)||!value.vendors||!value.vendorIndex)throw new Error('Unsupported vendor/recipe reference data.');
      if(current!==revision)return;reference=value;version=requested;metadataReady();
    })().finally(()=>{if(current===revision)request=null;});
    return request;
  }
  function td(row,value,cls=''){const cell=node('td',cls);if(value instanceof Node)cell.append(value);else cell.textContent=value??'—';row.append(cell);return cell;}
  function detailsButton(row,record,state) {
    let detail;
    const control=button(record.conditions?.length?'!':'Details',()=>{
      if(detail?.isConnected){detail.remove();control.setAttribute('aria-expanded','false');return;}
      detail=node('tr','commerce-detail-row');const content=td(detail,'');content.colSpan=state.kind==='vendor'?6:5;
      content.append(state.kind==='vendor'?vendorDetails(record):recipeDetails(record));row.after(detail);control.setAttribute('aria-expanded','true');
    },record.conditions?.length?'commerce-condition':'arb-text-button');
    control.setAttribute('aria-label',`${state.kind==='vendor'?'Vendor requirements':'Recipe details'} for ${record.name}`);control.setAttribute('aria-expanded','false');return control;
  }
  function vendorDetails(row) {
    const host=node('div','commerce-details');host.append(node('h4','',row.name+' · vendors and purchase conditions'));
    if(!row.vendor){host.append(node('p','arb-muted','This item is in the vendor index, but its detailed prices and purchase conditions have not been collected yet.'));return host;}
    const vendor=row.vendor;
    host.append(node('p','',`Recorded ${formatTime(Date.parse(vendor.checkedAt))} · ${vendor.vendorCount??'?'} vendors${vendor.grouped?' · large seller lists are grouped by zone':''}. Stock is not live.`));
    if(vendor.purchaseRequirements.length)host.append(node('p','commerce-warning',vendor.purchaseRequirements.join(' · ')));
    if(vendor.useRequirements.length)host.append(node('p','arb-muted',vendor.useRequirements.join(' · ')+' (use/learn requirements, not assumed purchase gates)'));
    for(const offer of vendor.offers) {
      const card=node('div','commerce-offer');card.append(node('strong','',`${offer.npc||offer.zone||'Vendor group'} · ${offer.faction}${offer.zone&&offer.npc?' · '+offer.zone:''}`));
      const cost=priced('One purchase',offer.bundleCopper);cost.append(node('small','arb-muted',` / ${offer.bundleQuantity??'?'} units`));card.append(cost);
      for(const currency of [...offer.currencies,...offer.tokens])card.append(node('p','',`${currency.quantity??'?'} × ${currency.name}`));
      if(offer.requirements.length)card.append(node('p','commerce-warning','! '+offer.requirements.join(' · ')));
      card.append(node('small','arb-muted',`${offer.confidence} · ${offer.statedBy.join(', ')}${offer.disputed?' · price disputed':''}${offer.limited===true?' · reported stock cap '+(offer.stock??'unknown'):''}`));
      if(offer.url)card.append(external(offer.url,'Vendor reference ↗'));host.append(card);
      if(offer.ruleSource)card.append(external(offer.ruleSource,'Purchase mechanism verified ↗'));
    }
    host.append(external(vendor.url,'Item source and full provenance ↗'));return host;
  }
  function recipeDetails(row) {
    const host=node('div','commerce-details');host.append(node('h4','',row.name+' · materials and requirements'));
    host.append(node('p','arb-muted',`Profession: ${row.profession} · required skill ${row.skill??'unknown'} · ${row.details?'detailed recipe checked':'extra recipe requirements not yet checked'}`));
    if(row.variant)host.append(node('p','commerce-warning','! Alternate source formula: the catalogs disagree on reagents. Verify this recipe in game before buying materials.'));
    if(!row.validYield)host.append(node('p','commerce-warning','Output yield is not a confirmed whole-number range; resale profit remains unknown.'));
    if(row.specialization)host.append(node('p','commerce-warning','Specialization: '+row.specialization));
    if(row.cooldownSeconds)host.append(node('p','commerce-warning',`Cooldown: ${formatCount(row.cooldownSeconds/3600)} hours`));
    if(row.tools?.length)host.append(node('p','','Tools / stations: '+row.tools.join(', ')));
    if(row.variableYield)host.append(node('p','commerce-warning',`Variable yield ${row.yieldMin}–${row.yieldMax}; comparison uses ${row.yieldMin}.`));
    if(row.blocked||!row.output)host.append(node('p','commerce-warning',row.blocked?'Output binding prevents normal AH resale.':'This recipe produces a service/enchantment rather than a priced auction item.'));
    for(const market of MARKETS) {
      const block=node('section',`commerce-materials market-${market}`);block.append(node('h4','',LABELS[market]+' · reagent estimate'));
      for(const ingredient of row.markets[market].ingredients) {
        const line=node('div');const link=node('a','',`${ingredient.quantity} × ${ingredient.name}`);link.href=`#arbitrage/item/${ingredient.id}`;line.append(link,priced('',ingredient.cost));
        line.append(node('small','arb-muted',ingredient.source==='vendor'?`Vendor: ${ingredient.quote.packs} whole purchase(s) · ${ingredient.quote.leftover} leftover · ${ingredient.quote.offer.npc||ingredient.quote.offer.zone||'vendor group'}`:ingredient.reason));block.append(line);
      }
      host.append(block);
    }
    if(row.learnedFrom?.length)host.append(node('p','arb-muted','Learned from: '+row.learnedFrom.slice(0,10).map(source=>`${source.kind||'source'}: ${source.entityName||source.npc||source.zone||'not named'}${source.requirements.length?' ('+source.requirements.join(', ')+')':''}`).join(' · ')));
    host.append(external(row.url,'Recipe source ↗'));return host;
  }
  function render(state) {
    if(!snapshot||!reference)return;
    state.retry.hidden=true;
    const opts={side:state.side.value,crafts:state.crafts?Math.max(1,Math.min(10000,Math.floor(Number(state.crafts.value)||1))):1,
      vendorMaterials:state.materials?.value==='vendor',conservative:state.basis?.value!=='ask',marketOnly:state.scope?.value!=='all'};
    const key=JSON.stringify([snapshot.fingerprint,snapshot.fetchedAt,version,opts]);
    const renderKey=JSON.stringify([key,search,state.profession?.value,state.matches.checked,state.requirements?.value,state.sort,state.direction,state.page]);
    if(state.renderKey===renderKey){state.status.textContent=state.resultStatus;return;}
    beforeRender();state.renderKey=renderKey;
    for(const header of state.heading.children){const sorted=header.dataset.sortKey===state.sort||state.sort.startsWith(header.dataset.market+':');if(sorted)header.setAttribute('aria-sort',state.direction===1?'ascending':'descending');else header.removeAttribute('aria-sort');}
    if(state.cacheKey!==key){state.rows=state.kind==='vendor'?vendorRows(snapshot,reference,opts):recipeRows(snapshot,reference,opts);state.cacheKey=key;}
    const filtered=filterCommerce(state.rows,{search,profession:state.profession?.value||'all',onlyMatches:state.matches.checked,requirements:state.requirements?.value||'all'});
    const sorted=sortCommerce(filtered,state.sort,state.direction),pages=Math.max(1,Math.ceil(sorted.length/50));state.page=Math.max(0,Math.min(state.page,pages-1));
    const fragment=document.createDocumentFragment();
    for(const record of sorted.slice(state.page*50,(state.page+1)*50)) {
      const row=node('tr');row.dataset.commerceId=record.id;
      const identity=td(row,'','commerce-name'),meta=state.kind==='vendor'?{id:record.id,name:record.name}:{id:record.outputId,name:record.name,chartKey:record.id};
      if(meta.id)identity.append(itemName(meta));else identity.append(node('strong','',record.name));
      identity.append(detailsButton(row,record,state));
      if(record.unverified)identity.append(node('small','commerce-warning','? Source details incomplete / unverified'));
      if(state.kind==='vendor') {
        const buy=td(row,'');buy.append(priced('Per unit',record.quote?.unitCopper));
        if(!record.quote&&record.vendor?.offers?.some(o=>o.mechanism==='auction'))buy.append(node('small','commerce-warning','Bidding; no fixed buy price'));
        if(record.quote){buy.append(priced(`${record.quote.packQuantity} units per purchase`,record.quote.packCopper));if(record.quote.conditional)buy.append(node('small','commerce-warning','Conditional vendor access'));}
        td(row,priced('Per item',record.vendor?.sellCopper));
      } else {
        const facts=td(row,'');facts.append(node('strong','',record.profession),node('small','arb-muted',`Skill ${record.skill??'?'} · ${record.validYield?record.yieldMin+(record.variableYield?'–'+record.yieldMax:''):'unknown'} output / craft`));
        if(record.output)facts.append(node('small','arb-muted',record.output.name));
        if(!record.details||record.specialization||record.cooldownSeconds)facts.append(node('small','commerce-warning','! Check recipe requirements'));
        if(record.variant)facts.append(node('small','commerce-warning','! Alternate source formula'));
      }
      for(const market of MARKETS) {
        const value=record.markets[market],match=state.kind==='vendor'?value.cheaper:value.profitable;
        const cell=td(row,'',`market-${market}${match?' commerce-match':''}`);
        cell.append(priced('AH / unit',value.ask));
        if(state.kind==='profession'){cell.append(priced('Materials / batch',value.cost));if(value.target!==value.ask&&known(value.target))cell.append(priced('Resale reference / unit',value.target));}
        cell.append(priced(state.kind==='vendor'?`Net / ${record.quote?.packQuantity||'?'} units`:'Net / batch',value.net,known(value.net)?value.net>0?'commerce-positive':'commerce-negative':''));
        cell.append(node('small','arb-muted',`${formatCount(value.orders)} orders${state.kind==='vendor'?' · '+formatCount(value.stock)+' units':''}`));
        if(value.suspicious)cell.append(node('small','commerce-warning','! Inflated / unsupported output ask'));
        if(state.kind==='profession'&&value.estimated)cell.append(node('small',value.thin?'commerce-warning':'arb-muted',value.thin?'! Thin / unchecked reagent depth':'Minimum-ask material estimate'));
        if(state.kind==='profession'&&value.missing.length)cell.append(node('small','commerce-warning',`${value.missing.length} missing reagent price(s)`));
      }
      fragment.append(row);
    }
    if(!sorted.length){const row=node('tr');const cell=td(row,'No entries match these filters.');cell.colSpan=state.kind==='vendor'?6:5;fragment.append(row);}
    state.body.replaceChildren(fragment);state.resultStatus=`${formatCount(sorted.length)} matching ${state.kind==='vendor'?'items':'recipes'}`;state.status.textContent=state.resultStatus;
    const c=reference.coverage||{};state.coverage.replaceChildren(document.createTextNode(`Reference checked ${formatTime(Date.parse(reference.checkedAt))} · ${c.marketVendorDetails??0}/${c.marketVendorCandidates??0} listed vendor items checked · ${c.detailedRecipes??0}/${c.recipes??0} recipe details checked. `),external('https://www.azebott.com','Azebott'),document.createTextNode(' · '),external('https://foreverdb.net','ForeverDB.net'),document.createTextNode(' · '),external('https://auctionhouse.tk.gg/data/','AuctionHouse · data sources'));
    if(reference.warnings?.length||!c.vendorListComplete||!c.recipeListComplete)state.coverage.append(node('span','commerce-warning',' Reference coverage is incomplete; cached records remain available.'));
    state.pageLabel.textContent=`Page ${state.page+1} of ${pages} · 50 rows per page`;state.previous.disabled=state.page===0;state.next.disabled=state.page>=pages-1;
  }
  async function update(nextSnapshot,nextSearch,kind) {
    snapshot=nextSnapshot;search=nextSearch;active=kind;if(!states[kind])return;
    const state=states[kind];state.status.textContent='Loading stored vendor and recipe reference…';
    try {await load();if(active===kind)render(state);}catch(error){state.status.textContent=error.message;state.retry.hidden=false;}
  }
  return {update,search(value){search=value;const state=states[active];if(state)reset(state);}};
}
