# Personal Gemini research chat

**Legacy integration:** the current site uses [local Lusus](../../lusus/README.md).
Do not run this setup script for the current UI. There is no Gemini fallback
from Lusus; this guide preserves the earlier implementation for reference.

The live Worker is `https://forever-item-research.kozkan5624.workers.dev`.
It serves the in-site research panel; the separate auction clock is unaffected.
No database, paid Workers binding, or new paid Cloudflare plan is required.

## One-time connection

1. Open [Google AI Studio keys](https://aistudio.google.com/apikey). Create a key
   in a **separate project with no billing account linked**. Keep that project on
   the Free tier. Do not enable billing for this feature.
2. From the repository root, run:

   ```powershell
   pwsh -File ops/gemini-research/setup.ps1
   ```

   The script asks you to confirm the unbilled project and prompts for the API
   key privately. It sends secrets to Cloudflare over stdin, never through a
   command argument or a plaintext key file. It requires the existing isolated
   Wrangler install/login used for the auction clock.
   If those local tools are missing, install and sign in first:

   ```powershell
   npm install --prefix .local/cloudflare-tools wrangler@4.173.1
   node .local/cloudflare-tools/node_modules/wrangler/wrangler-dist/cli.js login
   ```
3. Copy the **private chat access code** printed by the script into the website's
   research panel. This is not the Gemini API key. A local copy is saved in
   ignored `.local/gemini-chat-access.txt`. Reload the page or check the panel's
   connection after setup.

No card, prepaid credits, or paid plan is part of these steps. Google billing
status cannot be verified from an API key by this Worker: the setup confirmation
records your configuration, not an automated billing audit. The unbilled Google
project is what prevents Google charges, including if model pricing changes.

## Cost boundaries and references

The model is pinned to **`gemini-3.1-flash-lite`**, documented as free input/output
on eligible Free-tier projects. No model selection, automatic retries, paid
fallback, native Google Search, Maps, explicit caching, or other paid tools are
enabled. Quota exhaustion stops the request. Output is capped at 2,048 tokens.
See [model pricing](https://aistudio.google.com/docs/models/gemini-3.1-flash-lite#pricing)
and [project billing](https://aistudio.google.com/docs/billing).

Current free-tier pricing does not include native Google Search grounding for
this model. Instead, the Worker fetches the selected public ForeverDB item page
and AuctionHouse profession recipes. It derives direct uses, recipes creating
the item, and downstream uses of crafted materials. References are cited and
marked with check timestamps. Unsupported item effects stay unverified. This is
reference-based research, not a general live web-search agent.

Only the selected item is looked up. Item facts are cached for one day and the
shared recipe catalog for one week using the included Workers Cache API. The
model receives only bounded excerpts and matching recipe facts; no bulk archive
is published. Source prices are not allowed to replace the dated market brief.

## Access and data

`GEMINI_API_KEY`, `CHAT_ACCESS_SHA256`, and `GEMINI_FREE_PROJECT=unbilled` are
encrypted Worker secrets. The browser receives neither the Gemini key nor a
Google account token. Its private access code is kept only in session storage.
Origin checks and access-code verification precede reference or Gemini calls.
The code permits only fixed reference hosts and a fixed Google model endpoint.
No user-supplied fetch URLs or paid tools are accepted. Provider errors are
redacted; no questions, keys, or responses are explicitly logged by the Worker.

Conversation history is kept in this browser and scoped by item. The next
request uses a bounded set of recent turns plus fresh market context. Clearing
an item chat removes its local messages. There is no cloud transcript database.

## Deployment and checks

```powershell
node --test tests/gemini-worker.test.mjs
node .local/cloudflare-tools/node_modules/wrangler/wrangler-dist/cli.js deploy --config ops/gemini-research/wrangler.jsonc
```

`GET /health` is read-only and does not call Gemini. `POST /session` validates the
private code without a model request. `POST /chat` requires the allowed website
origin, the private code, a valid item ID, and bounded briefing/messages. AI
activation remains visibly unavailable until all three secrets are present.
