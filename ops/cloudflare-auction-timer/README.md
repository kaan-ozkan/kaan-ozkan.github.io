# Independent auction clock

Cloudflare Cron calls this small Worker every ten minutes. It checks the public
freshness file and, when the last actual provider fetch is at least 59 minutes old,
dispatches GitHub's **Auction collection timer**. That timer checks active runs
and dispatches **Refresh auction markets**. The collector independently enforces
its full 60-minute provider polling limit, waiting up to 90 seconds if dispatch
arrives early. This one-minute lead prevents startup jitter from losing a tick.
Missing status initiates recovery; a failed
GitHub request fails the invocation and gets another opportunity next tick.

Cloudflare stores no market data, history, or icons. The only secret is a GitHub
fine-grained token restricted to `kaan-ozkan/kaan-ozkan.github.io` with repository
**Actions: read and write** permission. Store it as the encrypted Worker secret
`GITHUB_TOKEN`. It is sent only to `api.github.com`, never to the public site or
logs. Production has no public workers.dev route; `/health` is available only
through local or authorized previews and is read-only.

## Setup

The isolated Wrangler install lives in ignored `.local/cloudflare-tools`:

```powershell
npm install --prefix .local/cloudflare-tools --no-save --no-package-lock wrangler
node .local/cloudflare-tools/node_modules/wrangler/bin/wrangler.js login --scopes account:read user:read workers:write workers_scripts:write workers_tail:read
```

Create a fine-grained token in [GitHub token settings](https://github.com/settings/personal-access-tokens/new).
Select resource owner `kaan-ozkan`, only repository `kaan-ozkan.github.io`, and
repository permission **Actions: read and write**. Set an expiry appropriate to
the deployment and rotate the Worker secret before it expires. Do not paste
the token into chat or commit it.

After the Worker is provisioned in the connected Cloudflare account, paste the
token only into Wrangler's private prompt:

```powershell
node .local/cloudflare-tools/node_modules/wrangler/bin/wrangler.js secret put GITHUB_TOKEN --config ops/cloudflare-auction-timer/wrangler.jsonc
```

Deploy and enable the configured clock:

```powershell
node .local/cloudflare-tools/node_modules/wrangler/bin/wrangler.js deploy --config ops/cloudflare-auction-timer/wrangler.jsonc
```

Cloudflare cron changes can take up to 15 minutes to propagate. Verify an actual
Cron invocation in Workers logs, then the resulting GitHub timer/collector runs;
a healthy `/health` response alone does not prove scheduling. The new GitHub
native timer can remain as a fallback; both clocks enforce freshness before
dispatch, and the collector serializes requests and rechecks its own poll limit.

During deployment verification, the operator may temporarily set `VERIFY_UNTIL`
to an ISO timestamp a few minutes ahead. Until it expires, scheduled invocations
exercise the real GitHub credential even when data is fresh. They still dispatch
the timer with `force=false`; no provider polling guard is bypassed. Redeploy the
normal configuration after verification to remove this temporary variable.

Production verification: on **2026-12-15 at 16:27:15 UTC**, Cloudflare emitted a
real Cron event with outcome `ok`, no exceptions, and an accepted GitHub dispatch.
The resulting [GitHub timer run](https://github.com/kaan-ozkan/kaan-ozkan.github.io/actions/runs/49589399909)
completed successfully. Data was already fresh, so its collection guard correctly
avoided another provider poll. The temporary verification variable was then
removed by deploying the normal configuration. The earlier live test caught
Cloudflare's unsupported `redirect: "error"` default; authenticated requests now
use `manual`, which also prevents credentials following redirects.

```powershell
node --test tests/cloudflare-timer.test.mjs
node .local/cloudflare-tools/node_modules/wrangler/bin/wrangler.js deploy --dry-run --config ops/cloudflare-auction-timer/wrangler.jsonc
node .local/cloudflare-tools/node_modules/wrangler/bin/wrangler.js tail --config ops/cloudflare-auction-timer/wrangler.jsonc
```

To pause the independent clock, set `triggers.crons` to an empty array and
redeploy. To pause both clocks, also disable **Auction collection timer** in
GitHub Actions. The website and historical files remain available.

Sources: [Cloudflare Cron](https://developers.cloudflare.com/workers/configuration/cron-triggers/),
[Worker secrets](https://developers.cloudflare.com/workers/configuration/secrets/),
[GitHub workflow dispatch permissions](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event).
