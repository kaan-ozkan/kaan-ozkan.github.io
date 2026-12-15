# Personal site and WoW Forever arbitrage

Plain HTML/CSS/JavaScript, with Cem Manit, Ballin 3, and Arbitrage tabs. The scanner targets **EU Normal**, with Alliance → Blackwater as its default route.

## Run locally

Python 3.11+ and Node 24 are sufficient. The collector has no third-party Python dependencies or API key requirement.

```powershell
python collector/collect.py
python collector/build_site.py
python collector/serve.py
```

Open `http://localhost:8000/#arbitrage`. `_site/` and `.local/` are ignored by Git. The preview server sets JavaScript module MIME types explicitly, avoiding Windows registry MIME overrides. Use it rather than opening the HTML directly.

## Activate GitHub Actions

1. The implementation is on `forever`; merge it into the repository's **default branch** to activate the hourly schedule. At inspection the default branch was `main`. An hourly scheduled workflow only runs from the default branch; pushing only to `forever` is insufficient for the schedule.
2. In **Settings → Pages → Build and deployment → Source**, select **GitHub Actions**. The workflow deploys a staged site containing the two original timers and the new tab.
3. If the `github-pages` environment restricts deployment branches, allow the default branch.
4. Open **Actions → Refresh auction markets → Run workflow** on the default branch. No extra secrets are required: the built-in `GITHUB_TOKEN` reads previous artifacts and deploys Pages.

No remote settings, pushes, or deployments were performed during local implementation. The workflow also runs on relevant code pushes to `main` or `forever`. Its schedule is **27 minutes past every UTC hour**. Runs are best-effort, so timestamps remain visible.

Each run validates the collector and ranking calculations, restores recent state, fetches the three market overviews, saves compressed data, stages the site, and deploys it. Overlapping runs are serialized. A run within an hour of the retained last fetch reuses state rather than re-polling the provider. If a house fails, retained data is used with a warning; a first run with no usable fallback fails visibly.

## Refreshing the dashboard

Hourly data does **not** produce commits. GitHub Pages deployments update `data/latest.json` independently of source history. Opening the Arbitrage tab loads it; an open tab checks again every five minutes and updates the table in place. The browser rechecks freshness every minute. A normal reload also checks the latest data. Timestamps refer to source snapshots, not deployment times.

The third tab supports routes, item search, profit/ROI/volume filters, fee and cost allowance, sorting, pagination, and numeric-gold CSV export. Clicking an item fetches seven days of provider history and current price-level depth on demand. The purchase calculator walks the returned depth and reports shortfalls. It does not assume every unit is available at the cheapest ask.

## Storage and retention

Configure `collector/config.json`:

- `retention_days`: **7** by default; accepts integers from 7 to 30. Applies to new history artifacts; changing it does not retroactively shorten older artifacts.
- `stale_after_hours`: **3**. Both the collector and UI flag older snapshots.
- `coverage_check_items`: known items to check through detail data if absent from an overview. Initially Stylish Black Shirt (`3427`). The inconsistent `/api/x` endpoint is not used.

Artifacts are the durable store between ephemeral runners:

- `ah-snapshot-*`: one `history.json.gz` per changed set of source timestamps, retained for the configured window. Includes item IDs, market timestamps, and normalized per-item hourly/24h summary fields, without repeated item-name metadata. Raw auction records are not included. De-duplicate by **market key + source timestamp** when processing history, because a house can remain unchanged while another advances.
- `ah-state-*`: latest complete snapshot plus item metadata, retained for two days for retries and previous/current inventory comparisons. If state expires, a history artifact can provide comparison data and a fresh collection repopulates names.
- `github-pages`: deployable site with latest data only, retained for one day. Private handoff/research documents, collector code, and retained history are excluded from the staged site.

Measured from the first live collection: **19,820 item/market rows**, **7,742 distinct items**, and **653,307 auctions** across three houses. Original overview responses totaled about 9.5 MB. Normalized latest JSON was **2.94 MB**; each compressed history snapshot was **611,092 bytes**, plus **715,220 bytes** for short-lived state. At 24 changed snapshots/day, history alone is about **103 MB for 7 days** or **440 MB for 30 days**. These are estimates at observed sizes; state, Pages artifacts, ZIP overhead, growth and other account usage add storage. Seven days provides more free-tier headroom.

`metrics.json` and the Actions run summary report measured sizes each run. Retention belongs to GitHub artifacts, not Git commits. API responses and names are untrusted input; the UI inserts them as text, and CSV exports neutralize spreadsheet formulas in text fields.

## What sales can we estimate?

The current feed provides per-item prices, stock, auction counts, depth near the ask, hourly inferred sold units, rolling 24-hour estimates of sold/added/cancelled/expired units, and coverage. It does **not** expose individual auction IDs or time-left buckets. Therefore our saved summaries cannot independently reconstruct individual auction lifetimes.

A stock change is not a sale count. We store signed inventory/listing deltas only when source snapshots are distinct and no more than 2.5 hours apart. Missing rows remain unknown. The provider's `soldHour` is saved separately from `vol24`; **never add overlapping rolling 24-hour totals together**. Even higher-confidence `sure24` is provider inference, not a transaction ledger. Counts describe units rather than the number of buyers or purchases.

To estimate independently, a future collector would need raw Blizzard auctions with stable auction IDs, quantity, unit/stack buyout, time-left bucket, and source timestamp. For each auction, intersect expiry intervals across consecutive observations. A disappearance compatible with expiry remains ambiguous; cancellations also remain possible. Partial quantity reductions on the same stable commodity listing are stronger evidence. Missing hours widen uncertainty. Raw feed access needs a registered Battle.net application and credentials; it is a separate data adapter, not information recoverable from these aggregates.

## Validation

```powershell
python -m unittest discover -s tests -p 'test_*.py' -v
node --test tests/arbitrage.test.mjs
python collector/build_site.py
npm install --prefix .local/browser-tools --no-save playwright-core
node tests/browser-check.mjs
```

The optional browser check uses an installed Chrome/Edge (override with `BROWSER`) and an isolated Playwright driver, serves the staged site locally, exercises the real collected dashboard, and intercepts item-detail requests with fixtures to avoid repeated provider calls. It saves desktop/mobile screenshots under `.local/`. The collector and workflow unit tests need no npm dependencies.

Sources: [AuctionHouse API and inference method](https://auctionhouse.tk.gg/data/), [GitHub scheduled workflows](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule), [GitHub artifact downloads/retention](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts), [GitHub Actions usage/storage](https://docs.github.com/en/billing/concepts/product-billing/github-actions). See also the dated [research notes](docs/WoW_Forever_Research_2026-12-15.md).
