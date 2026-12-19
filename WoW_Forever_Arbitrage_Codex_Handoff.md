# WoW Forever Arbitrage Scanner — Codex Handoff

**Prepared:** 15 December 2026
**Purpose:** Transfer the relevant history, user requirements, candidate data sources, implementation architecture, and outstanding verification tasks from a lengthy ChatGPT conversation into a Codex coding-agent project.

## Current update — 20 December: Vendor and Profession desks

Vendor and Profession are new lazy-loaded subviews of Arbitrage, implemented by `assets/commerce.js` and the pure `commerce-model.js`. They share the sticky search, item tabs, and inline charts; recipe chart IDs use recipe identity because several recipes can produce the same item. Both use 50-row pagination, sortable three-market columns, and explicit unknown prices. Vendor rows distinguish NPC purchase bundle prices from per-item vendor sell values, use green borders for vendor-cheaper AH comparisons, and disclose access/currency/reputation/limited-stock requirements through an ! button. Profession estimates are per selected batch, after each AH's cut; full vendor packs are charged, variable yields use their minimum, and missing/insufficient material data stays unknown. Minimum-ask AH material costs are estimates, with depth warnings, and do not include deposit/expiry/travel/learning costs.

`collector/commerce.py` gathers the complete vendor and recipe indices from Azebott's documented Forever API and merges AuctionHouse's crafting feed. IDs from the two recipe catalogs are not interchangeable: spell IDs and AH catalog IDs use separate namespaces and content matching. Alternate formulas are flagged. Generic item buy values do not establish vendor availability. Madam Swyndle is explicitly a Black Market auction source, not a fixed-price vendor; see the sourced correction in `collector/reference/commerce-rules.json`. Source confidence, attribution, requirements, bundles and check timestamps are retained. The committed normalized seed is static game reference data; ignored raw responses and the restored asset cache permit offline rebuilding and bounded incremental refreshes. Daily list refreshes and weekly detail refreshes are capped at 45 seconds / 40 details per hourly run. The public `data/commerce.json.gz` has a plain JSON fallback and coverage counters.

Validation adds Python normalization/cache/restore/publishing tests, Node calculation tests, `npm run test:commerce` fixture browser checks, and real-dataset performance checks. No Lusus inference or training is needed. The current Lusus consent rules are in `AGENTS.md`; earlier statements below about provider activation or local GPU use are historical, not permission for a new run. See [the current README](README.md) for source links, calculations and operational commands.

## Earlier update — 16 December: Lusus

The user replaced Gemini with **Lusus**, a local assistant using a QLoRA adapter on Qwen3-4B-Instruct-2507. The actual GPU is RTX 4090 **Laptop**, 16 GB VRAM, not the 24 GB desktop card. See [Lusus operations](lusus/README.md). Source, tests, training and inference tools live under `lusus/`; all weights, item data, adapters, access codes and reports stay in ignored `.local/lusus/`. The header icon opens global market advice; adjacent item icons open scoped chats. The service binds only `127.0.0.1:8766`, requires an origin check and private access code, and uses no hosted inference. The old Gemini Worker is unused, with no fallback from Lusus. Inline/full charts now include an estimated-sales panel and a visible 7-day shortcut. Pointer alignment uses SVG screen transforms rather than an assumed CSS aspect ratio. The sections below retain earlier project history.

## Research update — 15 December 2026

**Current implementation update — 16 December:** The scanner is live on GitHub Pages; `main` and `forever` track the deployed source. The separate Cloudflare auction clock detects provider versions every minute. The latest research panel uses in-site Gemini conversations through `forever-item-research.kozkan5624.workers.dev`, replacing the external ChatGPT handoff. Setup, private access codes, reference sources, free-project requirements and deployment are in [the Gemini operations guide](ops/gemini-research/README.md). Activation requires the owner's key from an unbilled Google project; no paid model/search fallback is enabled. The independent **Min. sell value** floor filters destination value before fees and defaults to zero. [README](README.md) describes the current UI, depth filters, history and simulation. The older initial implementation status below is historical.

- **Implementation now prepared locally:** hourly Actions collector/deployer, compressed artifact history (7-day default, configurable to 30), and the third Arbitrage tab. User confirmed the sampled prices against EU Normal in game. See [README setup and operation](README.md). Workflow activation still requires the code on the default branch and Pages configured for Actions; no remote changes were made.
- User confirmed **World of Warcraft: Forever, EU, Normal**. Blizzard's [ruleset announcement](https://news.blizzard.com/en-us/article/24302070/choose-your-ruleset-in-world-of-warcraft-forever) establishes that this is an official Blizzard game with rulesets instead of conventional realms. The original custom-server description below was incorrect.
- The existing repository is now inspected: branch `baldurs`, plain HTML/CSS/JavaScript, two countdown tabs in `index.html`, no existing Actions workflow. Local `main` remains the old Jekyll site; actual remote Pages settings still need checking before deployment work.
- User accepts **potential rolling retention of 7–30 days**. Do not commit raw snapshots into Git. Provider-hosted history may remove the initial need for persistent storage.
- **Auctionhouse.tk.gg is the leading prototype source.** Read-only live requests succeeded for the market index, all three EU Normal overviews, and one 30-day item-history/order-book response. Provider mappings are `eu-2-111` Alliance, `eu-2-114` Horde, `eu-2-117` Blackwater. These are provider-observed mappings, not a Blizzard mapping guarantee.
- **Spot-check correction:** `/api/x/3427` returned a null Alliance summary for Stylish Black Shirt, while the detailed Alliance item endpoint showed 38 listed at a cheapest 66s 58c in the same snapshot, consistent with the user's observation. Do not interpret a null cross-market summary as verified absence. See the research notes for the required coverage/regression check.
- WFA's public schema is operational, and data access requires a free key. Its 50-CSV/day limit cannot cover all three markets hourly (72 exports/day).
- User clarified that this is a **personal dashboard for hourly use, without publishing a bulk archive**. Proceed within that scope using supported API access/display. Password protection is optional if needed, not a prerequisite requested by the user. Do not introduce a bulk-publication approval gate for this scope.
- See [the dated research findings](docs/WoW_Forever_Research_2026-12-15.md) for live evidence, sources, limitations, and the recommended next step. This update supersedes conflicting assumptions in the original handoff.

> **CRITICAL — Research status:** Except for the dated research update and its linked evidence, this document records prior conversation claims rather than independently verified technical specifications. Several third-party API links, providers, rates, endpoints, and WoW Forever mechanics were stated confidently by an earlier assistant without current verification. **Do not assume these claims are true. Inspect actual documentation, API responses, provider terms, and the user's repository before writing production integration.** In particular, verify the Forever namespace and house mappings rather than substituting the standard retail auction API.

## 1. User's intent and context

The user plays **WoW Forever**, the official Blizzard title, on **EU / Normal**, and wants a sophisticated but affordable cross-faction auction-house arbitrage analyzer. The user has two main characters: **Mohammed Avdol** (Alliance Fire Mage, Tailoring and Enchanting, used for Alliance market access and sourcing goods) and **Xanfar** (Horde character, used for access to Horde listings). There is also a planned Horde Troll Hunter alt inspired by **Eridan Ampora**. The characters matter mainly because the user can check or source items from both factions.

The discovery that started the project was **Stylish Black Shirt**, which the user bought on Alliance and successfully sold across factions at a premium (they personally observed Horde prices around 4–5 gold). They do not want the project to revolve around manipulating or monopolizing one small cosmetic market. They want to discover *many* legitimate buying/selling opportunities with real demand.

The user already operates a **GitHub Pages website** and wishes to **add an Arbitrage tab to that existing site**, preserving its UI/navigation/framework. The repository is now available in the workspace and has been inspected; see the research update above.

### Core desired results

- Compare Alliance, Horde, and Neutral/Blackwater auction-house markets, particularly **Alliance → Neutral**, also Alliance → Horde and other directions if supported.
- Scan **all or a large portion of market items**, not just the 15 opportunities on ForeverDB's arbitrage page.
- Rank opportunities by **net expected profit**, **ROI**, price stability, available inventory, and **liquidity / estimated sales velocity**.
- Filter by faction pair, minimum profit, ROI, buy price, available stock, days of supply, estimated sales per day, data age, etc.
- Display current market prices with timestamp and stale-data warnings; support history/trend charts and Excel/CSV exports.
- Keep everything free (or at least within a reliable free tier); run periodically without the user's PC online.
- Integrate cleanly into an existing GitHub Pages website, preferably with GitHub Actions and little external infrastructure initially.
- Build for real decision support, not automated in-game purchases or market manipulation.

## 2. Research leads / websites discussed

These were mentioned during the conversation; verify their current existence, authenticity, access model, and relevance to **WoW Forever** before relying on them:

1. **ForeverDB arbitrage:** https://foreverdb.net/auction-house/arbitrage — user liked this site. Earlier assistant claimed its Alliance → Neutral view only displays **15 candidates** with no expansion/pagination exposed. User wants a more comprehensive scanner.
2. **QuestCore faction comparisons:** https://questcorehq.com/wowdb/forever/auctions/find/factions — earlier assistant described it as comparing Alliance/Horde/Neutral price gaps, but best pairing may not be the chosen Alliance → Neutral route.
3. **ClassicWoWForever AH tools:** https://classicwowforever.com/auction-house/?tab=arbitrage — claimed interactive screener/arbitrage views.
4. **AuctionHouse Open Data:** https://auctionhouse.tk.gg/data/ — claimed downloadable CSV/JSON historical and market data.
5. **WoW Forever Auction (WFA):** https://wowforeverauction.com/developers — earlier assistant identified this as a promising API provider.
6. **WFA purported API schema:** https://wowforeverauction.com/api/v1/openapi.json
7. **WFA purported access keys:** https://wowforeverauction.com/account/access-keys
8. **ForeverGoblin:** https://forevergoblin.trade — claimed price history.
9. **AHledger:** https://ahledger.com/deals — claimed AH deal scanner.
10. **Official GitHub Actions documentation:** https://docs.github.com/en/actions
11. **Official GitHub Pages documentation:** https://docs.github.com/en/pages

### Unverified API claims from previous assistant (verify before implementation)

The assistant previously asserted WFA:
- Uses an official Blizzard Game Data API, with Blizzard publishing AH data roughly hourly and WFA polling every 30 minutes.
- Offers a bulk route resembling `GET /api/v1/houses/{house_id}/prices.csv`, supposedly up to 10,000 rows per export.
- Supplies lowest buyout, listing count, **total item quantity**, market value, last-updated time, estimated sales/day, days of supply, and some price history.
- Requires a free API key, has claimed limits of 120 requests/minute, 10,000/day, 5 CSV/minute, 50 CSV/day, and 90 days history/request.
- Claims a policy restricting bulk mirroring/redistribution and certain automated trading actions.

**Treat every line above as a question to test, not a fact.** Most notably, Blizzard's official retail APIs do not imply official API coverage of an independent custom server. Determine WFA's actual upstream source; it may rely on community scans, private integrations, other providers, or a wholly different method. Check its provider permissions, retention, republication and attribution terms and whether its endpoints are operational. If the WFA API is nonexistent, inaccessible, or unsuitable, evaluate alternative data acquisition paths and report them clearly rather than fabricating a schema.

### Sales vs listings caveat

Even with individual auction snapshots, **completed trades are generally not directly observable**. We may see **current total quantity** and **number of auctions** if supplied, but disappearance of a listing can reflect a sale, seller cancellation, expiry, or other changes. Sales/day is an *estimate*, not a verified transaction ledger. UI should label it accordingly. Current listings may change between snapshots, especially if feed refresh is hourly.

## 3. Dataset / example market opportunities already discussed

The user compiled an Excel sheet with columns:

`Item | Alliance | Horde | Neutral`

Prices represented as **numeric gold amounts without the `g` suffix**, ready for spreadsheet use. Earlier assistants supplied various price-spread examples, including:

| Item | Alliance buy (g) | Neutral sell (g) | Notes |
|---|---:|---:|---|
| Recipe: Flask of the Titans | 86.00 | 450.51 | Previous claimed EU Normal snapshot; highly speculative spread |
| Recipe: Flask of Distilled Wisdom | 99.00 | 390.91 | Previous claimed EU Normal snapshot |
| Dawn Armor | 212.95 | 350.98 | Previous claimed EU Normal snapshot |
| Harnessing Shadows | 49.51 | 149.99 | Previous claimed EU Normal snapshot |
| Pattern: Dawn Armor | 34.34 | 95.22 | Previous claimed EU Normal snapshot |
| Pristine Scorpid Leggings | 90.00 | 150.00 | Previous claimed EU Normal snapshot |
| Nexus Crystal | 41.00 | 69.91 | Previous claimed EU Normal snapshot |
| Mooncloth | 40.00 | 51.01 | Previous claimed EU Normal snapshot |

Earlier assistant also posted a **45-item Alliance→Horde price list** (e.g. Truefaith Vestments, First Mate Hat, Greater Shadow Protection Potion, Flame Deflector, Blue Suede Belt etc.), and generated an XLSX named `wow_forever_arbitrage_candidates.xlsx` in the previous session. If the spreadsheet is needed, request it from the user or search currently attached/library files; **do not presume past sandbox links are available**.

**Warning:** Historical figures in the chat were from **different regions/rulesets**, notably US Normal and EU Normal. Do not mix them into one live scanner. Those prices were quoted by the prior assistant and were not independently validated for this handoff. A listed sale price is not proof of actual transaction at that price.

### Alliance-only versus ordinary arbitrage

The user also considered Alliance-exclusive cosmetic/vendor items and patterns. A prior 45-item price-gap list was checked and largely **not Alliance-exclusive**. Do not infer faction-exclusive acquisition from an AH price difference. The user's profitable Stylish Black Shirt flip is a firsthand observation. A separate speculative vendor-only candidate list included:

- Stylish Black Shirt (Stormwind vendor)
- Pattern: Herbalist's Gloves
- Pattern: Raptor Hide Belt
- Schematic: Blue Firework
- Pattern: Bright Yellow Shirt
- Pattern: Black Whelp Tunic
- Pattern: Black Whelp Cloak
- Pattern: Red Whelp Gloves
- Bold Yellow Shirt (faction exclusivity uncertain)

Some pets and recipes were previously suggested, but the user ruled many out: pets may be shared across characters or have alternate faction vendors, and low-level cooking patterns appear to have weak resale demand. These are **not priority items** for the scanner.

## 4. Arbitrage calculations and economic modeling

For Alliance buy → Neutral sell, earlier conversation assumed a **15% neutral AH cut**; ordinary faction houses were assumed **5%**. **Verify WoW Forever's actual rates.** Make rates configurable per destination AH. Basic model:

```text
net_sale_proceeds = expected_sell_price * (1 - destination_fee_rate)
net_profit_per_unit = net_sale_proceeds - buy_price - transfer_cost_per_unit - expected_deposit_loss_per_unit
roi = net_profit_per_unit / buy_price
```

If source and destination markets cannot transfer via conventional mechanisms, document how cross-faction possession and listing actually work for the player; avoid modeling impossible routes. Incorporate stack sizes, available quantities, minimum/market/median prices, sale volume and the impact of buying out the cheapest units. **The cheapest listed unit may not support purchasing 10+ units at the same price.**

Prefer conservative sale-price estimators (e.g. weighted historical median or attainable listing price adjusted for stock and competition) rather than assuming an inflated current lowest listing will sell. Ideally include:

- Buy-side actual depth/quantity and a **cost-of-acquiring-N-items** function.
- Sell-side number of auctions and total quantity.
- Estimated sales/day (explicitly uncertainty-labeled), days of supply, history, volatility, and outlier flags.
- Snapshot timestamps per market and a stale-source warning.
- Minimum acceptable margin after fees, inventory holding/risk, and deposit costs.
- Distinguish NPC vendor items, boE items, craftables, and recipes if metadata available.
- Good spreadsheet export and search/sort functionality.

Potential reference points come from periodic snapshots. However, **do not accumulate a full mirror of provider raw data if its license forbids that**. First evaluate whether retention of reduced derived metrics, aggregated analytics, or item-specific historic datapoints is permitted. Some providers may furnish historical stats directly, obviating long-term raw snapshot storage.

## 5. Preferred architecture (subject to repo inspection)

**Keep the existing GitHub Pages website.** Add a new Arbitrage tab/page in the site's own framework, design system, navigation, and build process. Do not create another hosted website if unnecessary.

Suggested pipeline:

```text
Scheduled GitHub Actions workflow (~hourly)
    ↓
Python / JS data collector with private API key (GitHub Actions secret)
    ↓
Normalize market data / identify market + item IDs
    ↓
Compute fee-adjusted arbitrage + liquidity/risk metrics
    ↓
Publish only provider-permitted, compact, non-secret JSON
    ↓
Deploy existing GitHub Pages site using its established deployment process
    ↓
New Arbitrage tab fetches latest JSON, filters/sorts locally,
shows timestamps and optional charts, permits CSV export
```

A small database (e.g. Neon Postgres free tier) is **optional**, not initially required. Github Actions temporary runners do not persist local files from one run to the next. If history is added, choose storage with terms and size constraints considered. Avoid committing large raw market snapshots to Git repeatedly, as this rapidly bloats repository history.

### GitHub Actions practical facts discussed

- GitHub Actions runs ephemeral virtual machines and supports cron-based scheduled triggers and manual `workflow_dispatch`.
- Example schedule: `17 * * * *` (eligible at minute 17 each hour, UTC unless configured otherwise). Prefer off-minute-0 to reduce top-of-hour load.
- GitHub Actions schedules are **best-effort**; can be delayed/skipped. Use timestamped source freshness and idempotent jobs.
- Scheduled workflows live on the **default branch**. Some public repositories' scheduled workflows are automatically disabled after **60 days of no repository activity**, so consider maintenance/monitoring.
- Public repo standard hosted Actions are generally free; private repos have plan-dependent monthly minutes.
- Store API key in GitHub **Settings → Secrets and variables → Actions**, not in client JavaScript or the public repository.
- Add `concurrency` to prevent overlapping updates. Robust retries, timeouts, caching, and clear logs are important.

Example **conceptual** workflow (must be adapted after inspecting existing repo):

```yaml
name: Refresh AH Arbitrage
on:
  schedule:
    - cron: '17 * * * *'
  workflow_dispatch:
permissions:
  contents: read
  pages: write
  id-token: write
concurrency:
  group: pages
  cancel-in-progress: false
jobs:
  update:
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: ${{ steps.deploy.outputs.page_url }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with:
          python-version: '3.12'
      - run: pip install -r collector/requirements.txt
      - run: python collector/fetch.py
        env:
          WFA_API_KEY: ${{ secrets.WFA_API_KEY }}
      # INSERT EXISTING SITE BUILD AND CORRECT OUTPUT PATH HERE
      - uses: actions/configure-pages@v5
      - uses: actions/upload-pages-artifact@v3
        with:
          path: './dist' # only if site's actual build output is dist
      - id: deploy
        uses: actions/deploy-pages@v4
```

**Important Pages gotcha:** A GitHub Actions job that commits generated JSON into a Pages source branch using its default `GITHUB_TOKEN` may not trigger a new Pages build. Depending on the repo's deployment method, integrate data generation and `deploy-pages` into the same workflow or use another architecture that provides publicly accessible updated data. **Do not replace an existing Pages workflow before inspecting how it works.**

## 6. Requirements for the website UI

- A visible **Arbitrage** tab in the current site's navigation, not a separate design.
- Market pair selector: Alliance → Neutral as default, optional other routes.
- Table: item, buy market, buy price, sell market, sell price, net profit, ROI, total stock on both sides, number of listings if available, estimated sales/day, days of supply, last-updated, confidence/risk.
- Sortable columns, search by item, adjustable filters, ability to hide suspicious zero-volume goods, export CSV.
- Large spreads should be clearly distinguished from **likely sellable** opportunities.
- Data source attribution and last-refresh timestamps.
- Optional item detail panel with historic prices/stock graphs and notes.
- Responsive/mobile-compatible view if existing site supports it.
- Never expose API key or a privileged database connection in browser-side code.
- Site can remain static; dashboard downloads a permitted summarized JSON feed.

## 7. Immediate tasks for Codex (in order)

1. **Inspect the user's GitHub repository** once provided: framework, file structure, Pages configuration, build script, current tabs, existing Actions workflows, permissions and styling. Do not assume HTML-only or Vite/React.
2. **Verify the market-data provider(s):** WFA website and developer docs; actual source of market data; real endpoint names and sample payloads; region/realm/market IDs; API key process, auth; request/export limits; refresh frequency; historical/sales/listings fields; terms governing storage and public redistribution. Cross-check claims with a live call if credentials are provided. Do not rely on earlier assistant claims about official Blizzard API without proof.
3. Confirm **WoW Forever market structure** (Alliance/Horde/Neutral houses), neutral fees, faction transfer mechanism, and whether item IDs/revisions differ from WoW Classic. Keep realm and region distinct.
4. Implement a small **proof-of-concept fetch and normalize** task; produce testable JSON for a handful of items/markets. Use sample fixture data until actual access is confirmed.
5. Implement a **conservative arbitrage ranking algorithm**, including correct fees, available stock, timestamps and liquidity caveats. Write unit tests for fees, market joins, stale snapshots, missing values, stack handling and no-profit cases.
6. Add the **Arbitrage tab** seamlessly to the existing GitHub Pages website and connect it to the generated JSON.
7. Add a secure **hourly GitHub Actions** collector/deployer, adapting to the *actual* Pages deployment workflow. Include a manual trigger, retries, secrets and deployment safety.
8. If allowed and useful, implement permitted historical summaries (not a forbidden raw-data mirror) with a suitable free-tier storage solution.
9. Document setup and operations: API key creation, required repo secrets, one-time workflow permissions, deployment process, expected costs/limits, refresh lag, errors, legal restrictions and data-quality warnings.

## 8. User's workflow and response preferences

- Wants thorough research but concrete, actionable outcomes, rather than broad tangents or suggestions in place of requested work.
- Prefers direct answers; avoid repeated questions if a reasonable assumption can be made from provided information.
- Likes clean tab-separated Excel/CSV results, **prices as numeric gold values (no trailing `g`)**.
- Wants real source validation and current data, not hallucinated APIs or optimistic revenue claims.
- Budget is $0 if possible; favor minimal moving parts, existing GitHub Pages infrastructure and free scheduler.
- Cross-faction trading is for personal gold-making, not controlling or artificially restricting the Stylish Black Shirt market.

## 9. Information still needed

- Actual remote GitHub Pages deployment settings (local repository inspected; do not infer the deployed branch from the checkout).
- Region/ruleset resolved: **EU / Normal**. Do not mix the earlier US examples into this scanner.
- Verified, accessible provider docs/sample API responses and access credentials (if required; user should put secrets in repo secrets, not paste them into public files/chat).
- Whether public redistribution on Pages is allowed by provider terms and exactly which metrics can be stored/published.
- Actual auction fee and mechanics in WoW Forever.

## 10. Success criterion

**2026-12-16 Lusus update:** The user requires fresh confirmation before local
GPU start/restart, real inference/evaluation, or training. See root `AGENTS.md`.
The stopped local model must not be restarted as a deployment test. Route changes
now isolate model history by route, fees, pricing assumptions, snapshot and item
subjects; stale item recommendations are replaced by a clearly labeled calculated
summary without a retry. A disabled ZeroGPU Gradio host and Cloudflare bridge are
implemented under `ops/lusus-zerogpu`. With the user's explicit upload approval,
the adapter was uploaded to private `mashimashmashi/lusus-adapter-private` and its
SHA256 verified. The ZeroGPU Space `mashimashmashi/lusus-auction-assistant` and
Worker connection secrets are deployed. The user subsequently approved local
training and hosted activation/testing; both enable flags are now `1`. Real hosted
route reversal checks passed. Local training was launched in an isolated run
directory after the user personally typed `TRAIN` in the interactive terminal.
Future local starts/training and new inference test batches still need fresh
approval. Candidate progress lives under ignored `.local/lusus/runs`.

The approved full pass completed successfully: 240 steps, epoch 1.0 across 957
examples, 26m 41s training. Its final and step-200 candidates were compared on
ZeroGPU via private branches. Manual review found swapped purchase prices and
an invented 24-hour mail delay; stricter smoke checks scored each candidate 2/4,
against stable's 4/4. Keep the stable 40-step adapter on `main`; both stable local
weights and private model `main` were verified unchanged. No local GPU process
remains. Do not repeat training without fresh approval.

The user subsequently requested no hosted access-code prompt. The published
Lusus panel now uses **Activate AI**, with a signed 30-day browser session stored
in local storage across tabs/reloads and **Deactivate AI** to clear it. Activation
is CPU-only; generation still requires an explicit chat submission. HF/backend
keys stay on servers. The public site allows visitors to opt in; owner evaluation
remains separately protected. The old private code is only for legacy clients
and optional local mode, not something to ask the user to paste into hosted chat.

A fully functioning Arbitrage tab on the user's existing GitHub Pages site, fed by a reliable scheduled collector, displaying timestamped, fee-adjusted Alliance → Neutral opportunities (and optionally other directions), stock and liquidity context, filters and CSV export, **without pretending that stale listings or estimated sales are real-time confirmed transactions**, and operating within API terms/free quotas.
