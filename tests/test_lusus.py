"""CPU-only checks for real retrieval, fee arithmetic, training splits and auth."""
import hashlib
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch
from urllib.request import Request, urlopen
from urllib.error import HTTPError
from http.server import ThreadingHTTPServer

from lusus.analysis import assess, shortlist, history_summary, explanation_text
from lusus.knowledge import Knowledge, item_text, clean_reference
from lusus.prepare import dataset
from lusus.service import App, validate, handler_for


def fixture():
    fields=['ask','listed','depth5','vol24','lastSoldP','lastSoldT']
    stamp=1800000000000
    return {'fields':fields,'fetchedAt':'2026-12-16T00:00:00Z','items':{'6358':{'name':'Oily Blackmouth','vendorCopper':4},'6370':{'name':'Blackmouth Oil'}},'markets':{
        name:{'snapshot':stamp,'fee':.15 if name=='neutral' else .05,'rows':[[6358,ask,400,10,240,ask,stamp]],'historyStats':{}}
        for name,ask in [('neutral',40),('alliance',80),('horde',70)]}}


CATALOG={'items':{'6358':{'name':'Oily Blackmouth'},'6370':{'name':'Blackmouth Oil'},'5634':{'name':'Free Action Potion'}},'recipes':[
    {'id':1,'name':'Blackmouth Oil','item':6370,'qty':1,'prof':'Alchemy','r':[[6358,2]]},
    {'id':2,'name':'Free Action Potion','item':5634,'qty':1,'prof':'Alchemy','r':[[6370,2]]}]}


class LususChecks(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        self.knowledge=Knowledge(Path(self.temp.name)/'facts.sqlite3');self.knowledge.build(fixture(),CATALOG)

    def test_index_and_verified_recipe_chain(self):
        self.assertEqual(self.knowledge.stats()['items'],3)
        self.assertEqual(self.knowledge.search('What is Oily Blackmouth used for?')[0],6358)
        self.assertEqual(self.knowledge.named_matches('What is Oily Blackmouth used for?'),[6358])
        self.assertEqual(self.knowledge.named_matches('Give candidates with numbers and risks; total stock is not cheap depth'),[])
        facts=self.knowledge.facts(6358)
        self.assertIn('Blackmouth Oil',facts);self.assertIn('Free Action Potion',facts)
        self.assertIn('unverified',self.knowledge.facts(5634))
        self.assertIn('unverified',self.knowledge.facts(99999))

    def test_page_extraction_drops_scripts_and_unrelated_news(self):
        text=item_text('<nav>News</nav><h1>Fish</h1><script>bad()</script><p>Used for cooking</p><h2>Top resources</h2><p>Other news</p>')
        self.assertIn('Used for cooking',text);self.assertNotIn('bad()',text);self.assertNotIn('Other news',text)
        facts=clean_reference("Fish. Blizzard's auction house: US prices 999g. Auction house (EU RP): 800g. Where to get it: Fishing Bobber. Raw data: client build.")
        self.assertIn('Fishing Bobber',facts);self.assertNotIn('999g',facts);self.assertNotIn('800g',facts)

    def test_history_summary_uses_recorded_prices_and_keeps_gaps_unknown(self):
        result=history_summary({'fields':['ask'],'dailyFields':['close'],'markets':{'alliance':{'points':[[86400001,60],[86400002,None],[86400003,600]],'daily':[[1,30],[86400004,9999]]}}})
        self.assertEqual(result['alliance']['minAskCopper'],30);self.assertEqual(result['alliance']['maxAskCopper'],600)
        self.assertEqual(result['alliance']['observations'],3);self.assertIn('unknown',result['alliance']['note'])

    def test_fee_depth_and_price_evidence(self):
        data=fixture();now=data['markets']['alliance']['snapshot']
        row=assess(data,6358,now=now)
        self.assertEqual(row['netCopper'],36);self.assertEqual(row['nearAskUnits'],10);self.assertEqual(row['totalListed'],400)
        self.assertEqual(row['singleUnitTwoHourDepositCopper'],1)
        self.assertEqual(assess(data,6358,other_copper=2,now=now,fee_override=.1)['netCopper'],30)
        data['markets']['alliance']['rows'][0][1]=9_990_000
        row=assess(data,6358,now=now)
        self.assertEqual(row['targetCopper'],80);self.assertIn('inflated ask',row['flags'])
        joker=assess(data,6358,now=now,pricing_mode='joker',resale_fraction=.333)
        self.assertEqual(joker['targetCopper'],3326670);self.assertEqual(joker['conservativeTargetCopper'],80)
        self.assertTrue(any('Joker' in flag for flag in joker['flags']))
        data['markets']['alliance']['rows'][0][4]=None
        self.assertIn('unknown daily demand',assess(data,6358,now=now)['flags'])

    def test_validation_prevents_alternative_models_and_invalid_turns(self):
        body={'itemId':6358,'briefing':'source snapshot','messages':[{'role':'user','text':'Uses?'}]}
        self.assertEqual(validate(body),body)
        for change in [{'model':'paid'}, {'itemId':0}, {'messages':[{'role':'assistant','text':'invented'}]}, {'route':'elsewhere'}]:
            with self.assertRaises(ValueError):validate({**body,**change})
        self.assertEqual(validate({**body,'scope':'market','itemId':None})['scope'],'market')

    def test_model_cannot_redefine_the_calculated_price_ceiling_in_prose(self):
        raw='Pass. Current net is -24c. The maximum zero-margin purchase price is 76c, meaning buying below this price loses money. Only 10 units are cheap.'
        safe,removed=explanation_text(raw)
        self.assertEqual(removed,1);self.assertIn('-24c',safe);self.assertIn('10 units',safe);self.assertNotIn('loses money',safe)

    def test_training_split_has_disjoint_items_and_no_live_prices_in_fact_answers(self):
        train,evaluation=dataset(self.knowledge,fixture())
        self.assertFalse({x.get('itemId') for x in train if 'itemId'in x}&{x.get('itemId') for x in evaluation if 'itemId'in x})
        self.assertFalse({x.get('scenario') for x in train if 'scenario'in x}&{x.get('scenario') for x in evaluation if 'scenario'in x})
        for record in train+evaluation:
            self.assertEqual([m['role'] for m in record['messages']],['system','user','assistant'])
            if 'itemId'in record:self.assertIn('need dated buy/sell prices',record['messages'][-1]['content'])
        answers=[r['messages'][-1]['content'] for r in train]
        for verdict in ('**Buy candidate**','**Watch**','**Pass**'):
            self.assertTrue(any(a.startswith(verdict) for a in answers),verdict)

    def test_http_access_requires_origin_and_private_code_before_model(self):
        fake_model=type('Fake',(),{'reply':lambda *_: self.fail('No model calls before authorization')})()
        with patch('lusus.service.Knowledge',return_value=self.knowledge),patch('lusus.service.access_code',return_value='test-private-code'):
            app=App(fake_model)
        server=ThreadingHTTPServer(('127.0.0.1',0),handler_for(app));thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
        self.addCleanup(server.server_close);self.addCleanup(server.shutdown)
        url=f'http://127.0.0.1:{server.server_port}/session'
        def call(origin,code):
            request=Request(url,data=b'{}',headers={'Host':'127.0.0.1:8766','Origin':origin,'Authorization':'Bearer '+code,'Content-Type':'application/json'})
            return urlopen(request,timeout=5)
        with self.assertRaises(HTTPError) as bad:call('https://evil.example','test-private-code')
        self.assertEqual(bad.exception.code,403)
        traversal=Request(url.replace('/session','/assets/../package.json'),headers={'Host':'127.0.0.1:8766'})
        with self.assertRaises(HTTPError) as bad:urlopen(traversal,timeout=5)
        self.assertEqual(bad.exception.code,404)
        with self.assertRaises(HTTPError) as bad:call('https://kaan-ozkan.github.io','wrong')
        self.assertEqual(bad.exception.code,401)
        with call('https://kaan-ozkan.github.io','test-private-code') as response:
            self.assertTrue(json.load(response)['authenticated'])
            self.assertEqual(response.headers['Access-Control-Allow-Private-Network'],'true')
        cancel=Request(url.replace('/session','/cancel'),data=b'{}',headers={'Host':'127.0.0.1:8766','Origin':'https://kaan-ozkan.github.io','Authorization':'Bearer test-private-code','Content-Type':'application/json'})
        with urlopen(cancel,timeout=5) as response:self.assertTrue(json.load(response)['cancelled'])
        self.assertTrue(app.cancel_event.is_set())


if __name__=='__main__':unittest.main()
