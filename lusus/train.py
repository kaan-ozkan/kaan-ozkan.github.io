"""QLoRA supervised fine-tuning, with assistant-only loss and held-out validation."""
from __future__ import annotations
import argparse
import json
import random
import time
from pathlib import Path
from .knowledge import STATE, utc
from .model import configure_environment, load_model
from .prepare import MODEL_ID


def output_paths(run_dir=None):
    if run_dir is None:return STATE/'adapter',STATE/'checkpoints',STATE/'training-progress.json'
    run=Path(run_dir).resolve();allowed=(STATE/'runs').resolve()
    if run==allowed or not run.is_relative_to(allowed):raise ValueError('A candidate run must be a dedicated directory under .local/lusus/runs.')
    if (run/'adapter/training-report.json').exists():raise ValueError('This candidate run already completed; choose a new run directory.')
    return run/'adapter',run/'checkpoints',run/'training-progress.json'


def encode_record(record, tokenizer, length):
    messages = record['messages']
    prefix = tokenizer.apply_chat_template(messages[:-1], tokenize=True, add_generation_prompt=True)
    complete = tokenizer.apply_chat_template(messages, tokenize=True, add_generation_prompt=False)
    # Drop examples with no answer left, rather than teaching the assistant to
    # reproduce system instructions or silently train on an all-masked sample.
    if len(prefix) >= length - 16: return None
    tokens = complete[:length]
    return {'input_ids': tokens, 'attention_mask': [1] * len(tokens), 'labels': [-100] * len(prefix) + tokens[len(prefix):]}


def main():
    parser = argparse.ArgumentParser(); parser.add_argument('--steps', type=int, default=40); parser.add_argument('--length', type=int, default=1280); parser.add_argument('--rank', type=int, default=16); parser.add_argument('--learning-rate', type=float, default=3e-5); parser.add_argument('--run-dir',help='Isolated candidate directory under .local/lusus/runs; preserves the current adapter'); args = parser.parse_args()
    if args.steps < 1 or args.length < 256: raise ValueError('Invalid training parameters')
    output,checkpoint,progress=output_paths(args.run_dir)
    progress.parent.mkdir(parents=True,exist_ok=True)
    def record_progress(stage,**values):
        temporary=progress.with_suffix('.tmp')
        temporary.write_text(json.dumps({'stage':stage,'updatedAt':utc(),'plannedSteps':args.steps,**values},indent=2),encoding='utf-8');temporary.replace(progress)
    record_progress('awaiting_confirmation')
    from .consent import require_gpu_consent
    require_gpu_consent('TRAIN')
    record_progress('loading_model')
    configure_environment()
    import torch
    from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training
    from transformers import Trainer, TrainerCallback, TrainingArguments, DataCollatorForSeq2Seq, set_seed
    set_seed(721)
    model, tokenizer = load_model(training=True)
    model = prepare_model_for_kbit_training(model, use_gradient_checkpointing=True)
    model = get_peft_model(model, LoraConfig(r=args.rank, lora_alpha=args.rank * 2, lora_dropout=.05, target_modules=['q_proj', 'k_proj', 'v_proj', 'o_proj', 'gate_proj', 'up_proj', 'down_proj'], bias='none', task_type='CAUSAL_LM'))
    model.config.use_cache = False
    def records(name):
        raw = [json.loads(line) for line in (STATE / 'training' / f'{name}.jsonl').read_text(encoding='utf-8').splitlines() if line.strip()]
        result = [encoded for record in raw if (encoded := encode_record(record, tokenizer, args.length))]
        random.Random(721).shuffle(result)
        return result
    train, validation = records('train'), records('validation')
    if len(train) < 20 or len(validation) < 5: raise ValueError('Not enough usable grounded examples. Run python -m lusus.prepare.')
    model.print_trainable_parameters()
    class ProgressCallback(TrainerCallback):
        def on_log(self,args,state,control,logs=None,**kwargs):
            record_progress('training' if state.global_step else 'initial_evaluation',step=state.global_step,epoch=state.epoch,metrics=logs or {})
    options = TrainingArguments(output_dir=str(checkpoint), per_device_train_batch_size=1, per_device_eval_batch_size=1, gradient_accumulation_steps=4, max_steps=args.steps, learning_rate=args.learning_rate, warmup_ratio=.05, lr_scheduler_type='cosine', bf16=True, optim='adamw_torch', logging_steps=5, save_steps=50, save_total_limit=2, eval_strategy='no', gradient_checkpointing=True, gradient_checkpointing_kwargs={'use_reentrant': False}, report_to='none', dataloader_num_workers=0, seed=721, disable_tqdm=True)
    trainer = Trainer(model=model, args=options, train_dataset=train, eval_dataset=validation[:48], callbacks=[ProgressCallback()], data_collator=DataCollatorForSeq2Seq(tokenizer, padding=True, pad_to_multiple_of=8, label_pad_token_id=-100))
    before = trainer.evaluate(); started = time.monotonic()
    print(json.dumps({'stage': 'training', 'steps': args.steps, 'examples': len(train), 'heldOutExamples': len(validation), 'before': before}), flush=True)
    result = trainer.train()
    after = trainer.evaluate()
    trainer.save_model(str(output)); tokenizer.save_pretrained(output)
    report = {'trainedAt': utc(), 'baseModel': MODEL_ID, 'method': 'NF4 QLoRA; assistant-only loss', 'steps': args.steps, 'rank': args.rank, 'sequenceLength': args.length, 'trainingExamples': len(train), 'heldOutExamples': len(validation), 'before': before, 'after': after, 'training': result.metrics, 'durationSeconds': time.monotonic() - started, 'gpu': torch.cuda.get_device_name(), 'peakAllocatedGB': torch.cuda.max_memory_allocated() / 1024**3, 'limitation': 'Pilot adapter; held-out loss alone does not establish useful advice. Runtime evaluation and citations remain necessary.'}
    (output / 'training-report.json').write_text(json.dumps(report, indent=2), encoding='utf-8')
    record_progress('completed',step=args.steps,report=str(output/'training-report.json'))
    print(json.dumps(report), flush=True)


if __name__ == '__main__': main()
