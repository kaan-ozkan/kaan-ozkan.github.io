# Lusus on free ZeroGPU

The website uses a Cloudflare Worker to call a Hugging Face Gradio ZeroGPU
Space. Your PC can be off. The existing Qwen3-4B adapter is reused; migration
does not train a model. The Worker is `forever-lusus`, entirely separate from
the `forever-auction-clock` collector trigger.

**Current rollout: hosted inference activated with the user's explicit approval
on 2026-12-16.** Packaging, tests and deployment alone do not authorize starting
Lusus. Ask the user before a new hosted activation/test batch, any
real inference test, local model start/restart, or training. See [AGENTS.md](../../AGENTS.md).
Local entry points also require fresh interactive `START` or `TRAIN` consent.
Never feed that confirmation on the user's behalf.

Uploaded with the user's approval on 2026-12-16:

- Private adapter: `mashimashmashi/lusus-adapter-private` (uploaded weights verified against the local SHA256).
- [ZeroGPU Space](https://huggingface.co/spaces/mashimashmashi/lusus-auction-assistant): activated with `LUSUS_ENABLED=1` after approval.
- [Website bridge health](https://forever-lusus.kozkan5624.workers.dev/health): all four connection secrets configured; hosted inference enabled.

The Hugging Face token's permissions were sufficient for the private upload,
Space creation and configuration. The initial upload was verified without
inference; subsequent activation and real hosted checks were separately approved.

An approved local full pass (240 steps, all 957 examples) took 26m 41s of
training on the 4090 Laptop GPU, plus final evaluation/save. The final checkpoint
and saved step-200 checkpoint were uploaded to separate private model branches.
Both failed two of the four stricter raw-response smoke cases; the stable
40-step adapter passed all four on the same reviewed cases. The live Space uses
stable `main`; candidate branches are retained for research, not promoted.
No local Lusus service is running after the completed training run.

## Account and deployment

As checked on 2026-12-16, free personal accounts with verified email, older than
30 days and in good standing can host two ZeroGPU Spaces. Free authenticated
usage has five GPU minutes per day, with queues and cold starts. The Worker
uses the owner's HF token, so requests share that account's quota. Anonymous
usage has a smaller allowance. See [HF's current requirements](https://huggingface.co/docs/hub/spaces-zerogpu).
No paid hardware or local fallback is provisioned. Accounts with paid credits
can be billed by HF after their free quota; use a free account without credits
for this $0 deployment.

From this repository, sign in securely with a token able to create/manage your
personal model and Space repositories. Never paste it into chat or public files:

```powershell
.local/lusus-env/Scripts/hf.exe auth login
.local/lusus-env/Scripts/python.exe -m lusus.deploy_zerogpu --prepare-only
node .local/cloudflare-tools/node_modules/wrangler/wrangler-dist/cli.js deploy --config ops/lusus-zerogpu/wrangler.jsonc
.local/lusus-env/Scripts/python.exe -m lusus.deploy_zerogpu --deploy
```

`--prepare-only` needs no HF account. `--deploy` creates the private model
`<owner>/lusus-adapter-private`, uploads only its adapter config and safetensors,
and creates the public Gradio Space `<owner>/lusus-auction-assistant` explicitly
on `zero-a10g` (HF's legacy API identifier for ZeroGPU). Rejected free eligibility
stops deployment. It never substitutes another hardware tier.

The public Space upload is restricted to the source allowlist and a hash
manifest in `.local/lusus/zerogpu-stage`. No training examples, private SQLite
index, access code, weights, chat history, or raw market archive are published.
Its runtime builds an ephemeral item index from the existing public snapshot and
recipe catalog. References/charts refresh on demand. The trained adapter lives
in a private model repository. Future code changes require rerunning deployment;
they do not automatically sync from GitHub Pages.

Secrets are set with SDK calls and Wrangler stdin, without echoing values:

- Space: `HF_TOKEN`, `LUSUS_BACKEND_TOKEN`, `LUSUS_ENABLED=0`.
- Space variable: `LUSUS_ADAPTER_REPO`.
- Optional Space variable: `LUSUS_ADAPTER_REVISION`, default `main`, to test a private candidate branch without overwriting the working adapter.
- Worker: `HF_TOKEN`, `HF_SPACE_URL`, `LUSUS_BACKEND_TOKEN`, `CHAT_ACCESS_SHA256`.
- Worker variable: `LUSUS_ENABLED` in `wrangler.jsonc` (currently `1` after approved activation; set `0` before a disabled rollout).

The website uses **Activate AI** instead of a password prompt. The Worker issues
a signed 30-day browser session, remembered in local storage across tabs/reloads.
**Deactivate AI** clears that browser's activation, including other open tabs.
An expired session returns to the activation button without asking for a code.
Activation itself is CPU-only and does not run inference or training.

This is a public opt-in flow: visitors to the website can activate chat. The
Worker signs sessions with its existing private `CHAT_ACCESS_SHA256` secret;
that secret and the HF/backend tokens remain server-side. Owner-only evaluation
still requires the owner's HF token. The old access code remains supported for
older clients and optional local mode, but the hosted UI never asks for it.
The same backend token must be on both services; rerunning deployment
rotates it. Runtime HF credentials should have only private adapter read access;
replace the deployment token with a read-scoped token after setup if available.

## Activation, only after explicit approval

After account connection, deploy and inspect the Space's CPU-only build logs and
`/health` on the Worker. Disabled builds do not import torch or load weights.
Do not send `/chat` as a deployment smoke test.

Once the user explicitly approves **hosted activation/testing**, change the
Space secret `LUSUS_ENABLED` to `1`. The Space will load the pinned base and
private adapter on startup, merge in CPU memory, and register CUDA placement
using ZeroGPU's virtual startup mode. Only generation runs in a timed
`@spaces.GPU(duration=45)` function. Keep the Worker disabled until the Space
reports ready through its CPU health endpoint. Then change the Worker variable
to `1` and redeploy the Worker. Check one real route-change conversation only
with that approval. Do not run local Lusus for this test.

To disable again, change **both** enable flags to `0` and redeploy/restart as
needed. A later `--deploy` always resets the Space flag to `0`; reset the Worker
flag too before maintenance. No script activates inference as part of deployment.

## Website behavior and limits

`assets/research-config.json` pins the hosted Worker. Browser requests use HTTPS
and do not need local-network permission. Chat uses the remembered browser
activation, with browser-local history. Questions/context are sent to Cloudflare and HF for
inference. Neither application explicitly logs chat content; hosting platforms
still process requests. Worker observability and Gradio analytics are disabled.

The bridge uses Gradio's queued REST/SSE endpoint with a bounded response and
110-second total timeout. Quota/startup/provider failures return a clear error,
with no invented reply, automatic retry, paid inference, or local fallback.
**Stop waiting** disconnects the browser; a queued/running cloud request may
continue until its own limit. It does not promise to cancel remote GPU work.

For an explicitly approved local session, edit the endpoint to
`http://127.0.0.1:8766` and follow [the local guide](../../lusus/README.md).
The browser will never automatically switch to that endpoint.

## CPU-only regression checks

The hidden Gradio `evaluate` endpoint is owner-only: it requires the owner's
server-side HF token, an enabled model, and the shared generation lock. It runs
only the same four fixed smoke cases used by `lusus.evaluate`; it cannot select
a model or accept arbitrary test prompts. It reports both raw and filtered
answers. These checks consume real ZeroGPU quota and require explicit approval.
Use `LUSUS_ADAPTER_REVISION` to compare a private candidate branch before replacing
the working `main` adapter. Do not upload evaluation transcripts to public repos.

Two startup compatibility details matter: PEFT must receive `torch_device='cpu'`
when loading the private adapter, and the Worker uses manual redirects and rejects
non-2xx responses. This avoids CUDA access before ZeroGPU allocation and avoids
unsupported `redirect: 'error'` behavior with the configured Worker date. Redirects
never forward provider credentials to another host. Provider failures expose only
a safe stage/type diagnostic, never provider response bodies or secrets.

```powershell
python -m unittest discover -s tests -p 'test_lusus*.py' -v
node --test tests/item-research.test.mjs tests/lusus-zerogpu.test.mjs
python collector/build_site.py --ui-only
node tests/browser-check.mjs
node --input-type=module -e "process.env.LUSUS_TEST_HOSTED='1'; await import('./tests/browser-check.mjs')"
```

Tests use fake replies and fixture markets, including the reported Vulture
Gizzard/Felcloth reverse-route failure. They verify route parsing, destination
fees, snapshot-bound history, rejection of stale recommendations, origin/auth
checks, disabled hosting, secret isolation, Gradio event parsing and failure
behavior. They do not load weights, train, or consume GPU quota.
