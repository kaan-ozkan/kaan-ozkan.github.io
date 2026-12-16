export const ROUTES = Object.freeze({
  'alliance-neutral': ['alliance', 'neutral'],
  'horde-neutral': ['horde', 'neutral'],
  'neutral-alliance': ['neutral', 'alliance'],
  'neutral-horde': ['neutral', 'horde'],
});
export const MARKET_NAMES = Object.freeze(['alliance', 'horde', 'neutral']);
const decoded = new WeakMap();
const finite = value => typeof value === 'number' && Number.isFinite(value);
const positive = value => finite(value) && value > 0;
const confidenceRanks = { Low: 0, Medium: 1, Higher: 2 };

export function median(values) {
  const sorted = values.filter(positive).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const at = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[at] : (sorted[at - 1] + sorted[at]) / 2;
}

/** Decode compact rows once per immutable snapshot, rather than per keystroke. */
export function getMarketIndex(snapshot) {
  if (decoded.has(snapshot)) return decoded.get(snapshot);
  const markets = {}, items = new Map();
  for (const name of MARKET_NAMES) {
    const market = snapshot.markets?.[name];
    const map = new Map();
    for (const row of market?.rows || []) {
      if (!Number.isInteger(row[0]) || row[0] < 1) continue;
      const stats = {};
      for (let i = 0; i < snapshot.fields.length; i++) stats[snapshot.fields[i]] = finite(row[i + 1]) ? row[i + 1] : null;
      const history = market.historyStats?.[row[0]];
      if (history) Object.assign(stats, history);
      stats.estimatedSalesPerDay = salesPerDay(stats);
      map.set(row[0], stats);
      if (!items.has(row[0])) {
        const meta = snapshot.items?.[row[0]] || {};
        items.set(row[0], {
          id: row[0], ...meta, name: meta.name || `Item #${row[0]}`,
          category: meta.category || 'Other', nonCommodity: meta.nonCommodity ?? true,
          vendorCopper: finite(meta.vendorCopper) ? meta.vendorCopper : null,
          vendorBuyCopper: finite(meta.vendorBuyCopper) ? meta.vendorBuyCopper : null,
          markets: {},
        });
      }
      items.get(row[0]).markets[name] = stats;
    }
    markets[name] = map;
  }
  const result = { markets, items, rows: Array.from(items.values()) };
  decoded.set(snapshot, result);
  return result;
}

export function decodeMarket(snapshot, name) {
  return getMarketIndex(snapshot).markets[name] || new Map();
}

export function marketItems(snapshot) {
  return getMarketIndex(snapshot).rows;
}

export function salesPerDay(stats) {
  if (!stats) return null;
  if (finite(stats.salesPerDay) && stats.salesPerDay >= 0 && stats.salesCoverageHours >= 18) return stats.salesPerDay;
  return finite(stats.vol24) && stats.vol24 >= 0 ? stats.vol24 : null;
}

export function daysOfSupply(stock, volume, coverage) {
  return finite(stock) && volume > 0 && coverage >= 18 ? stock / volume : null;
}

/** Price references are evidence, not an absolute gold ceiling. */
export function assessPrice(stats, item = {}, options = {}) {
  if (!stats || !positive(stats.ask)) return { price: null, conservativePrice: null, referencePrice: null, suspicious: false, reasons: ['No current price'], hasRecentTrade: false };
  const stamp = options.snapshotTime ?? Date.now();
  const recent = positive(stats.lastSoldP) && finite(stats.lastSoldT) && stats.lastSoldT <= stamp && stamp - stats.lastSoldT <= 72 * 3600000;
  const recorded = stats.priceSamples >= 6 && positive(stats.historyMedian);
  const strong = [];
  if (recent) strong.push(stats.lastSoldP);
  if (recorded) strong.push(stats.historyMedian);
  // Single old asks are weak evidence; use them together only when both agree.
  const oldAsks = [stats.open24, stats.open7d].filter(positive);
  const consistentOld = oldAsks.length === 2 && Math.max(...oldAsks) / Math.min(...oldAsks) <= 2;
  const references = strong.length ? strong : consistentOld ? oldAsks : [];
  const referencePrice = median(references);
  const ratio = referencePrice > 0 ? stats.ask / referencePrice : null;
  const reasons = [];
  let suspicious = false;
  if (ratio > (options.maxPriceMultiple ?? 4)) {
    suspicious = true;
    reasons.push(`Ask is ${ratio.toFixed(1)}× its recent price reference`);
  }
  if (stats.ask >= 9_990_000 && !references.length && !(salesPerDay(stats) > 0) && !(stats.listings > 2)) {
    suspicious = true;
    reasons.push('Extreme ask with no trade reference or measurable demand');
  }
  if (positive(item.vendorBuyCopper) && stats.ask > item.vendorBuyCopper * 10) {
    reasons.push('Large markup over recorded vendor buy price; vendor availability is not verified');
  }
  const caps = [stats.ask];
  if (recent) caps.push(stats.lastSoldP);
  if (recorded) caps.push(stats.historyMedian);
  if (!strong.length && suspicious && referencePrice > 0) caps.push(referencePrice);
  return {
    price: stats.ask, conservativePrice: Math.floor(Math.min(...caps)), referencePrice,
    suspicious, reasons, hasRecentTrade: recent, hasRecordedHistory: recorded,
    priceRatio: ratio, estimatedSalesPerDay: salesPerDay(stats),
  };
}

/** Deposit is paid up front, returned on a sale, and lost on expiry/cancel. */
export function estimateDeposit(item, marketName, quantity = 1, options = {}) {
  if (!Number.isInteger(quantity) || quantity < 1) return null;
  const hours = options.durationHours ?? options.listingDurationHours ?? 2;
  if (![2, 8, 24].includes(hours)) return null;
  const rate = options.depositRate ?? (marketName === 'neutral' ? 0.25 : 0.05);
  if (!finite(rate) || rate < 0 || rate > 10) return null;
  const vendor = finite(item?.vendorCopper) && item.vendorCopper >= 0 ? item.vendorCopper : null;
  if (vendor === null) return null;
  const minimum = options.floorCopper ?? 1;
  const perUnit = vendor * rate * hours / 2;
  const stack = item?.nonCommodity ? 1 : options.stackSize ?? item?.stackSize ?? item?.maxStack;
  if (Number.isInteger(stack) && stack > 0) {
    const full = Math.floor(quantity / stack), remainder = quantity % stack;
    return full * Math.max(minimum, Math.floor(perUnit * stack)) + (remainder ? Math.max(minimum, Math.floor(perUnit * remainder)) : 0);
  }
  // Commodity posting quantity is one batch unless stack metadata says otherwise.
  return Math.max(minimum, Math.floor(perUnit * quantity));
}

export function opportunities(snapshot, options = {}, now = Date.now()) {
  const [source, destination] = ROUTES[options.route] || ROUTES['alliance-neutral'];
  const index = getMarketIndex(snapshot);
  const buyMarket = snapshot.markets[source], sellMarket = snapshot.markets[destination];
  if (!buyMarket || !sellMarket) return [];
  const fee = options.fee ?? sellMarket.fee;
  const cost = options.costCopper ?? 0;
  const joker = options.pricingMode === 'joker';
  const sellFraction = joker ? options.jokerSellFraction ?? 1 : 1;
  if (!finite(fee) || fee < 0 || fee >= 1 || !finite(cost) || cost < 0) return [];
  if (!finite(sellFraction) || sellFraction <= 0 || sellFraction > 1) return [];
  const age = Math.max(now - buyMarket.snapshot, now - sellMarket.snapshot);
  const skew = Math.abs(buyMarket.snapshot - sellMarket.snapshot);
  const rows = [];
  for (const [id, buy] of index.markets[source]) {
    const sell = index.markets[destination].get(id);
    if (!positive(buy.ask) || !positive(sell?.ask) || !(buy.listed > 0) || !(sell.listed > 0)) continue;
    const item = index.items.get(id);
    const buyAssessment = assessPrice(buy, item, { snapshotTime: buyMarket.snapshot });
    const sellAssessment = assessPrice(sell, item, { snapshotTime: sellMarket.snapshot });
    const conservativeSellPrice = sellAssessment.conservativePrice;
    const sellPrice = joker ? Math.floor(sell.ask * sellFraction + Number.EPSILON * sell.ask) : conservativeSellPrice;
    const profit = sellPrice - Math.floor(sellPrice * fee) - buy.ask - cost;
    const conservativeProfit = conservativeSellPrice - Math.floor(conservativeSellPrice * fee) - buy.ask - cost;
    const roi = profit / buy.ask * 100;
    const daily = salesPerDay(sell);
    const coverage = sell.salesCoverageHours >= 18 ? Math.min(24, sell.salesCoverageHours) : sell.flowHours;
    const supplyDays = daysOfSupply(sell.avgListed24 ?? sell.listed, daily, coverage);
    const suspicious = buyAssessment.suspicious || sellAssessment.suspicious;
    const riskReasons = [...buyAssessment.reasons.map(reason => `Buy: ${reason}`), ...sellAssessment.reasons.map(reason => `Sell: ${reason}`)];
    let confidence = 'Medium';
    if (age > (snapshot.staleAfterHours ?? 3) * 3600000 || skew > 90 * 60000 ||
        !(daily > 0) || !(coverage >= 18) || !sellAssessment.hasRecentTrade || suspicious) confidence = 'Low';
    else if (!item.nonCommodity && finite(sell.sure24) && sell.vol24 > 0 && sell.sure24 / sell.vol24 >= 0.5) confidence = 'Higher';
    if (age > (snapshot.staleAfterHours ?? 3) * 3600000) riskReasons.push('Stale market snapshot');
    if (skew > 90 * 60000) riskReasons.push('Market snapshots are not closely aligned');
    if (!(coverage >= 18)) riskReasons.push('Incomplete sales coverage');
    if (item.nonCommodity) riskReasons.push('Non-commodity sales and item variants have greater uncertainty');
    const liquidity = daily > 0 ? Math.log1p(daily) : 0;
    const score = Math.max(0, roi) * liquidity * (joker ? 1 : confidence === 'Higher' ? 1 : confidence === 'Medium' ? 0.7 : 0.25) / (1 + (supplyDays ?? 30) / 14);
    rows.push({
      ...item, id, buy, sell, buyPrice: buy.ask, sellPrice, profit, roi, confidence, score,
      pricingMode: joker ? 'joker' : 'conservative', conservativeSellPrice, conservativeProfit,
      buyOrders: buy.listings, sellOrders: sell.listings, estimatedSalesPerDay: daily,
      supplyDays, suspicious, riskReasons, buyAssessment, sellAssessment,
      vendorMargin: finite(item.vendorCopper) ? item.vendorCopper - buy.ask : null,
      depositPerUnit: estimateDeposit(item, destination, 1, options),
      source, destination, buySnapshot: buyMarket.snapshot, sellSnapshot: sellMarket.snapshot,
    });
  }
  return rows;
}

export function filterRows(rows, filters = {}) {
  const search = (filters.search || '').trim().toLowerCase();
  const minBuy = filters.minBuyOrders ?? filters.minSourceOrders ?? filters.minOrders ?? 0;
  const minSell = filters.minSellOrders ?? filters.minDestinationOrders ?? filters.minOrders ?? 0;
  const minimumConfidence = confidenceRanks[filters.minConfidence] ?? -1;
  return rows.filter(row => (!search || row.name.toLowerCase().includes(search) || String(row.id) === search) &&
    row.profit >= (filters.minProfitCopper ?? 0) && row.roi >= (filters.minRoi ?? 0) &&
    (!(filters.minSellCopper > 0) || row.sellPrice >= filters.minSellCopper) &&
    (!filters.hideQuiet || row.estimatedSalesPerDay > 0) &&
    (!(filters.minVolume > 0) || row.estimatedSalesPerDay >= filters.minVolume) &&
    (!(minBuy > 0) || row.buy.listings >= minBuy) && (!(minSell > 0) || row.sell.listings >= minSell) &&
    (!(filters.minBuyStock > 0) || row.buy.listed >= filters.minBuyStock) &&
    (!(filters.minSellStock > 0) || row.sell.listed >= filters.minSellStock) &&
    (!(filters.maxBuyCopper > 0) || row.buyPrice <= filters.maxBuyCopper) &&
    (!(filters.maxSupplyDays > 0) || (row.supplyDays !== null && row.supplyDays <= filters.maxSupplyDays)) &&
    (!filters.hideSuspicious || !row.suspicious) && (confidenceRanks[row.confidence] ?? -1) >= minimumConfidence);
}

export function sortRows(rows, key = 'score', direction = -1) {
  const marketKey = /^(alliance|horde|neutral)-(price|orders|stock|sales)$/.exec(key);
  const field = marketKey ? {price:'ask',orders:'listings',stock:'listed',sales:'estimatedSalesPerDay'}[marketKey[2]] : null;
  const value = row => marketKey ? row.markets?.[marketKey[1]]?.[field] :
    key === 'volume' || key === 'sales' ? row.estimatedSalesPerDay : key === 'vendor' ? row.vendorCopper : row[key];
  return [...rows].sort((a, b) => {
    const av = value(a), bv = value(b);
    if (av == null) return bv == null ? a.id - b.id : 1;
    if (bv == null) return -1;
    return (typeof av === 'string' ? av.localeCompare(bv) : av - bv) * (direction < 0 ? -1 : 1) || a.id - b.id;
  });
}

export function acquisitionCost(book, quantity) {
  if (!Number.isInteger(quantity) || quantity < 1) return null;
  let remaining = quantity, cost = 0;
  for (const [price, units] of [...book].sort((a, b) => a[0] - b[0])) {
    if (!positive(price) || !finite(units) || units < 0) continue;
    const bought = Math.min(remaining, Math.floor(units));
    cost += bought * price;
    remaining -= bought;
    if (!remaining) break;
  }
  return { costCopper: Math.ceil(cost), filled: quantity - remaining, complete: remaining === 0 };
}

export function csvCell(value) {
  let text = value == null ? '' : String(value);
  if (/^[\s]*[=+@-]/.test(text) && typeof value === 'string') text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

export function rowsToCsv(rows) {
  const headers = ['Item', 'Item ID', 'Buy market', 'Buy gold', 'Sell market', 'Target sell gold',
    'Net margin gold', 'ROI percent', 'Buy stock', 'Sell stock', 'Buy orders', 'Sell orders', 'Estimated units per day',
    'Sales coverage hours', 'Days of supply', 'Confidence', 'Suspicious price', 'Vendor sell gold', 'Buy snapshot UTC', 'Sell snapshot UTC',
    'Pricing mode', 'Current sell ask gold', 'Conservative sell gold', 'Conservative net gold'];
  const values = rows.map(row => [row.name, row.id, row.source, row.buyPrice / 10000, row.destination,
    row.sellPrice / 10000, row.profit / 10000, Number(row.roi.toFixed(2)), row.buy.listed, row.sell.listed,
    row.buyOrders, row.sellOrders, row.estimatedSalesPerDay, row.sell.flowHours, row.supplyDays, row.confidence,
    row.suspicious ? 'Yes' : 'No', row.vendorCopper == null ? null : row.vendorCopper / 10000,
    new Date(row.buySnapshot).toISOString(), new Date(row.sellSnapshot).toISOString(), row.pricingMode,
    row.sell.ask / 10000, row.conservativeSellPrice / 10000, row.conservativeProfit / 10000]);
  return [headers, ...values].map(row => row.map(csvCell).join(',')).join('\r\n');
}
