"""Pinned local GPU model. No cloud inference or API keys."""
from __future__ import annotations
import os
from pathlib import Path
from .knowledge import STATE
from .prepare import MODEL_ID, MODEL_REVISION


def configure_environment():
    os.environ.setdefault('HF_HOME', str(STATE / 'hf'))
    os.environ.setdefault('HF_HUB_DISABLE_TELEMETRY', '1')
    os.environ.setdefault('TOKENIZERS_PARALLELISM', 'false')
    os.environ.setdefault('HF_HUB_DISABLE_SYMLINKS_WARNING', '1')


def load_model(adapter=None, training=False):
    from .consent import require_gpu_consent
    require_gpu_consent('TRAIN' if training else 'START')
    configure_environment()
    import torch
    from transformers import AutoTokenizer, AutoModelForCausalLM, BitsAndBytesConfig
    if not torch.cuda.is_available(): raise RuntimeError('Lusus needs a working CUDA GPU runtime. Run lusus/setup.ps1.')
    torch.set_num_threads(4)
    tokenizer = AutoTokenizer.from_pretrained(MODEL_ID, revision=MODEL_REVISION, trust_remote_code=False)
    tokenizer.pad_token = tokenizer.eos_token; tokenizer.padding_side = 'right'
    quantization = BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type='nf4', bnb_4bit_compute_dtype=torch.bfloat16, bnb_4bit_use_double_quant=True)
    # QLoRA saves training memory. The 4B base also fits in BF16 for inference
    # on this 16GB GPU, avoiding per-token 4-bit dequantization overhead.
    model = AutoModelForCausalLM.from_pretrained(MODEL_ID, revision=MODEL_REVISION, **({'quantization_config': quantization} if training else {}), device_map={'': 0}, torch_dtype=torch.bfloat16, attn_implementation='sdpa', trust_remote_code=False)
    if adapter:
        from peft import PeftModel
        model = PeftModel.from_pretrained(model, str(adapter), is_trainable=training)
    if not training: model.eval()
    return model, tokenizer


class LocalModel:
    def __init__(self, adapter=None, merge=True):
        adapter = Path(adapter or STATE / 'adapter')
        if not (adapter / 'adapter_config.json').exists(): raise RuntimeError('No trained Lusus adapter. Run lusus/train.py through the setup script first.')
        self.model, self.tokenizer = load_model(adapter)
        self.adapter = adapter
        self.scale = float(os.environ.get('LUSUS_ADAPTER_SCALE', '1'))
        if not .05 <= self.scale <= 1: raise ValueError('Adapter scale must be between 0.05 and 1')
        from peft.tuners.lora.layer import LoraLayer
        for layer in self.model.modules():
            if isinstance(layer, LoraLayer): layer.set_scale('default', self.scale)
        # Merge once into the BF16 base for serving. This removes hundreds of
        # tiny LoRA matrix launches per token, especially costly on Windows.
        if merge: self.model = self.model.merge_and_unload(safe_merge=True)
        if merge:
            import gc, torch
            gc.collect(); torch.cuda.empty_cache()

    def reply(self, system, messages, max_tokens=260, cancel_event=None):
        import torch
        from transformers import StoppingCriteria, StoppingCriteriaList
        class Cancelled(StoppingCriteria):
            def __call__(self, *_args, **_kwargs): return cancel_event is not None and cancel_event.is_set()
        if cancel_event is not None and cancel_event.is_set(): return ''
        prompt = [{'role': 'system', 'content': system}, *[{'role': message['role'], 'content': message['text']} for message in messages]]
        # Keep newest turns and never truncate system facts into a misleading fragment.
        while len(prompt) > 2 and len(self.tokenizer.apply_chat_template(prompt, tokenize=True, add_generation_prompt=True)) > 3600:
            del prompt[1:3]
        inputs = self.tokenizer.apply_chat_template(prompt, tokenize=True, add_generation_prompt=True, return_dict=True, return_tensors='pt').to(self.model.device)
        if inputs['input_ids'].shape[-1] > 4500: raise ValueError('Item context is too large. Ask a shorter question or clear this conversation.')
        with torch.inference_mode():
            outputs = self.model.generate(**inputs, max_new_tokens=max_tokens, do_sample=False, use_cache=True, pad_token_id=self.tokenizer.pad_token_id, repetition_penalty=1.05, stopping_criteria=StoppingCriteriaList([Cancelled()]) if cancel_event is not None else None)
        return self.tokenizer.decode(outputs[0][inputs['input_ids'].shape[-1]:], skip_special_tokens=True).strip()
