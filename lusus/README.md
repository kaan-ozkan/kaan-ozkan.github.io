# Lusus · local auction assistant

The website now uses the [ZeroGPU hosting bridge](../ops/lusus-zerogpu/README.md),
activated after explicit user approval. This file documents
the optional local mode. **Ask before every local start/restart, real inference
test or training run.** Commands below are operator instructions, not standing
permission to execute them. Local start/training require interactive consent.

Lusus is a fine-tuned open model running on this PC, with a local SQLite item
index and fresh auction snapshots. It makes no paid API or cloud-inference calls.
Its lotus–fox icon is an original small SVG in `assets/lusus-mark.svg`.

The inspected GPU is **RTX 4090 Laptop, 16 GB VRAM**, with 32 GB system RAM.
The pilot uses **Qwen3-4B-Instruct-2507**, pinned to revision
`cdbee75f17c01a7cc42f958dc650907174af0554`, under Apache 2.0. This is supervised
QLoRA fine-tuning of pretrained weights, not training a language model from zero.

## Use

After initial preparation/training:

Only after the user explicitly approves starting the local GPU session:

```powershell
pwsh -File lusus/start.ps1
```

Keep that terminal running. Open the [dashboard](https://kaan-ozkan.github.io/#arbitrage)
and press Lusus's icon. Paste the **private access code** from
`.local/lusus/access-code.txt` into the panel. It is a local chat password, not an
external API key. The header button opens **Market advice**; each item's button
opens its own conversation. Chats are saved only in that browser.

To stop a background instance and release its GPU memory:
`pwsh -File lusus/stop.ps1`. Starting an already running instance prints its URL.

The browser may ask permission to connect to this PC's local network. If it
blocks that connection, use the same dashboard served locally:
<http://127.0.0.1:8766/#arbitrage>. It serves the current UI and retrieves the
published auction data. Lusus is available while this computer/service is on;
GitHub Pages cannot run the GPU model by itself. This setup does not expose a
public GPU endpoint or add a tunnel.

`GET http://127.0.0.1:8766/health` reports readiness, the model, and index counts.
Loading the model may take a little time. `POST /session` checks the code without
generating text. `POST /chat` accepts only authenticated, bounded item/global
conversations from the dashboard origin. No arbitrary tools/model selectors are
accepted. Requests are serialized so concurrent chats cannot exhaust GPU memory.
Source excerpts, codes, chats, and replies are not logged by the HTTP service.

## Initial installation / retraining

```powershell
pwsh -File lusus/setup.ps1 -Steps 40
```

Everything is installed under ignored `.local/`, including an isolated Python
environment, CUDA PyTorch, the downloaded model, the item index, training examples,
checkpoints and LoRA adapter. Expect several GB of downloads and GPU work. No
billing account, card, Gemini key, Ollama, Linux/WSL or paid service is required.
Normal electricity/network costs still apply.

Inference uses BF16 base weights on the GPU; it does not repeatedly dequantize
the training NF4 weights. The second pilot uses a lower learning rate, includes
normal conversations, and trains on quotes inside the system context to match
the real chat. `LUSUS_ADAPTER_SCALE` can select 0.05–1 for deliberate evaluations;
the default is 1 and the browser cannot change it. Replies are bounded to 260 new tokens. The
generation report records the actual scale and can compare with adapters disabled.

For serving, the adapter is merged into those BF16 weights once at startup.
Optional reference/history context is packed into a 2,800-token system budget;
older conversation turns are dropped when necessary. Public item facts, chart
summaries and checked book levels take priority over duplicated prose. Item
references and history requests run in parallel, and history is cached by source
version. **Stop** cancels local generation. The local dashboard initially serves
the cached snapshot with its original timestamps while refreshing separately.

The individual stages are also available:

```powershell
.local/lusus-env/Scripts/python.exe -m lusus.prepare
.local/lusus-env/Scripts/python.exe -m lusus.train --steps 40 --length 1280 --rank 16 --learning-rate 0.00003
.local/lusus-env/Scripts/python.exe -m lusus.evaluate
.local/lusus-env/Scripts/python.exe -m lusus.service
```

Only LoRA adapters are trained; base weights are quantized to NF4. Training uses
assistant-only loss, gradient checkpointing, BF16 compute, one example per GPU
batch and four accumulated batches per step. Validation item IDs are separate
from training item IDs, and identical synthetic scenarios stay in one split.
There is no paid teacher generating examples. Training and evaluation reports
are saved next to the adapter. A small pilot's lower loss is not proof of good
trading advice; inspect the held-out replies and runtime checks before relying
on it. Retraining is a deliberate command, not an hourly task.

## Isolated training candidates

To preserve the current adapter during an approved training run, select a new
directory under `.local/lusus/runs`:

```powershell
.local/lusus-env/Scripts/python.exe -m lusus.train --steps 240 --run-dir .local/lusus/runs/my-candidate
```

The terminal requires the user to type `TRAIN`. The candidate adapter and its
checkpoints stay in that directory, with atomic progress updates in
`training-progress.json`. Existing completed candidate directories are rejected.
The default `.local/lusus/adapter` remains unchanged. Compare held-out results and
real response checks before promoting the candidate. Four fixed smoke cases are
shared with the owner-only hosted evaluation endpoint; they are not a broad
quality benchmark. Hosted evaluation requires separate owner authorization and
explicit approval for that real inference batch.

## Knowledge and market context

The index covers metadata for all items in the available snapshot and recipe
catalog. It records recipe outputs, ingredients, downstream crafts, vendor values
and source URLs. Exact available coverage is reported by `/health`; it does not
mean every item's quest, drop location or effect has been verified. The selected
public ForeverDB item page is checked on demand, cached locally for one day, and
cited. Profession recipes refresh weekly. No bulk Wowhead scrape is performed.
Unknown uses remain unverified. Classic-only information is not treated as
confirmed Forever behavior.

Current data stays outside the model weights: the service refreshes the published
snapshot (at most once per two minutes during use), computes fee-adjusted
candidates across the full snapshot, and retrieves the relevant item history.
The browser also sends its dated chart/route context. The prompt distinguishes
different timestamps, unknown demand, actual cheap depth versus total stock,
spikes, fees, deposits, expiry and sale-mail delay. The model writes the
explanation; deterministic code computes the supplied monetary comparisons.

The 4B pilot is not a dependable arithmetic reasoner. Purchase ceilings are
displayed directly in **Calculated trade figures**, and sentences redefining
those bounds are removed from model prose, whether correct or incorrect. Raw
offline generations remain in evaluation reports. This does not establish broad
answer accuracy: source citations, the computed figures, and small-lot judgment
remain essential. Public reference pages' older AH scans are stripped before
their static item facts enter the model.

Source outages are explicit; cached observations retain their timestamps.
The local model cannot execute trades, guarantee profits, or do general web
search. Fresh prices must never be learned as permanent item facts.

## Checks

```powershell
python -m unittest tests.test_lusus -v
node --test tests/item-research.test.mjs tests/sales-history.test.mjs
```

References: [model card](https://huggingface.co/Qwen/Qwen3-4B-Instruct-2507),
[QLoRA / quantized adapters](https://huggingface.co/docs/peft/en/developer_guides/quantization),
[Windows bitsandbytes support](https://huggingface.co/docs/bitsandbytes/en/installation).
