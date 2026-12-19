# Personal site and WoW Forever arbitrage

Plain HTML/CSS/JavaScript, with Cem Manit, Ballin 3, and Arbitrage tabs. The scanner targets **EU Normal**, with Alliance → Blackwater as its default route.

## Run locally

Python 3.11+ and Node 24 are sufficient. The collector has no third-party Python dependencies or API key requirement.

```powershell
python collector/collect.py --previous .local/output/state.json.gz --history .local/output/history-state.json.gz
python collector/build_site.py
python collector/serve.py
```

Open `http://localhost:8000/#arbitrage`. `_site/` and `.local/` are ignored by Git. The preview server sets JavaScript module MIME types explicitly, avoiding Windows registry MIME overrides. Use it rather than opening the HTML directly.

## Activate GitHub Actions

1. The implementation is on `forever`; merge it into the repository's **default branch** to activate the hourly schedule. At inspection the default branch was `main`. An hourly scheduled workflow only runs from the default branch; pushing only to `forever` is insufficient for the schedule.
2. In **Settings → Pages → Build and deployment → Source**, select **GitHub Actions**. The workflow deploys a staged site containing the two original timers and the new tab.
3. If the `github-pages` environment restricts deployment branches, allow the default branch.
4. Open **Actions → Refresh auction markets → Run workflow** on the default branch. No extra secrets are required: the built-in `GITHUB_TOKEN` reads previous artifacts and deploys Pages.

Collection runs on relevant code pushes to `main` and manual dispatch. The independent Cloudflare clock checks our small `data/status.json` and the provider's cached `/api/markets` index **every minute**. A newer EU Normal snapshot starts collection directly, after checking for an active collection/deployment. This follows actual publication rather than waiting an hour after our previous fetch. The collector independently rechecks the index and fetches only houses with newer versions, using versioned overview URLs; equal versions reuse retained state even after an hour. New versions may be collected less than 60 minutes after our previous download. Full market feeds are not polled every minute. If the index is unavailable, the previous 60-minute recovery guard applies.

A separate **Auction collection timer** workflow remains as a GitHub fallback at minutes **7, 17, 27, 37, 47 and 57** of every UTC hour. It uses the same version comparison, active-run guard, and hourly recovery behavior. Its dispatches use the built-in `GITHUB_TOKEN`; Cloudflare uses the existing repository-scoped secret.

GitHub schedules remain best-effort. A successful push/manual run does not verify scheduling: check that **Auction collection timer** actually has an Actions run with event `schedule`. Its manual **force** input tests the timer-to-collector dispatch chain, while the collector still deduplicates source versions. Develop on `forever` and merge into `main` to publish; Pages permits deployment only from `main`. Manual collector runs on other branches can collect/build but skip deployment. Hourly data updates deploy through Pages without committing data to Git.

The [independent Cloudflare clock](ops/cloudflare-auction-timer/README.md) is deployed and enabled as the primary clock because GitHub was not creating scheduled events. It starts the GitHub collector directly; Cloudflare authorization and its repository-scoped Actions token are configured outside Git. Real minute events at 21:17 and 21:18 UTC on December 15, 2026 verified direct collection/deployment and subsequent equal-version suppression. The temporary verification flag has been removed. Committing Worker changes does not deploy them; use the documented Wrangler deployment command.

Each run validates the collector and ranking calculations, restores recent state, fetches changed market overviews, saves compressed data, stages the site, and deploys it. Overlapping runs are serialized. If a house fails, retained data is used with a warning; a first run with no usable fallback fails visibly.

## Refreshing the dashboard

Hourly data does **not** produce commits. GitHub Pages deployments update `data/latest.json` independently of source history. Opening the Arbitrage tab loads it; an active tab checks the small publication status every minute, when reopened, and when the window regains focus. A newer collection immediately triggers a fresh payload request, bypassing the five-minute fallback interval used when status is unavailable. Unchanged publication status does not download the full payload. The freshness badge measures source age; the footer separately shows collector and page-check times. The old fixed collection phase added about 23 minutes in the observed case (provider processed at 20:04:43 UTC, collected at 20:27:45); version detection removes that deliberate wait. Remaining delay includes the provider's 60-second index cache, the next Cloudflare minute, GitHub startup/build/deployment, and the browser's next check. These services provide no hard latency guarantee.

The third tab is a compact auction workspace: Opportunities, All markets, Vendor, Profession, Simulation, and persistent item tabs. Prices use gold/silver/copper; CSV exports retain numeric gold. Alliance/Horde/Blackwater use blue/red/gold accents. Search is always accessible, and item links such as #arbitrage/item/3427 work directly. Independent buy/sell order filters count auctions rather than units. Each market can be sorted by price, orders, stock, and estimated daily sales. Balanced/liquid/wide presets, risk scoring, historical price caps, and explainable spike filtering help prune misleading spreads. Minimum net profit defaults to zero in every preset so small per-unit margins remain eligible; the input supports one-copper increments. ROI, order, demand, and price-evidence filters still apply.

**Joker**, beside those presets, exposes positive spreads using the destination's current cheapest ask without the historical price cap or default spike/demand exclusions. Each target shows the conservative reference and flags large ask/reference gaps. Adjust **Resale target (% of ask)** to evaluate undercutting a temporarily inflated market: 33.3% of a 60-silver ask is about 20 silver. Target net includes the selected AH cut and cost allowance, before forfeited deposits; it is an asking-price scenario, not a verified sale. Joker ranks spread and estimated demand without the conservative confidence penalty. CSV exports identify the pricing mode, current ask, target, and conservative comparison. Balanced/liquid/wide pricing and simulation assumptions remain conservative.

Item tabs show local icons, recorded vendor sell/buy prices, current three-market prices, collected history, optional provider history, and depth-aware purchase costs. Unknown values stay unknown. The large rotating/blurred background effects have been removed, dashboard code is loaded only on demand, decoded markets and formatters are cached, search is debounced, and unchanged snapshots preserve table rows.

Each item in Opportunities and All markets also has a disclosure arrow beside its name. It expands a three-market price chart in the list without opening an item tab. Defaults are **24 hours / Hourly**; ranges include 3, 7, and 30 days, with hourly, 6-hour close, and daily close intervals. Larger intervals use the last observed price in each UTC bucket. Missing hours are not filled, older daily summaries are labeled, and hover shows recorded prices and timestamps. History requests occur only for expanded items, are cached by source version/range, and reuse larger cached ranges. Collected history remains visible if a provider request fails, with a retry control. Open charts refresh with newly published snapshots and fit the visible table viewport on mobile. A visible **7 days** shortcut sits beside the range selector. Hover maps screen coordinates through the SVG transform, including letterboxing and browser zoom; its tooltip follows the pointer within the chart. A separate **Estimated sales · units / day** chart appears below the prices in both inline and item views, using the same range and Alliance/Horde/Blackwater colors. Recorded rolling estimates are not added together. Older daily summaries need at least 18 distinct observed hours; missing hours stay unknown.

All markets adds **A/H percentage badges** under Blackwater's ask: green/down means cheaper than that faction, pink/up means more expensive. Comparisons use cheapest asks before fees, not an executed trade. Choose cheaper/higher, either faction or both, a minimum difference, and discount/premium ranking; unknown comparisons stay unknown.

Order cells separate **total listed** from **units within +N% of the minimum ask**. The default 5% count comes from the collected `depth5` field; other bands show a confirmed minimum (`≥`) until an item is expanded/checked. Checking uses that item's existing on-demand book request and exposes its price levels beside the chart. Only a book matching the displayed market's source timestamp/minimum can verify a custom band; truncated books remain lower bounds unless their returned levels cover the selected cap. The optional minimum-volume filter can target Blackwater, either faction, or route markets. **Keep unchecked** retains uncertain cases, while confirmed insufficient quantities are always removed; disable it to require a proven minimum. A thin marker identifies exact bands containing under 10% of the listed stock. Prices/available quantities are snapshot observations, and total stock is not sales volume. All-markets CSV includes the selected band, lower-bound/exact flags, price caps, and faction gaps. Collapsed rows do not trigger order-book requests.

**Lusus** is the hosted auction assistant, identified by an original lotus–fox icon. Click **Activate AI** once to enable chat; activation is remembered across browser tabs and reloads. Each item's button opens its own research conversation; the toolbar button opens **Market advice** for snapshot/route questions. Replies stay in the sidebar/mobile dialog, with source links and browser-local history. ZeroGPU runs the fine-tuned Qwen model through a Cloudflare bridge, retrieves item knowledge and recorded charts, and computes fee-adjusted candidates. Provider credentials stay on the servers. Your computer can be off. [Hosting operations](ops/lusus-zerogpu/README.md) and [optional local mode/training](lusus/README.md) document the setup.

Item knowledge covers the available metadata and profession/ingredient relationships, with public item references checked on demand. This is not a verified encyclopedia of every quest/drop/effect; missing facts remain unverified. Stable knowledge lives in a searchable local index. Changing auction prices are retrieved at inference, not memorized in model weights. The local model is QLoRA fine-tuned on source-grounded examples and auction reasoning cases with separate validation items. Pilot training/evaluation reports stay in ignored `.local/lusus/adapter/`.

**Min. sell value (gold / unit)** filters the item's gross destination resale value separately from net margin. Opportunities compare their displayed resale target (including Joker's chosen fraction); All markets compare the selected route's destination ask. Zero disables this floor, unknown prices do not pass an enabled floor, and changing presets preserves it.

The page scrollbar uses a dark canvas and matching thin scrollbar/gutter so native Windows scrollbars do not expose a bright strip at the right edge. Browser checks cover in-site multi-turn chats with a controlled local backend, private-code authentication, busy/setup errors, local persistence, item switching, mobile dismissal and independent price filters. Real generation requires the locally trained model/service.

Simulation runs in a Web Worker. It reserves deposits before listing, applies AH cuts, loses deposits on expiries, and locks proceeds plus refundable deposits for at least one hour after modeled sales. It separates cash, unsold inventory, deposits, receivables, and profit. Recorded replay uses only observations available at each decision time, with an explicit 200-item liquidity-selected universe; limited coverage shortens replay. A snapshot scenario holds current prices/demand constant without replenishing frozen stock. Expected mode may use fractional expected sales; seeded mode samples reproducible hypothetical demand. Runs and operation ledgers are saved in this browser with IndexedDB (up to ten runs), with export/delete controls. These are planning estimates, not executed transactions or guaranteed returns.

Planning defaults to the current snapshot; historical replay remains selectable. Replay uses the longest consecutive hourly segment for the selected route, choosing the most recent on a tie. A timestamp span containing missing hours is not usable coverage: explicit replay fails when no consecutive observations exist, and automatic mode falls back to a labeled snapshot scenario. Requested and actual run hours appear in results. A new run clears the previous totals/ledger, including on failure. Purchases are bounded by expected demand before expiry/end of the run, and expected sale margin must cover expected forfeited deposits. The per-item limit caps total unsold inventory, including expired stock. Results report purchase limits, actual sizes, and the settings used; changed inputs require a new run. Recorded hourly history now includes near-ask depth. Older checkpoints migrate without inventing historical depth, so those older observations retain a one-unit purchase fallback with a visible explanation.

The auction card shares the timer tabs' plum/gold styling, rounded border and short opacity fade while remaining wider. Backgrounds and shadows are static; reduced-motion preferences disable the fades.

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

Lusus's hosted migration and deployment instructions are in
[ZeroGPU operations](ops/lusus-zerogpu/README.md). Hosted inference was activated
after account connection and explicit approval on 2026-12-16.
Local GPU start/restart, inference tests and training require fresh confirmation
per [AGENTS.md](AGENTS.md). CPU-only tests use fake model replies.

```powershell
python -m unittest discover -s tests -p 'test_*.py' -v
node --test tests/*.test.mjs
python collector/build_site.py
npm install --prefix .local/browser-tools --no-save playwright-core
node tests/browser-check.mjs
```

The optional browser check uses an installed Chrome/Edge (override with `BROWSER`) and an isolated Playwright driver, serves the staged site locally, exercises the real collected dashboard, and intercepts item-detail requests with fixtures to avoid repeated provider calls. It saves desktop/mobile screenshots under `.local/`. The collector and workflow unit tests need no npm dependencies.

Sources: [AuctionHouse API and inference method](https://auctionhouse.tk.gg/data/), [GitHub scheduled workflows](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule), [GitHub artifact downloads/retention](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts), [GitHub Actions usage/storage](https://docs.github.com/en/billing/concepts/product-billing/github-actions). See also the dated [research notes](docs/WoW_Forever_Research_2026-12-15.md).

## Collected history and icon cache

The expanded pipeline supersedes the earlier two-day state-copy layout:

- Two alternating `ah-state-slot-0/1` artifacts hold the latest complete snapshot and compiled-history checkpoint. A slot is replaced each run; the other remains a recovery copy. Restore validates gzip, JSON, market identity and the paired history before accepting a checkpoint, and falls back to the older slot if needed.
- `ah-assets-current` holds the item catalog and cached icons. Icons are downloaded once per unique approved Blizzard image URL, with a configurable per-run limit; subsequent collections reuse the local files. The artifact changes only when metadata/icons change or its retention needs renewal. Missing images keep their remote URL fallback.
- Daily and hourly summaries come only from distinct market timestamps we actually collected. The checkpoint keeps up to two UTC days of hourly records plus daily summaries for older retained days. The public per-item file exposes the latest 24 hours at hourly resolution and older daily candles. Daily timestamps identify the actual last observed close, avoiding future information at midnight.
- The public data files are `data/latest.json.gz` (explicit gzip, with raw JSON fallback), `data/catalog.json`, `data/history/<item-id>.json`, `data/simulation-history.json`, and local `data/icons/` assets. The simulation index selects up to 200 currently liquid items and identifies that selection limitation; it does not invent missing historical prices.
- After a successful deployment, cleanup retains only the latest two Pages build artifacts and two state checkpoints. Hourly `ah-snapshot-*` increments keep their configured 7–30-day retention. This avoids retaining a full icon/history website build 24 times per day.

`vendorCopper` is the recorded vendor sell value; `vendorBuyCopper` is a separate catalog vendor purchase value, which is not proof that an accessible NPC currently has stock. `salesPerDay` is estimated from recorded inferred hourly units and their actual coverage. Unknown hours remain unknown, and rolling 24-hour totals are never added across snapshots.

For an initial icon bootstrap, run `python collector/collect.py --previous .local/output/state.json.gz --history .local/output/history-state.json.gz --max-icons 10000`. The CLI default is 500 new unique icons; the workflow permits up to 10,000 for its initial bootstrap, then reuses cached URL files on subsequent runs. The first live bootstrap cached about 4.72 MB of icon images. The latest expanded JSON was about 6.99 MB raw and 1.12 MB gzip, with a 505 KB compiled checkpoint after two real source observations. Metrics grow with coverage and are measured each run; they are not a promise that 30-day retention fits every free account.

When the provider index is unavailable, an Actions run arriving up to 90 seconds before its recovery polling window waits briefly rather than skipping the entire hour. A valid newer version bypasses this elapsed-time guard; equal versions always reuse retained state.

## Vendor and Profession desks

The **Vendor** and **Profession** subtabs share the sticky item search and inline price/sales charts. Their reference data loads only when either tab opens; results are paginated to 50 rows. Vendor prices distinguish what the NPC charges from what the NPC pays you. A green border compares a whole vendor purchase with that market's minimum AH ask; net estimates also deduct the market's AH cut. An **!** opens reported reputation, faction access, limited stock, currency and other purchase conditions. **?** marks missing or unverified source details. Use/learning requirements appear separately. The all-vendor catalog includes unlisted items, with uncollected details explicitly unknown.

Profession rows compare the recipe's material costs with its output in **each market separately**, after that AH's cut. Adjust profession, craft count, resale reference, vendor access, and AH-only versus AH-plus-vendor materials. Minimum output is used for variable yields. Whole vendor packs are charged in full and leftovers have no estimated value. Restricted, limited, disputed or unverified vendors are excluded from automatic material sourcing. Missing prices, insufficient total reagent stock, unconfirmed yields, services and known bound outputs do not acquire fictitious profit. AH materials use minimum-ask estimates with thin/unverified depth flags; deposits, expiry, travel, learning, tool and cooldown costs are not included in the displayed net. Positive estimates are not guaranteed fills or sales.

Reference sources are [Azebott's documented Forever API](https://www.azebott.com/api/v1/openapi.json) and [AuctionHouse's recipe catalog and attribution](https://auctionhouse.tk.gg/data/). We keep each vendor's confidence and upstream source names, along with currencies, restrictions, merchant/zone and a checked timestamp. Generic item buy values are never taken as proof of vendor availability. AuctionHouse recipe IDs are a separate namespace from spell IDs: content matches are deduplicated, differing formulas are flagged as alternate source formulas. A sourced correction in `collector/reference/commerce-rules.json` excludes Madam Swyndle's [Black Market auctions](https://www.wowhead.com/forever/news/buy-gear-pets-mounts-and-more-on-the-wow-forever-black-market-auction-house-383078) from fixed-price vendor buying.

`collector/reference/commerce-seed.json.gz` contains normalized static game reference facts, not market snapshots. The hourly pipeline merges it with `.local/assets/commerce-cache.json.gz`; list checks are daily, individual detail checks weekly, at two requests/second with a 45-second/40-detail update budget. A failed reference refresh retains the last good data and exposes a coverage warning. The cache travels in the existing asset artifact. `data/commerce.json.gz` (plain JSON fallback) is published independently of the current market payload, with collection coverage and source credits. New market/vendor candidates are filled incrementally. Reference confidence is not proof of current NPC stock, access, or complete discovery of every vendor in the game.

For an explicit initial reference rebuild: `python -m collector.commerce --bootstrap --seed` (CPU/network only). Raw source responses stay ignored under `.local/commerce/raw/`; `--rebuild-raw --seed` re-normalizes them offline. To verify the desks, stage the site and run `npm run test:commerce` in addition to the standard browser/performance checks. Tests use fake references and never call Lusus.

## Upgrade validation

Run `npm test`, the Python unittest suite above, `npm run test:browser`, and `npm run test:performance` after staging. The acceptance suite covers keyboard/deep-link item navigation, price coins, per-market numeric sorting, orders-versus-units filtering, spike rejection without rejecting legitimate expensive goods, mobile layouts, history charts, first-run failures, worker simulations, one-hour settlements, and saved-run persistence. Performance checks use the full real dataset; the detailed report and screenshots are written under ignored `.local/`.

`npm run diagnose:simulation -- --snapshot .local/output/latest.json --history .local/output/simulation-history.json` runs the exported `runSimulationDiagnostic` function against collected data. It compares 17 input variations in both replay and snapshot modes, hashes actual operations, identifies identical trade sequences, and writes `.local/simulation-diagnostic.json`. Identical results can be valid when a changed cap is not binding or stock/trade limits are exhausted. Unit tests separately verify each control using fixtures where it must affect trades, and retain a small real-data fixture for the seven-hour collection gap that previously produced 48 unsold purchases and zero sales.
