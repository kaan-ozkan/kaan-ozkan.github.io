"""Route regression and hosting/consent checks. No weights, torch or real inference."""
import json
import threading
import unittest
from unittest.mock import Mock,patch
import sys

from lusus.conversation import requested_route,resolve_request,analysis_context,current_messages,grounded_overview
from lusus.service import App
from lusus.zerogpu_host import answer,health,load_hosted_model,owner_evaluate
from lusus.deploy_zerogpu import prepare,PUBLIC_MODULES
from tests.test_lusus import fixture


def trade(item,name,route):
    return {'itemId':item,'name':name,'route':route,'netCopper':3365,'nearAskUnits':79,'estimatedUnitsPerDay':12,'assessment':'Watch'}


class ContextChecks(unittest.TestCase):
    def test_smoke_checks_reject_price_swaps_and_invented_mail_delays(self):
        from lusus.evaluation_cases import thin_depth_check,negative_net_check
        self.assertTrue(thin_depth_check('Only 10 units are verified; the net is 36c and the maximum purchase is 76c.'))
        self.assertFalse(thin_depth_check('Only 10 units are verified; margin is 36c and ceiling 76c. At the quoted purchase price of 80c, there is no profit.'))
        self.assertTrue(negative_net_check('Pass: the quoted purchase loses 24c before expiry losses.'))
        self.assertFalse(negative_net_check('Watch: the margin is -24c; proceeds are locked for 24 hours after sale.'))
        self.assertFalse(negative_net_check('Pass: the margin is -24c; proceeds are locked for 24 hours after sale.'))

    def test_real_context_builder_uses_the_same_route_candidates_as_cards(self):
        app=App.__new__(App);app.snapshot=fixture();app.model=None;app.refresh_error=''
        app.refresh=Mock();app.history=Mock(return_value=None);app.knowledge=Mock()
        app.knowledge.named_matches.return_value=[];app.knowledge.facts.return_value='Recorded alchemy ingredient.';app.knowledge.reference.return_value=None
        body={'scope':'market','route':'neutral-alliance','briefing':'{}','messages':[{'role':'user','text':'opportunities?'}]}
        system,refs,calculations,context=app.context(body)
        self.assertEqual([row['itemId'] for row in calculations],[6358])
        self.assertEqual(context['subjects'],[6358]);self.assertEqual(context['fee'],.05)
        self.assertIn('Oily Blackmouth',system);self.assertIn('destination AH cut 5%',system)
        self.assertEqual(calculations[0]['netCopper'],36)
        _,_,reverse,other=app.context({**body,'route':'alliance-neutral'})
        self.assertEqual(reverse,[]);self.assertEqual(other['subjects'],[]);self.assertEqual(other['fee'],.15)

    def test_route_aliases_and_destination_fee(self):
        for text,expected in [('blackkwater to alliance route?','neutral-alliance'),('Alliance → Blackwater','alliance-neutral'),('HORDE -> bw','horde-neutral'),('neutral to Horde','neutral-horde')]:
            self.assertEqual(requested_route(text,'alliance-neutral'),expected)
        self.assertEqual(requested_route('How much should I buy?','neutral-alliance'),'neutral-alliance')
        self.assertEqual(requested_route('What about the other way around?','neutral-alliance'),'alliance-neutral')
        with self.assertRaises(ValueError):requested_route('Alliance to Horde','neutral-alliance')
        body={'route':'alliance-neutral','fee':.15,'messages':[{'role':'user','text':'blackwater to alliance route?'}]}
        resolved=resolve_request(body)
        self.assertEqual(resolved['route'],'neutral-alliance');self.assertNotIn('fee',resolved)
        self.assertEqual(body['fee'],.15)
        self.assertEqual(analysis_context(resolved,fixture(),[6358])['fee'],.05)
        self.assertEqual(resolve_request({**body,'fee':.07,'feeRoute':'neutral-alliance'})['fee'],.07)

    def test_only_matching_route_snapshot_subjects_and_assumptions_retain_history(self):
        context=analysis_context({'scope':'market','route':'neutral-alliance'},fixture(),[6358])
        turns=[{'role':'user','text':'first','context':context},{'role':'assistant','text':'answer','context':context},{'role':'user','text':'next'}]
        self.assertEqual(len(current_messages(turns,context)),3)
        for key,value in [('route','alliance-neutral'),('version','new'),('subjects',[6370]),('costCopper',10),('sourceTimes',{}),('pricingMode','joker')]:
            self.assertEqual(current_messages(turns,{**context,key:value}),[turns[-1]])
        legacy=[{key:value for key,value in turn.items() if key!='context'} for turn in turns]
        self.assertEqual(current_messages(legacy,context),[turns[-1]])

    def test_exact_reported_reverse_route_reply_is_suppressed_without_second_model_call(self):
        old='**Vulture Gizzard (8396)**: Strong candidate with a net margin of 6,043c/unit. **Felcloth (14256)**: Net margin of 2,509c/unit.'
        app=App.__new__(App);app.busy=threading.Lock();app.cancel_event=threading.Event()
        app.model=Mock();app.model.reply.return_value=old
        previous=analysis_context({'scope':'market','route':'alliance-neutral','fee':.15},fixture(),[8396,14256])
        seen=[]
        def context(body):
            seen.append(body)
            calculations=[trade(248821,'Demonsage',body['route']),trade(20520,'Dark Rune',body['route'])]
            return 'CURRENT ROUTE '+body['route'],[],calculations,analysis_context(body,fixture(),[248821,20520])
        app.context=context
        body={'scope':'market','route':'alliance-neutral','fee':.15,'briefing':'{}','messages':[
            {'role':'user','text':'opportunities?','context':previous},{'role':'assistant','text':old,'context':previous},
            {'role':'user','text':'blackwater to alliance route?'}]}
        response,status=app.chat(body)
        self.assertEqual(status,200);self.assertEqual(seen[0]['route'],'neutral-alliance');self.assertNotIn('fee',seen[0])
        app.model.reply.assert_called_once()
        self.assertEqual(app.model.reply.call_args.args[1],[body['messages'][-1]])
        self.assertEqual(response['summarySource'],'calculation');self.assertIn('Demonsage',response['text'])
        self.assertNotIn('Vulture Gizzard',response['text']);self.assertNotIn('Felcloth',response['text'])
        self.assertEqual(response['context']['route'],'neutral-alliance');self.assertEqual(response['context']['fee'],.05)
        self.assertTrue(all(row['route']=='neutral-alliance' for row in response['calculations']))

    def test_matching_recommendation_is_not_rewritten(self):
        text='**Demonsage (248821)**: Watch the limited depth.'
        self.assertEqual(grounded_overview(text,[trade(248821,'Demonsage','neutral-alliance')]),(text,'model'))
        result,source=grounded_overview('**Vulture Gizzard**: Buy it.',[trade(248821,'Demonsage','neutral-alliance')])
        self.assertEqual(source,'calculation');self.assertNotIn('Vulture',result)
        _,source=grounded_overview('Old route recommendations.',[trade(248821,'Demonsage','neutral-alliance')],['Old route recommendations.'])
        self.assertEqual(source,'calculation')


class HostingChecks(unittest.TestCase):
    def test_owner_smoke_checks_require_owner_and_enabled_state_before_inference(self):
        app=Mock();env={'HF_TOKEN':'owner-only','LUSUS_ENABLED':'0'}
        self.assertEqual(owner_evaluate(app,'wrong',env)['_status'],401)
        self.assertEqual(owner_evaluate(app,'owner-only',env)['_status'],503)
        app.model.reply.assert_not_called()

    def test_owner_smoke_checks_share_cases_with_local_evaluation_and_release_lock(self):
        app=Mock();app.busy=threading.Lock()
        app.model.reply.side_effect=['I am Lusus.','Only 10 units are verified, with 36c profit and a maximum purchase of 76c.','Pass: the quoted purchase loses 24c.','The quest use is unverified.']
        result=owner_evaluate(app,'owner-only',{'HF_TOKEN':'owner-only','LUSUS_ENABLED':'1'})
        self.assertEqual(result['_status'],200);self.assertEqual(result['rawPassed'],4)
        self.assertEqual(result['total'],4);self.assertFalse(app.busy.locked())
        app.model.reply.side_effect=RuntimeError('sensitive provider internals')
        result=owner_evaluate(app,'owner-only',{'HF_TOKEN':'owner-only','LUSUS_ENABLED':'1'})
        self.assertEqual(result['_status'],503);self.assertNotIn('sensitive',json.dumps(result));self.assertFalse(app.busy.locked())

    def test_hosted_adapter_loads_on_cpu_before_virtual_cuda_registration(self):
        # Reproduce PEFT's real ZeroGPU failure with fake modules only.
        torch=Mock();torch.bfloat16='bf16'
        tokenizer=Mock();transformers=Mock();transformers.AutoTokenizer.from_pretrained.return_value=tokenizer
        peft=Mock();merged=Mock()
        def load_adapter(*args,**kwargs):
            if kwargs.get('torch_device')!='cpu':raise RuntimeError('No CUDA GPUs are available')
            result=Mock();result.merge_and_unload.return_value.eval.return_value=merged
            return result
        peft.PeftModel.from_pretrained.side_effect=load_adapter
        decorator=Mock(side_effect=lambda **kwargs:lambda fn:fn)
        env={'LUSUS_ENABLED':'1','SPACES_ZERO_GPU':'1','LUSUS_ADAPTER_REPO':'owner/private','LUSUS_ADAPTER_REVISION':'private-candidate','HF_TOKEN':'fake-token'}
        with patch.dict(sys.modules,{'torch':torch,'transformers':transformers,'peft':peft}):
            model=load_hosted_model(decorator,env)
        self.assertIs(model.tokenizer,tokenizer)
        self.assertEqual(peft.PeftModel.from_pretrained.call_args.kwargs['revision'],'private-candidate')
        self.assertNotEqual(transformers.AutoModelForCausalLM.from_pretrained.call_args.kwargs['revision'],'private-candidate')
        merged.to.assert_called_once_with('cuda')
        decorator.assert_called_once_with(duration=45)

    def test_candidate_run_cannot_overwrite_the_current_adapter(self):
        from lusus.train import output_paths
        from lusus.knowledge import STATE
        candidate=STATE/'runs'/'test-isolation'
        output,checkpoint,progress=output_paths(candidate)
        self.assertEqual(output,candidate.resolve()/'adapter')
        self.assertNotEqual(output,(STATE/'adapter').resolve())
        for path in (STATE/'adapter',STATE/'runs',STATE.parent/'outside'):
            with self.assertRaises(ValueError):output_paths(path)

    def test_disabled_or_unauthorized_host_never_calls_model(self):
        app=Mock();env={'LUSUS_BACKEND_TOKEN':'test-only','LUSUS_ENABLED':'0'}
        self.assertEqual(answer(app,'wrong','{}',env)['_status'],401)
        self.assertEqual(answer(app,'test-only','{}',env)['_status'],503)
        app.chat.assert_not_called();self.assertFalse(health(app,env)['configured'])

    def test_hosted_weights_cannot_load_on_pc_even_if_enabled(self):
        with self.assertRaises(PermissionError):load_hosted_model(Mock(),{'LUSUS_ENABLED':'1'})
        with self.assertRaises(PermissionError):load_hosted_model(Mock(),{'SPACES_ZERO_GPU':'1'})

    def test_noninteractive_start_and_training_require_consent_before_imports(self):
        from lusus.model import load_model
        from lusus import consent
        with patch.object(consent,'_approved',set()),patch.object(consent.sys.stdin,'isatty',return_value=False):
            for training in (False,True):
                with self.assertRaises(PermissionError):load_model(training=training)

    def test_public_bundle_contains_allowlisted_source_no_weights_or_state(self):
        stage=prepare()
        manifest=json.loads((stage/'manifest.json').read_text(encoding='utf-8'))
        self.assertEqual(set(manifest),{'app.py','README.md','requirements.txt',*('lusus/'+name for name in PUBLIC_MODULES)})
        self.assertFalse(any('adapter' in name or 'access-code' in name or name.endswith('.sqlite3') for name in manifest))


if __name__=='__main__':unittest.main()
