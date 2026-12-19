"""Cached Forever vendor/recipe reference data, separate from hourly AH observations."""
from __future__ import annotations
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime,timezone
import gzip
import hashlib
import json
from pathlib import Path
import threading
import time
from urllib.parse import urlencode
from urllib.request import Request,urlopen
from urllib.error import HTTPError

ROOT=Path(__file__).resolve().parents[1]
BASE='https://www.azebott.com/api/v1'
AH_RECIPES='https://auctionhouse.tk.gg/api/recipes'
SEED=ROOT/'collector/reference/commerce-seed.json.gz'
LIMIT=32_000_000
NPC_RULES=json.loads((ROOT/'collector/reference/commerce-rules.json').read_text(encoding='utf-8'))['npcs']
CREDITS=[{'name':'Azebott · Forever item and profession API','url':'https://www.azebott.com/api/v1/openapi.json'},
 {'name':'AuctionHouse recipe catalog','url':'https://auctionhouse.tk.gg/data/'},
 {'name':'ForeverDB.net · player-recorded vendor and profession facts','url':'https://foreverdb.net'},
 {'name':'Efficient Games / EG Link · CC BY 4.0','url':'https://github.com/JIVESCORP/eg-link-output-wowf'},
 {'name':'Upstream source attribution and confidence are retained on each record','url':'https://www.azebott.com/'}]

def utc():return datetime.now(timezone.utc).isoformat()
def copper(value):
    if isinstance(value,dict):value=value.get('copper')
    return value if type(value) is int and 0<=value<=10**12 else None
def identity(value):
    if isinstance(value,dict):value=value.get('key',value.get('item_id',value.get('id')))
    text=str(value)
    return int(text) if text.isdigit() and 0<int(text)<=10_000_000 else None
def fresh(stamp,seconds):
    try:return 0<=time.time()-datetime.fromisoformat(stamp.replace('Z','+00:00')).timestamp()<seconds
    except (ValueError,TypeError,AttributeError):return False
def atomic(path,value,compressed=False):
    path=Path(path);path.parent.mkdir(parents=True,exist_ok=True)
    raw=json.dumps(value,ensure_ascii=False,separators=(',',':'),sort_keys=True,allow_nan=False).encode()
    if compressed:raw=gzip.compress(raw,compresslevel=6,mtime=0)
    if path.exists() and path.read_bytes()==raw:return False
    temporary=path.with_suffix(path.suffix+'.tmp');temporary.write_bytes(raw);temporary.replace(path);return True
def read(path):
    path=Path(path)
    if path.suffix=='.gz':
        with gzip.open(path,'rb') as stream:raw=stream.read(LIMIT+1)
    else:raw=path.read_bytes()
    if len(raw)>LIMIT:raise ValueError('Reference cache exceeds limit')
    return json.loads(raw)
def empty():return {'schemaVersion':1,'game':'Forever','vendorIndex':{},'vendors':{},'recipes':{},'items':{},'warnings':[]}
def load_cache(path,seed=SEED):
    result=empty()
    for source in (seed,Path(path)):
        if source is None or not Path(source).exists():continue
        try:
            data=read(source)
            if data.get('schemaVersion')!=1 or data.get('game')!='Forever':continue
            for key in ('vendorIndex','vendors','recipes','items'):
                if not isinstance(data.get(key),dict):raise ValueError('Invalid reference cache')
            for key in ('vendorIndex','vendors','recipes','items'):
                for item_id,row in data[key].items():
                    previous=result[key].get(item_id)
                    if previous is None or row.get('checkedAt','')>=previous.get('checkedAt',''):result[key][item_id]=row
            for key in ('indexCheckedAt','vendorListComplete','recipeListComplete','sourceVersion'):
                if data.get('indexCheckedAt','')>=result.get('indexCheckedAt','') and key in data:result[key]=data[key]
            for key in ('ahCheckedAt','updatedAt'):
                if data.get(key,'')>result.get(key,''):result[key]=data[key]
        except (OSError,ValueError,TypeError):result['warnings'].append('A reference cache was unreadable; retained other available records.')
    return result

def item_ref(raw):
    item_id=identity(raw)
    if item_id is None:return None
    icon=raw.get('icon')
    return {'id':item_id,'name':str(raw.get('name',f'Item #{item_id}'))[:240],
      'quality':str(raw.get('quality','common')).upper(),'icon':f'https://render.worldofwarcraft.com/forever-us/icons/56/{icon}.jpg' if type(icon)is int and icon>0 else None}

def normalize_source(source,pack=None):
    cost=source.get('cost') or {};seller=source.get('from') or {};zone=source.get('zone') or {}
    requirements=[]
    if source.get('reputation'):
        rep=source['reputation'];requirements.append(f"Reputation: {rep.get('name') or '#'+str(rep.get('faction_id'))} · {rep.get('standing','unknown')}")
    if source.get('profession') or source.get('required_skill'):
        requirements.append(f"Reported vendor skill: {source.get('profession') or 'unknown'} {source.get('required_skill') or ''}".strip())
    if source.get('instance'):requirements.append('Vendor inside an instance')
    currencies=[{'id':(x.get('currency') or x).get('id',x.get('currency_id')),'name':str((x.get('currency') or x).get('name','Currency'))[:180],'quantity':x.get('qty',x.get('amount',x.get('quantity')))} for x in cost.get('currencies',[])]
    tokens=[{'id':identity(x.get('item',x)),'name':str((x.get('item') or x).get('name','Item'))[:180],'quantity':x.get('qty',x.get('count',x.get('quantity')))} for x in cost.get('items',[])]
    if currencies or tokens:requirements.append('Special currency / item exchange')
    if source.get('limited_supply') is True:requirements.append('Limited vendor stock')
    side=source.get('faction','unknown')
    if side in ('alliance','horde'):requirements.append(side.title()+' vendor access')
    entity_id=identity(seller);entity_kind=seller.get('kind')
    rule=NPC_RULES.get(str(entity_id),{}) if entity_kind=='npc' else {}
    if rule.get('requirement'):requirements.append(rule['requirement'])
    return {'kind':source.get('kind'),'entityKind':entity_kind,'entityId':entity_id,'entityName':seller.get('name'),
       'npcId':entity_id if entity_kind=='npc' else None,'npc':str(seller.get('name',''))[:180] or None,'zone':str(zone.get('name',''))[:180] or None,
       'faction':side,'bundleCopper':None if rule.get('mechanism')=='auction' else copper(cost.get('money')),'bundleQuantity':pack,'currencies':currencies,'tokens':tokens,
       'mechanism':rule.get('mechanism','vendor'),'catalogCopper':copper(cost.get('money')) if rule.get('mechanism')=='auction' else None,'ruleSource':rule.get('source'),
       'reputation':source.get('reputation'),'requirements':requirements,'limited':source.get('limited_supply'),
       'stock':source.get('stock'),'grouped':source.get('collapsed',1),'disputed':bool(cost.get('disputed')),
       'confidence':source.get('confidence','unknown'),'statedBy':source.get('stated_by',[]),
       'url':f'https://www.azebott.com/{entity_kind}/{entity_id}' if entity_id and entity_kind in ('npc','item','quest','recipe','spell') else None}

def normalize_vendor(raw,checked=None):
    item_id=identity(raw.get('item_id'));summary=raw.get('vendor') or {};pack=summary.get('stack')
    pack=pack if type(pack)is int and 0<pack<=10000 else None
    offers=[normalize_source(source,pack) for source in raw.get('sources',[]) if source.get('kind')=='vendor']
    req=raw.get('requirements') or {};purchase=[]
    if req.get('pvp_purchase_rank'):purchase.append(f"PvP purchase rank {req['pvp_purchase_rank']}")
    # Item skill/level/class requirements are for USING/LEARNING, not proof of a purchase gate.
    use=[]
    if req.get('skill'):use.append(f"Use/learn: {req['skill']} {req.get('skill_rank') or ''}".strip())
    if req.get('level'):use.append(f"Use level {req['level']}")
    for key,label in (('classes','Classes'),('races','Races'),('holiday','Holiday'),('reputation','Use/learn reputation'),('ability','Required ability')):
        if req.get(key):use.append(f"{label}: {req[key]}")
    return {'id':item_id,'name':str(raw.get('name',f'Item #{item_id}'))[:240],'quality':str(raw.get('quality','common')).upper(),
       'bind':raw.get('bind'),'category':raw.get('item_type') or raw.get('item_class') or 'Other',
       'sellCopper':copper(raw.get('vendor_sell')),'bundleCopper':copper(summary.get('price')),'bundleQuantity':pack,
       'vendorCount':summary.get('vendors',len(offers)),'limitedVendorCount':summary.get('limited_vendors'),
       'grouped':summary.get('listed')=='by_zone','priceDisputed':bool(summary.get('price_disputed')),
       'offers':offers,'purchaseRequirements':purchase,'useRequirements':use,'faction':raw.get('faction','unknown'),
       'checkedAt':checked or utc(),'sourceVersion':raw.get('data_version'),'url':f'https://www.azebott.com/item/{item_id}'}

def normalize_recipe(raw,checked=None,details=False):
    if 'recipe' in raw:version=raw.get('data_version');raw=raw['recipe']
    else:version=raw.get('data_version')
    output=item_ref(raw.get('makes') or {})
    reagents=[];invalid=False
    for ingredient in raw.get('reagents',[]):
        ref=item_ref(ingredient.get('item') or {});quantity=ingredient.get('qty')
        if ref and type(quantity)is int and quantity>0:reagents.append({**ref,'quantity':quantity})
        else:invalid=True
    return {'id':int(raw['spell_id']),'name':str(raw['name'])[:240],'profession':str(raw.get('profession','Other'))[:100],
       'output':output,'yieldMin':raw.get('makes_min'),'yieldMax':raw.get('makes_max'),'reagents':reagents,'invalidReagents':invalid,
       'skill':raw.get('required_skill'),'skillBasis':raw.get('rank_basis'),'tools':raw.get('requires',[]),
       'specialization':raw.get('specialisation'),'cooldownSeconds':raw.get('cooldown_seconds'),
       'plan':raw.get('recipe_item'),'faction':raw.get('faction','unknown'),
       'learnedFrom':[normalize_source(x) for x in raw.get('learned_from',[])],
       'details':details,'checkedAt':checked or utc(),'sourceVersion':version,'url':f"https://www.azebott.com/recipe/{raw['spell_id']}"}

def merge_crafting_feed(cache,feed,checked=None):
    """AH recipe IDs are catalog IDs, NOT spell IDs. Match content, never bare IDs."""
    checked=checked or utc()
    cache['recipes']={key:row for key,row in cache['recipes'].items() if row.get('source')!='AuctionHouse'}
    for key,meta in feed.get('items',{}).items():
        if identity(key):cache['items'].setdefault(key,{'id':int(key),'name':meta.get('name',f'Item #{key}'),'quality':meta.get('q','COMMON'),'vendorCopper':copper(meta.get('sell')),'icon':meta.get('icon'),'category':meta.get('sub') or meta.get('cls','Other')})
    def signature(profession,name,output,reagents):
        amounts={}
        for item_id,quantity in reagents:amounts[item_id]=amounts.get(item_id,0)+quantity
        return (profession,name.casefold(),output,tuple(sorted(amounts.items())))
    known={signature(row['profession'],row['name'],(row.get('output')or{}).get('id'),[(x['id'],x['quantity'])for x in row['reagents']]):row for row in cache['recipes'].values()}
    names={(row['profession'],row['name'].casefold(),(row.get('output')or{}).get('id')) for row in cache['recipes'].values()}
    for raw in feed.get('recipes',[]):
        sig=signature(raw['prof'],raw['name'],raw.get('item'),raw.get('r',[]))
        if sig in known:
            known[sig]['craftingCatalogId']=raw['id'];continue
        key='ah-'+str(raw['id']);output=cache['items'].get(str(raw.get('item')))
        cache['recipes'][key]={'id':key,'name':raw['name'],'profession':raw['prof'],'output':output,
          'yieldMin':raw.get('qty'),'yieldMax':raw.get('qty'),'reagents':[{**cache['items'].get(str(i),{'id':i,'name':f'Item #{i}'}),'quantity':q} for i,q in raw.get('r',[])],
          'details':False,'checkedAt':checked,'source':'AuctionHouse','url':AH_RECIPES,'tools':[],'learnedFrom':[],
          'variant':(raw['prof'],raw['name'].casefold(),raw.get('item')) in names}
    cache['ahCheckedAt']=checked

def enrich_items(cache):
    for recipe in cache['recipes'].values():
        for meta in ([recipe['output']] if recipe.get('output') else [])+recipe['reagents']:
            key=str(meta['id']);previous=cache['items'].get(key,{})
            supplied={k:v for k,v in meta.items() if k!='quantity' and v is not None}
            if str(supplied.get('name','')).startswith(('Item #','Item ')) and previous.get('name'):
                supplied.pop('name',None);supplied.pop('quality',None)
            cache['items'][key]={**previous,**supplied}
    return cache

def enrich_snapshot(snapshot,cache):
    """Repair provider placeholder names/icons while retaining real market fields."""
    for key,previous in snapshot.get('items',{}).items():
        meta=cache.get('items',{}).get(key,{})
        placeholder=previous.get('category')=='Unknown' or str(previous.get('name','')).startswith(('Item #','Item '))
        if placeholder:
            for field in ('name','quality','category'):
                if meta.get(field) and meta[field]!='Unknown':previous[field]=meta[field]
        if not previous.get('icon') and meta.get('icon'):previous['icon']=meta['icon']

def rebuild_raw(assets,raw_dir):
    """Re-normalize saved bootstrap responses without additional provider calls."""
    path=Path(assets)/'commerce-cache.json.gz';cache=load_cache(path);feed=None
    for file in Path(raw_dir).glob('*.json.gz'):
        record=read(file);url=record['url'];raw=record['data'];checked=record['checkedAt']
        tail=url.removeprefix(BASE)
        if tail.startswith('/items/') and identity(tail[7:]):
            row=normalize_vendor(raw,checked);cache['vendors'][str(row['id'])]=row
        elif tail.startswith('/recipes/') and identity(tail[9:]):
            row=normalize_recipe(raw,checked,True);cache['recipes'][str(row['id'])]=row
        elif url==AH_RECIPES:feed=(raw,checked)
    if feed:merge_crafting_feed(cache,*feed)
    enrich_items(cache);cache['updatedAt']=utc();atomic(path,cache,True);return cache

class Client:
    def __init__(self,budget=40,raw_dir=None):
        self.deadline=time.monotonic()+budget;self.lock=threading.Lock();self.next=0;self.calls=0;self.raw_dir=Path(raw_dir) if raw_dir else None
    def get(self,path,params=None,absolute=False):
        url=path if absolute else BASE+path
        if params:url+='?'+urlencode(params)
        with self.lock:
            delay=max(0,self.next-time.monotonic())
            if time.monotonic()+delay>=self.deadline:raise TimeoutError('Reference update budget reached')
            if delay:time.sleep(delay)
            self.next=time.monotonic()+.55;self.calls+=1
        request=Request(url,headers={'User-Agent':'Mozilla/5.0 (personal Forever vendor and crafting reference)','Accept':'application/json'})
        for attempt in range(2):
            try:
                with urlopen(request,timeout=min(18,max(1,self.deadline-time.monotonic()))) as response:raw=response.read(8_000_001)
                if len(raw)>8_000_000:raise ValueError('Reference response too large')
                data=json.loads(raw)
                if self.raw_dir:
                    name=hashlib.sha256(url.encode()).hexdigest()+'.json.gz'
                    atomic(self.raw_dir/name,{'url':url,'checkedAt':utc(),'data':data},True)
                return data
            except HTTPError as error:
                if attempt or error.code not in (429,500,502,503,504):raise
                try:wait=min(20,max(1,int(error.headers.get('Retry-After','2'))))
                except ValueError:wait=2
                if time.monotonic()+wait>=self.deadline:raise
                time.sleep(wait)

def pages(client,path,key,params):
    rows=[];version=None
    for offset in range(0,30000,100):
        value=client.get(path,{**params,'limit':100,'offset':offset})
        if not isinstance(value.get(key),list) or type(value.get('total'))is not int:raise ValueError('Invalid paginated reference response')
        if version is not None and value.get('data_version')!=version:raise ValueError('Reference version changed during pagination')
        version=value.get('data_version');batch=value[key];rows.extend(batch)
        if len(rows)>=value['total']:return rows,version
        if not batch:raise ValueError('Incomplete reference pagination')
    raise ValueError('Reference catalog exceeds supported limit')

def refresh(snapshot,assets,max_details=40,budget=45,bootstrap=False):
    assets=Path(assets);path=assets/'commerce-cache.json.gz';cache=load_cache(path)
    client=Client(budget,ROOT/'.local/commerce/raw' if bootstrap else None);warnings=[];changed=False
    if not fresh(cache.get('indexCheckedAt'),86400):
        try:
            vendor_rows,version=pages(client,'/items','items',{'source':'vendor','variants':'collapse','incomplete':'true'})
            recipe_rows,_=pages(client,'/recipes','recipes',{})
            cache['vendorIndex']={str(row['item_id']):{**(item_ref(row) or {}),'checkedAt':utc()} for row in vendor_rows}
            for row in recipe_rows:
                key=str(row['spell_id']);previous=cache['recipes'].get(key)
                if not previous or not previous.get('details'):cache['recipes'][key]=normalize_recipe(row)
            cache.update(indexCheckedAt=utc(),vendorListComplete=True,recipeListComplete=True,sourceVersion=version)
            changed=True
        except (OSError,ValueError,KeyError,TypeError,TimeoutError):warnings.append('Reference list refresh incomplete; retained cached vendor/recipe data.')
    # AuctionHouse's Forever crafting feed contains recipes absent in the other catalog.
    if not cache.get('ahCheckedAt') or not fresh(cache.get('ahCheckedAt'),86400):
        try:
            ah=client.get(AH_RECIPES,absolute=True)
            merge_crafting_feed(cache,ah);changed=True
        except (OSError,ValueError,KeyError,TypeError,TimeoutError):warnings.append('Crafting catalog refresh unavailable; retained cached recipes.')
    required=set(snapshot.get('items',{}))
    required.update(str(x['id']) for recipe in cache['recipes'].values() for x in recipe['reagents'])
    vendor_ids=[key for key in cache['vendorIndex'] if key in required and not fresh(cache['vendors'].get(key,{}).get('checkedAt'),7*86400)]
    vendor_ids.sort(key=lambda key:(key not in snapshot.get('items',{}),int(key)))
    recipe_ids=[key for key,row in cache['recipes'].items() if row.get('source')!='AuctionHouse' and (not row.get('details') or not fresh(row.get('checkedAt'),7*86400))]
    tasks=[('vendor',key) for key in vendor_ids]+[('recipe',key) for key in recipe_ids]
    tasks=tasks[:max_details]
    def obtain(task):
        kind,key=task
        try:
            raw=client.get(('/items/' if kind=='vendor' else '/recipes/')+key)
            row=normalize_vendor(raw) if kind=='vendor' else normalize_recipe(raw,details=True)
            if row['id']!=int(key):raise ValueError('Reference detail identity mismatch')
            return kind,key,row
        except (OSError,ValueError,KeyError,TypeError,TimeoutError):return kind,key,None
    with ThreadPoolExecutor(max_workers=2) as pool:
        for count,(kind,key,row) in enumerate(pool.map(obtain,tasks),1):
            if row:
                cache['vendors' if kind=='vendor' else 'recipes'][key]=row;changed=True
                if kind=='vendor':cache['items'][key]={**cache['items'].get(key,{}),'id':int(key),'name':row['name'],'quality':row['quality'],'category':row['category'],'bind':row['bind'],'vendorCopper':row['sellCopper']}
            if bootstrap and count%25==0:
                cache['updatedAt']=utc();atomic(path,cache,True)
                print(f'Reference records checked: {count}/{len(tasks)} · vendors {len(cache["vendors"])} · detailed recipes {sum(bool(x.get("details")) for x in cache["recipes"].values())}',flush=True)
    enrich_items(cache)
    cache['warnings']=warnings
    if changed:cache['updatedAt']=utc()
    changed=atomic(path,cache,True) or changed
    return cache,{'changed':changed,'requests':client.calls,'vendors':len(cache['vendors']),'recipes':len(cache['recipes']),'queuedVendorDetails':max(0,len(vendor_ids)-sum(1 for k,x in tasks if k=='vendor')),'warnings':warnings}

def publish(snapshot,assets,output):
    cache=load_cache(Path(assets)/'commerce-cache.json.gz');output=Path(output);output.mkdir(parents=True,exist_ok=True)
    listed={str(row[0]) for market in snapshot.get('markets',{}).values() for row in market.get('rows',[])}
    candidates=listed&set(cache['vendorIndex'])
    data={'schemaVersion':1,'game':'Forever','checkedAt':cache.get('updatedAt'),'sourceVersion':cache.get('sourceVersion'),
      'vendors':cache['vendors'],'vendorIndex':cache['vendorIndex'],'recipes':list(cache['recipes'].values()),'items':cache['items'],'credits':CREDITS,'warnings':cache.get('warnings',[]),
      'coverage':{'marketVendorCandidates':len(candidates),'marketVendorDetails':len(candidates&set(cache['vendors'])),'vendorCatalogItems':len(cache['vendorIndex']),'vendorDetails':len(cache['vendors']),'recipes':len(cache['recipes']),'detailedRecipes':sum(bool(r.get('details')) for r in cache['recipes'].values()),'vendorListComplete':cache.get('vendorListComplete',False),'recipeListComplete':cache.get('recipeListComplete',False)}}
    atomic(output/'commerce.json',data);atomic(output/'commerce.json.gz',data,True)
    version=hashlib.sha256((output/'commerce.json.gz').read_bytes()).hexdigest()[:16]
    snapshot['commerce']={'url':'data/commerce.json.gz','version':version,'coverage':data['coverage']}
    return data['coverage']

def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--bootstrap',action='store_true');parser.add_argument('--seed',action='store_true');parser.add_argument('--rebuild-raw',action='store_true');args=parser.parse_args()
    snapshot=read(ROOT/'.local/output/latest.json')
    if args.rebuild_raw:cache=rebuild_raw(ROOT/'.local/assets',ROOT/'.local/commerce/raw');stats={'offlineRebuild':True,'vendors':len(cache['vendors']),'recipes':len(cache['recipes'])}
    else:cache,stats=refresh(snapshot,ROOT/'.local/assets',max_details=20000 if args.bootstrap else 40,budget=3500 if args.bootstrap else 45,bootstrap=args.bootstrap)
    publish(snapshot,ROOT/'.local/assets',ROOT/'.local/output')
    if args.seed:atomic(SEED,cache,True)
    print(json.dumps(stats),flush=True)

if __name__=='__main__':main()
