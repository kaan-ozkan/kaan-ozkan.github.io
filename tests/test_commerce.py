import gzip
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

from collector import commerce
from collector.restore import restore_assets
from collector.build_site import public_sources

def vendor():
    return {'item_id':159,'name':'Water','bind':'none','vendor_sell':{'copper':1},
      'vendor':{'price':{'copper':25},'stack':5,'vendors':1,'limited_vendors':0},
      'requirements':{'skill':'Alchemy','skill_rank':75,'level':1},'sources':[
      {'kind':'vendor','from':{'kind':'npc','id':66,'name':'Merchant'},'faction':'alliance','confidence':'official','stated_by':['ingame-scan'],
       'cost':{'money':{'copper':25},'currencies':[],'items':[]},'limited_supply':False}]}

def recipe():
    return {'spell_id':3275,'name':'Linen Bandage','profession':'First Aid','makes':{'key':'1251','name':'Linen Bandage'},
      'makes_min':1,'makes_max':2,'required_skill':1,'reagents':[{'item':{'key':'2589','name':'Linen Cloth'},'qty':1}]}

class CommerceTests(unittest.TestCase):
    def test_bundle_price_and_sell_price_are_distinct(self):
        value=commerce.normalize_vendor(vendor(),'fixed')
        self.assertEqual((value['bundleCopper'],value['bundleQuantity'],value['sellCopper']),(25,5,1))
        self.assertEqual(value['offers'][0]['bundleCopper'],25)
        self.assertEqual(value['purchaseRequirements'],[])
        self.assertTrue(value['useRequirements'])
        self.assertEqual(value['offers'][0]['requirements'],['Alliance vendor access'])

    def test_black_market_catalog_values_are_not_vendor_purchase_prices(self):
        raw=vendor();raw['sources'][0]['from']={'kind':'npc','id':263326,'name':'Madam Swyndle'}
        offer=commerce.normalize_vendor(raw)['offers'][0]
        self.assertIsNone(offer['bundleCopper']);self.assertEqual(offer['catalogCopper'],25)
        self.assertEqual(offer['mechanism'],'auction');self.assertTrue(offer['ruleSource'])
        self.assertIn('bidding',offer['requirements'][-1])

    def test_requirements_barter_and_provenance_survive_normalization(self):
        raw=vendor();raw['requirements']['pvp_purchase_rank']=5
        source=raw['sources'][0];source.update(limited_supply=True,stock=1,reputation={'name':'Faction','standing':'Honored'},required_skill=75,profession='Alchemy')
        source['cost']={'money':None,'currencies':[{'currency_id':3402,'name':"Merchant's Favor",'amount':8}],'items':[{'item':{'key':'2589','name':'Cloth'},'qty':2}]}
        value=commerce.normalize_vendor(raw);offer=value['offers'][0]
        self.assertIsNone(offer['bundleCopper']);self.assertEqual(offer['currencies'][0]['quantity'],8)
        self.assertEqual(offer['tokens'][0]['id'],2589);self.assertEqual(offer['tokens'][0]['quantity'],2)
        self.assertIn('Limited vendor stock',offer['requirements']);self.assertEqual(offer['confidence'],'official')
        self.assertIn('ingame-scan',offer['statedBy']);self.assertEqual(offer['npcId'],66)
        self.assertTrue(value['purchaseRequirements'])

    def test_recipe_sources_preserve_entity_kind_and_minimum_yield(self):
        raw=recipe();raw['learned_from']=[{'kind':'item','from':{'kind':'item','key':'6454','name':'Manual'}}]
        value=commerce.normalize_recipe({'recipe':raw,'data_version':'v1'},'fixed',True)
        self.assertEqual((value['yieldMin'],value['yieldMax']),(1,2));self.assertTrue(value['details'])
        self.assertEqual(value['learnedFrom'][0]['entityId'],6454);self.assertIsNone(value['learnedFrom'][0]['npcId'])
        self.assertEqual(value['sourceVersion'],'v1')
        raw['reagents'].append({'item':{'key':'bad'},'qty':1})
        self.assertTrue(commerce.normalize_recipe(raw)['invalidReagents'])

    def test_generic_item_buy_price_does_not_create_a_vendor(self):
        cache=commerce.empty();commerce.merge_crafting_feed(cache,{'items':{'159':{'name':'Water','buy':25,'sell':1}},'recipes':[]})
        self.assertEqual(cache['vendors'],{});self.assertEqual(cache['vendorIndex'],{})
        self.assertEqual(cache['items']['159']['vendorCopper'],1)

    def test_recipe_references_repair_placeholder_names_rarity_and_icons(self):
        cache=commerce.empty();raw=recipe();raw['makes']['icon']=133685;raw['makes']['quality']='uncommon'
        cache['recipes']['3275']=commerce.normalize_recipe(raw);cache['items']['1251']={'id':1251,'name':'Item 1251','quality':'COMMON','icon':None}
        commerce.enrich_items(cache);snapshot={'items':{'1251':{'name':'Item 1251','category':'Unknown','quality':'COMMON','icon':None}}}
        commerce.enrich_snapshot(snapshot,cache)
        self.assertEqual(snapshot['items']['1251']['name'],'Linen Bandage');self.assertEqual(snapshot['items']['1251']['quality'],'UNCOMMON')
        self.assertIn('133685',snapshot['items']['1251']['icon'])

    def test_crafting_ids_are_not_spell_ids_and_matching_content_deduplicates(self):
        cache=commerce.empty();cache['recipes']['3275']=commerce.normalize_recipe(recipe())
        feed={'items':{'1251':{'name':'Linen Bandage'}},'recipes':[
          {'id':900,'name':'Linen Bandage','prof':'First Aid','item':1251,'qty':1,'r':[[2589,1]]},
          {'id':3275,'name':'Different recipe','prof':'Cooking','item':1251,'qty':1,'r':[[2589,4]]},
          {'id':901,'name':'Linen Bandage','prof':'First Aid','item':1251,'qty':1,'r':[[2589,2]]}]}
        commerce.merge_crafting_feed(cache,feed,'fixed')
        self.assertEqual(len(cache['recipes']),3);self.assertEqual(cache['recipes']['3275']['craftingCatalogId'],900)
        self.assertEqual(cache['recipes']['ah-3275']['name'],'Different recipe')
        self.assertTrue(cache['recipes']['ah-901']['variant'])
        commerce.merge_crafting_feed(cache,feed,'fixed');self.assertEqual(len(cache['recipes']),3)

    def test_pagination_rejects_partial_or_changing_versions(self):
        class Client:
            def __init__(self,values):self.values=iter(values)
            def get(self,*args):return next(self.values)
        first={'items':[{'item_id':1}],'total':2,'data_version':'a'}
        with self.assertRaises(ValueError):commerce.pages(Client([first,{'items':[],'total':2,'data_version':'a'}]),'/items','items',{})
        with self.assertRaises(ValueError):commerce.pages(Client([first,{'items':[{}],'total':2,'data_version':'b'}]),'/items','items',{})
        rows,version=commerce.pages(Client([first,{'items':[{'item_id':2}],'total':2,'data_version':'a'}]),'/items','items',{})
        self.assertEqual(len(rows),2);self.assertEqual(version,'a')

    def test_cache_merge_and_outage_retain_last_good_records(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);cache=commerce.empty();cache['vendors']['159']=commerce.normalize_vendor(vendor(),'2026-01-01T00:00:00Z')
            cache['vendorIndex']['159']={'id':159};commerce.atomic(root/'commerce-cache.json.gz',cache,True)
            real_loader=commerce.load_cache
            with patch.object(commerce,'load_cache',side_effect=lambda p:real_loader(p,seed=None)),patch.object(commerce.Client,'get',side_effect=OSError('offline')):
                result,stats=commerce.refresh({'items':{'159':{}}},root,max_details=1)
            self.assertEqual(result['vendors']['159']['sellCopper'],1);self.assertTrue(stats['warnings'])

    def test_a_new_seed_keeps_its_version_when_an_older_artifact_has_the_same_index(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);seed=commerce.empty();old=commerce.empty()
            seed.update(indexCheckedAt='2026-12-19T00:00:00Z',updatedAt='2026-12-20T00:00:00Z',ahCheckedAt='2026-12-20T00:00:00Z')
            old.update(indexCheckedAt=seed['indexCheckedAt'],updatedAt='2026-12-19T01:00:00Z',ahCheckedAt='2026-12-19T01:00:00Z')
            commerce.atomic(root/'seed.gz',seed,True);commerce.atomic(root/'artifact.gz',old,True)
            result=commerce.load_cache(root/'artifact.gz',seed=root/'seed.gz')
            self.assertEqual(result['updatedAt'],seed['updatedAt']);self.assertEqual(result['ahCheckedAt'],seed['ahCheckedAt'])

    def test_publish_reports_incomplete_details_and_stages_reference_only(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);assets=root/'assets-cache';output=root/'.local/output';cache=commerce.empty()
            cache['vendorIndex']={'159':{'id':159},'2320':{'id':2320}};cache['vendors']['159']=commerce.normalize_vendor(vendor());cache['updatedAt']='fixed'
            commerce.atomic(assets/'commerce-cache.json.gz',cache,True)
            snapshot={'markets':{'alliance':{'rows':[[159],[2320]]}}}
            with patch.object(commerce,'load_cache',return_value=cache):coverage=commerce.publish(snapshot,assets,output)
            self.assertEqual(coverage['marketVendorDetails'],1);self.assertEqual(coverage['marketVendorCandidates'],2)
            original_version=snapshot['commerce']['version'];self.assertEqual(len(original_version),16)
            with patch.object(commerce,'load_cache',return_value=cache):commerce.publish(snapshot,assets,output)
            self.assertEqual(snapshot['commerce']['version'],original_version)
            cache['warnings']=['New reference information']
            with patch.object(commerce,'load_cache',return_value=cache):commerce.publish(snapshot,assets,output)
            self.assertNotEqual(snapshot['commerce']['version'],original_version)
            (output/'latest.json').write_text('{}');sources=public_sources(root)
            self.assertIn('data/commerce.json.gz',sources);self.assertNotIn('data/commerce-cache.json.gz',sources)

    def test_asset_restore_validates_commerce_before_any_writes(self):
        def archive(value):
            out=io.BytesIO()
            with zipfile.ZipFile(out,'w') as z:
                z.writestr('catalog.json',json.dumps({'schemaVersion':1,'items':{}}))
                z.writestr('commerce-cache.json.gz',gzip.compress(json.dumps(value).encode()))
            return out.getvalue()
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);restore_assets(archive(commerce.empty()),root)
            self.assertTrue((root/'commerce-cache.json.gz').exists())
            invalid=commerce.empty();invalid['game']='Other'
            with self.assertRaises(ValueError):restore_assets(archive(invalid),root/'bad')
            self.assertFalse((root/'bad/catalog.json').exists())

    def test_raw_rebuild_is_offline_and_preserves_source_types(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);raw=root/'raw';commerce.atomic(raw/'a.json.gz',{'url':commerce.BASE+'/items/159','checkedAt':'fixed','data':vendor()},True)
            commerce.atomic(raw/'b.json.gz',{'url':commerce.BASE+'/recipes/3275','checkedAt':'fixed','data':{'recipe':recipe()}},True)
            with patch.object(commerce.Client,'get',side_effect=AssertionError('No network')):cache=commerce.rebuild_raw(root/'assets',raw)
            self.assertEqual(cache['vendors']['159']['offers'][0]['entityKind'],'npc');self.assertTrue(cache['recipes']['3275']['details'])

if __name__=='__main__':unittest.main()
