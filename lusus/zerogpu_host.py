"""Hugging Face entry point. Disabled until explicit hosted activation.

Never import torch or load weights on a developer's machine. The active path
requires both an explicit enable secret and the platform's ZeroGPU environment.
"""
import hmac
import json
import os
from .service import App, validate
from .knowledge import Knowledge


def enabled(env=os.environ):
    return env.get('LUSUS_ENABLED') == '1'


def authorize(token, env=os.environ):
    expected=env.get('LUSUS_BACKEND_TOKEN','')
    return bool(expected and isinstance(token,str) and len(token)<=240 and hmac.compare_digest(token,expected))


def health(app, env=os.environ):
    return {'service':'lusus','backend':'zerogpu','local':False,'configured':bool(enabled(env) and app.model),
        'status':'ready' if enabled(env) and app.model else 'Hosted inference is disabled pending confirmation.',
        'knowledge':app.knowledge.stats(),'nativeSearch':False,'model':'Lusus · Qwen3-4B'}


def answer(app, token, payload, env=os.environ):
    if not authorize(token,env):return {'error':{'code':'unauthorized','message':'Invalid hosted service token.'},'_status':401}
    if not enabled(env):return {'error':{'code':'hosting_disabled','message':'Hosted inference is disabled pending confirmation.'},'_status':503}
    if not isinstance(payload,str) or len(payload.encode())>128000:return {'error':{'code':'invalid_request','message':'Invalid request size.'},'_status':400}
    try:body=validate(json.loads(payload))
    except (ValueError,TypeError):return {'error':{'code':'invalid_request','message':'Invalid conversation.'},'_status':400}
    try:
        result,status=app.chat(body)
        return {**result,'local':False,'backend':'zerogpu','_status':status}
    except Exception:
        # Provider exception bodies may include headers. Never expose them.
        return {'error':{'code':'hosted_unavailable','message':'ZeroGPU could not complete this reply. Quota or capacity may be unavailable. No local or paid fallback was used.'},'_status':503}


def load_hosted_model(gpu_decorator, env=os.environ):
    if not enabled(env) or not env.get('SPACES_ZERO_GPU'):
        raise PermissionError('Hosted weights may load only on an explicitly enabled ZeroGPU Space. Local GPU use is forbidden here.')
    adapter_repo=env.get('LUSUS_ADAPTER_REPO','')
    if not adapter_repo or not env.get('HF_TOKEN'):raise ValueError('Private adapter repository and token are required.')
    # Everything below executes only on HF after the user approves activation.
    import torch
    from transformers import AutoTokenizer,AutoModelForCausalLM
    from peft import PeftModel
    from .prepare import MODEL_ID,MODEL_REVISION
    torch.set_num_threads(4)
    tokenizer=AutoTokenizer.from_pretrained(MODEL_ID,revision=MODEL_REVISION,trust_remote_code=False)
    tokenizer.pad_token=tokenizer.eos_token
    base=AutoModelForCausalLM.from_pretrained(MODEL_ID,revision=MODEL_REVISION,torch_dtype=torch.bfloat16,device_map='cpu',trust_remote_code=False)
    model=PeftModel.from_pretrained(base,adapter_repo,token=env['HF_TOKEN'],is_trainable=False).merge_and_unload(safe_merge=True).eval()
    # ZeroGPU registers module-scope placement for its startup pack/offload step.
    # No model construction or training occurs inside the timed GPU function.
    model=model.to('cuda')

    @gpu_decorator(duration=45)
    def generate(system,messages,max_tokens):
        prompt=[{'role':'system','content':system},*[{'role':m['role'],'content':m['text']} for m in messages]]
        while len(prompt)>2 and len(tokenizer.apply_chat_template(prompt,tokenize=True,add_generation_prompt=True))>3600:del prompt[1:3]
        inputs=tokenizer.apply_chat_template(prompt,tokenize=True,add_generation_prompt=True,return_dict=True,return_tensors='pt').to('cuda')
        if inputs['input_ids'].shape[-1]>4500:raise ValueError('Context is too large.')
        with torch.inference_mode():output=model.generate(**inputs,max_new_tokens=min(260,max_tokens),do_sample=False,use_cache=True,pad_token_id=tokenizer.pad_token_id,repetition_penalty=1.05)
        return tokenizer.decode(output[0][inputs['input_ids'].shape[-1]:],skip_special_tokens=True).strip()

    class HostedModel:
        def reply(self,system,messages,max_tokens=260,cancel_event=None):
            if cancel_event is not None and cancel_event.is_set():return ''
            return generate(system,messages,max_tokens)
    result=HostedModel();result.tokenizer=tokenizer
    return result


def build_app():
    import spaces
    import gradio as gr
    app=App()
    if enabled():
        app.model=load_hosted_model(spaces.GPU)
        # CPU-only public metadata bootstrap; no training dataset or raw archive
        # is uploaded into the public Space repository.
        app.refresh()
        from .prepare import load_sources
        snapshot,catalog=load_sources(refresh=False)
        app.knowledge.build(snapshot,catalog)
    with gr.Blocks(title='Lusus hosted service',analytics_enabled=False) as demo:
        gr.Markdown('Lusus · private website backend. Inference stays disabled until its owner explicitly activates it. No local or paid fallback.')
        token=gr.Textbox(type='password',visible=False,value='')
        payload=gr.Textbox(visible=False,value='')
        output=gr.JSON(visible=False)
        probe=gr.Button('Service status')
        probe.click(lambda:health(app),inputs=[],outputs=output,api_name='health',queue=False)
        run=gr.Button('Private API',visible=False)
        run.click(lambda service_token,body:answer(app,service_token,body),inputs=[token,payload],outputs=output,api_name='chat',concurrency_limit=1)
    return demo.queue(max_size=4,default_concurrency_limit=1)
