# WoW Forever arbitrage: verified research

Research date: 15 December 2026. Target confirmed by user: **EU / Normal**. Retention preference: a possible rolling **7–30 days**. This is a research record, not a deployed integration.

Implementation update: the user confirmed the sampled prices in game. A collector, rolling Actions artifact storage, and third-tab UI are now prepared locally; see [README](../README.md). The live full-market overviews include Stylish Black Shirt correctly (Alliance 66s 58c, 38 units in the checked snapshot). The inconsistent `/api/x` endpoint is excluded. Remote workflow activation/deployment remains a setup step.

## Recommendation

Use **Auctionhouse.tk.gg** for the first data-normalization prototype and provider-backed dashboard. All three required market feeds worked without credentials. Fetch full overviews at most hourly; request history and detailed depth only for an item the user examines. Use provider-hosted history initially, avoiding a database and raw-data commits.

The user clarified the intended scope: **a personal dashboard for hourly use, without publishing a bulk archive**. Proceed with supported API access and application display within that scope. Password protection is an option if needed, not a prerequisite. The project does not require a separate bulk-feed redistribution decision for its current scope.

## Game and market identity

The handoff's custom-server premise was incorrect. Blizzard's [official ruleset announcement](https://news.blizzard.com/en-us/article/24302070/choose-your-ruleset-in-world-of-warcraft-forever) describes WoW Forever and replacing conventional realm selection with rulesets. EU + Normal is sufficient scope; no conventional realm name is needed.

[Auctionhouse's mapping documentation](https://auctionhouse.tk.gg/data/#market-keys) identifies Normal by house group 2, using Alliance house 111, Horde 114, and Blackwater 117. The `2` inside its market keys is a transport ruleset ID: the provider reports that Blizzard returns the same house index through multiple ruleset IDs. Do not infer a market's identity from that number alone. Pin region, group, faction and house together, and compare a few in-game prices before production use.

## Live endpoint checks

These were direct read-only HTTP requests on the research date, not merely search snippets. All returned **200**, JSON, and `Access-Control-Allow-Origin: *`. Counts are observations of one snapshot, not permanent market sizes. Byte counts are response body sizes, not compressed network transfer estimates.

| Market | Tested endpoint | Items | Auctions | Response bytes | Snapshot UTC |
|---|---|---:|---:|---:|---|
| Alliance | [eu-2-111](https://auctionhouse.tk.gg/api/m/eu-2-111) | 7,458 | 303,867 | 3,575,692 | 2026-12-15 04:03:35 |
| Horde | [eu-2-114](https://auctionhouse.tk.gg/api/m/eu-2-114) | 7,345 | 296,504 | 3,525,328 | 2026-12-15 04:03:34 |
| Blackwater | [eu-2-117](https://auctionhouse.tk.gg/api/m/eu-2-117) | 5,017 | 52,936 | 2,433,977 | 2026-12-15 04:03:27 |

The [market index](https://auctionhouse.tk.gg/api/markets) also returned 200. Overview cache headers were `public, max-age=60`; that cache lifetime does not justify polling more frequently than the documented hourly limit.

Observed overview fields include unit ask, next ask, total units, auction count, depth within 5%, weighted listed-price median, 24-hour inferred volume, coverage hours, last inferred sale time/price, and 24-hour price/volume series. Parse compact arrays using the response's `f`/`of` names, rather than fixed offsets. Unknown values must stay unknown instead of becoming zero.

The [Linen Cloth history probe](https://auctionhouse.tk.gg/api/m/eu-2-111/item/2589?hours=720) returned 200 and 59,588 bytes. It contained 714 hourly rows from November 15 05:18:54 UTC to December 15 04:03:35 UTC, 32 daily candles, a 60-level order book with eight further levels omitted, and sibling-house summary rows. Its cheapest level contained 7,205 units across 90 auctions at 26 copper per unit. This validates quantity-aware purchase estimates within the returned depth; do not extrapolate through omitted levels.

Flow fields included `sold`, `added`, `cancelled`, `expired`, and `sure`, with inference method version 2. Even `sure` is provider-classified inference from snapshots. Label volumes as estimates, especially for non-commodities. These are not independent transaction records. Missing hours and partial coverage must reduce confidence.

### Cross-endpoint inconsistency found during the in-game spot check

The user reported Stylish Black Shirt listings around 65–66 silver on EU Normal Alliance. Item ID 3427 was correct. A direct check of [`/api/x/3427`](https://auctionhouse.tk.gg/api/x/3427) returned `o: null` for `eu-2-111`, but [`/api/m/eu-2-111/item/3427?hours=24`](https://auctionhouse.tk.gg/api/m/eu-2-111/item/3427?hours=24) returned an actual book for the **same 2026-12-15 04:03:35 UTC snapshot**: cheapest 6,658 copper (66s 58c), 14 units at that price, 38 units/auctions across eight levels. The detail endpoint also had populated sibling summaries for Horde and Blackwater where `/api/x` returned null.

Thus `/api/x` is not reliable as the sole availability check. The earlier assistant statement that the shirt had no Alliance listing was incorrect. This demonstrates an endpoint inconsistency, not a confirmed cause inside the provider. No raw Blizzard response was available to diagnose its origin. Treat null/missing summary data as unknown coverage, cross-check detail data, and include this discrepancy as a regression case before using summaries to exclude opportunities. The whole-market overview's treatment of this specific item still needs validation.

## Access and history policy

[Auctionhouse's fair-use guidance](https://auctionhouse.tk.gg/data/#using-it-fairly) supports keyless browser calls and caching versioned URLs, asks for at most hourly market polling, discourages bulk loops over item histories, and offers no uptime guarantee. Credit the provider. Use item history on demand and trim any data we retain to our own window; do not copy its permanent daily archive wholesale.

[Blizzard's API terms](https://www.blizzard.com/en-us/legal/a2989b50-5f16-43b1-abec-2ae17cc09dd6/blizzard-developer-api-terms-of-use) permit end-user application display but restrict onward transfers, require app registration for direct access, and specify a maximum 30-day TTL. For our design, cap retained source data at 30 days and avoid a standalone public mirror. The user's clarified scope is personal application use, not a bulk archive. Revisit redistribution only if that scope changes; it is not a reason to pause the current dashboard work.

At the observed body sizes, keeping every hourly overview for 30 days would be about **6.9 GB uncompressed**, before indexes or any other data. Git history would retain deleted versions. Reusing hosted history or retaining a small, permitted summary is a much better initial fit.

## Other sources checked

| Source | Evidence and decision |
|---|---|
| [WFA](https://wowforeverauction.com/developers) | Public OpenAPI returned 200, version 1.1.0; unauthenticated `/api/v1/houses` returned 401. Free keys; 50 CSV/day. Three hourly exports need 72/day; two-hour updates need 36/day. Actual authenticated payloads and CSV completeness remain untested. Community use needs attribution; bulk mirroring is prohibited. |
| [ForeverDB](https://foreverdb.net/developers) | Developer docs explicitly exclude AH/armory data and point to Blizzard directly. Its metadata API starts at $5.99/month, so it is not the free auction-feed solution. Its arbitrage page remains a useful comparison, not our integration contract. |
| [ForeverGoblin](https://forevergoblin.trade/developers) | Developer terms prohibit public republication/bulk collection; unsuitable for this public dashboard. |
| [AHledger](https://ahledger.com/developers#terms) | Retention beyond response cache lifetime and archives need a different licence; unsuitable for free retained history. |
| [QuestCore](https://questcorehq.com/wowdb/forever/auctions/find/factions?house=eu-normal-alliance) | Live comparison uses each item's best faction pair, so the selected house does not force Alliance-to-Neutral. Useful cross-check; no documented bulk feed established. |
| [Umbral developer API](https://umbralmarket.com/forever/developers) | Live house index returned 200, but mapping is explicitly unconfirmed. Its sales/day uses a regional estimate; developer access guidance and generic bulk-access terms need reconciliation. Backup only. |

WFA's [machine-readable schema](https://wowforeverauction.com/api/v1/openapi.json) confirms routes/authentication but describes successful data responses through a generic envelope. It does not replace examining authenticated figures. Do not invent CSV columns or assume the 10,000-row cap guarantees completeness.

## Mechanics and ranking implications

[Umbral's client-data notes](https://umbralmarket.com/forever/auction-houses) support three houses, 5% faction fees and 15% Blackwater fees, plus refundable deposits. [MaxDPS](https://maxdps.com/forever/auction-house) reports measured faction fees but separates that from an untested neutral rate. Use configurable defaults, preserving this distinction.

Alliance-to-Blackwater can use the Alliance character for both purchase and resale; it does not require moving the item to the Horde character. Alliance-to-Horde is conditional on a verified transfer route: having opposite-faction alts is not itself proof. [Recent player discussion](https://eu.forums.blizzard.com/en/wow/t/neutral-auction-house-alliance-to-horde-gold-transfer/650089) reports restrictions on buying one's own account's neutral auctions; this is not staff confirmation.

Rank using conservative destination prices after fees, expected deposit losses and transfer costs. Distinguish current inventory from estimated throughput. Large spreads on thin books or inactive destinations should have lower confidence. Compute purchase cost from available depth for the requested quantity, rather than multiplying a single cheapest unit by any desired amount.

## Next implementation step

Build a small normalizer and ranking proof of concept against the three verified overviews; keep the provider replaceable. Validate market joins, missing data, timestamps, coverage, fees and purchase depth with meaningful fixtures. Use a default Alliance-to-Blackwater route and on-demand history, then integrate into the existing HTML/CSS/JS tabs.

Before scheduling deployment, inspect actual GitHub Pages settings. The checked-out `baldurs` branch has no workflow, while local `main` still contains Jekyll. [GitHub's schedule documentation](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule) requires the workflow on the default branch and warns that scheduled runs can be delayed or dropped. Keep source timestamps and avoid assuming an hourly schedule means hourly fresh data.

No API key, account signup, in-game automation, source-data archive, or deployment was created during research.
