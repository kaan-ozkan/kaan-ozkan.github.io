# Independent auction clock

Cloudflare Cron calls this small Worker **every minute**. It compares the public
freshness file with the provider's small `/api/markets` index (cached by the
provider for 60 seconds). Any newer Alliance, Horde, or Blackwater snapshot starts
**Refresh auction markets** directly, removing the extra GitHub timer hop. An
active collection/deployment prevents duplicate starts.

The collector independently rechecks the index and downloads only newer houses
using `?v={snapshot}` URLs. Equal versions reuse retained state; a newer version
does not wait for 60 minutes since our last download. Thus full market feeds are
fetched on source updates, not on every clock tick. If the index is unavailable,
the old hourly recovery guard is retained. Missing publication status also
initiates recovery. GitHub dispatch failures are visible and retry next minute.

This replaces the original fixed hourly phase, which added roughly 23 minutes in
the verified 2026-12-15 example: Alliance processed at 20:04:43 UTC, collected at
20:27:45. Expected remaining latency is index caching plus the next minute tick,
GitHub startup/build/deployment, and the browser's minute check; it is not a hard
latency guarantee.

Version-watcher verification on **2026-12-15 UTC**: the updated collector read the
21:04 source snapshots at **21:06:06**, and the [Pages run](https://github.com/kaan-ozkan/kaan-ozkan.github.io/actions/runs/49647285308)
completed at 21:06:48. After schedule propagation, a real `* * * * *` event at
**21:17:23** exercised direct dispatch and its [collection/deployment](https://github.com/kaan-ozkan/kaan-ozkan.github.io/actions/runs/49649616923)
succeeded, retaining the prior check time because the versions were equal. The
verification variable was then removed. The next real minute event at
**21:18:23**, on normal Worker version `ecad669e-897d-49ed-8f43-4d29c2bd36ec`,
correctly skipped matching versions with outcome `ok`, no exceptions, and 1 ms CPU.
The complete local calculation/collector/clock suite passed 99 tests.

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
native timer remains as a fallback; both clocks compare source versions before
dispatch, and collection is serialized and independently deduplicated.

During deployment verification, the operator may temporarily set `VERIFY_UNTIL`
to an ISO timestamp a few minutes ahead. Until it expires, scheduled invocations
exercise the real GitHub credential even when data is fresh. The collector still
rechecks source versions and skips unchanged feeds. Redeploy the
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
