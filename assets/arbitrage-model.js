export const ROUTES = {
  'alliance-neutral': ['alliance', 'neutral'],
  'horde-neutral': ['horde', 'neutral'],
  'neutral-alliance': ['neutral', 'alliance'],
  'neutral-horde': ['neutral', 'horde'],
};

export function decodeMarket(snapshot, name) {
  const market = snapshot.markets[name];
  return new Map(market.rows.map(([id, ...values]) => [id,
    Object.fromEntries(snapshot.fields.map((field, index) => [field, values[index] ?? null]))]));
}

export function daysOfSupply(stock, volume, coverage) {
  return stock !== null && volume > 0 && coverage >= 18 ? stock / volume : null;
}

export function opportunities(snapshot, options = {}, now = Date.now()) {
  const route = ROUTES[options.route] || ROUTES['alliance-neutral'];
  const [source, destination] = route;
  const buying = decodeMarket(snapshot, source);
  const selling = decodeMarket(snapshot, destination);
  const buyMarket = snapshot.markets[source];
  const sellMarket = snapshot.markets[destination];
  const fee = options.fee ?? sellMarket.fee;
  const cost = options.costCopper ?? 0;
  const age = Math.max(now - buyMarket.snapshot, now - sellMarket.snapshot);
  const skew = Math.abs(buyMarket.snapshot - sellMarket.snapshot);
  const rows = [];
  for (const [id, buy] of buying) {
    const sell = selling.get(id);
    if (!(buy.ask > 0) || !(sell?.ask > 0) || !(buy.listed > 0) || !(sell.listed > 0)) continue;
    const item = snapshot.items[id] || { name: `Item #${id}`, category: 'Other', nonCommodity: true };
    // The latest inferred trade is a conservative cap, not proof of a future sale.
    const recentTrade = sell.lastSoldP > 0 && sell.lastSoldT !== null &&
      sell.lastSoldT <= sellMarket.snapshot && sellMarket.snapshot - sell.lastSoldT <= 72 * 3600000;
    const sellPrice = recentTrade ? Math.min(sell.ask, sell.lastSoldP) : sell.ask;
    const profit = sellPrice - Math.floor(sellPrice * fee) - buy.ask - cost;
    const roi = profit / buy.ask * 100;
    let confidence = 'Medium';
    if (age > snapshot.staleAfterHours * 3600000 || skew > 90 * 60000 ||
      !(sell.vol24 > 0) || !(sell.flowHours >= 18) || !recentTrade) confidence = 'Low';
    else if (!item.nonCommodity && sell.sure24 !== null && sell.sure24 / sell.vol24 >= 0.5) confidence = 'Higher';
    rows.push({
      id, ...item, buy, sell, buyPrice: buy.ask, sellPrice, profit, roi, confidence,
      supplyDays: daysOfSupply(sell.avgListed24 ?? sell.listed, sell.vol24, sell.flowHours),
      source, destination, buySnapshot: buyMarket.snapshot, sellSnapshot: sellMarket.snapshot,
    });
  }
  return rows;
}

export function filterRows(rows, filters = {}) {
  const search = (filters.search || '').trim().toLowerCase();
  return rows.filter(row => (!search || row.name.toLowerCase().includes(search) || String(row.id) === search) &&
    row.profit >= (filters.minProfitCopper ?? 0) && row.roi >= (filters.minRoi ?? 0) &&
    (!filters.hideQuiet || row.sell.vol24 > 0) &&
    (!(filters.minVolume > 0) || (row.sell.vol24 !== null && row.sell.vol24 >= filters.minVolume)));
}

export function acquisitionCost(book, quantity) {
  if (!Number.isInteger(quantity) || quantity < 1) return null;
  let remaining = quantity, cost = 0;
  for (const [price, units] of book) {
    if (!Number.isFinite(price) || !Number.isFinite(units) || price < 0 || units < 0) continue;
    const bought = Math.min(remaining, units);
    cost += bought * price;
    remaining -= bought;
    if (!remaining) break;
  }
  return { costCopper: cost, filled: quantity - remaining, complete: remaining === 0 };
}

export function csvCell(value) {
  let text = value == null ? '' : String(value);
  if (/^[\s]*[=+@-]/.test(text) && typeof value === 'string') text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

export function rowsToCsv(rows) {
  const headers = ['Item', 'Item ID', 'Buy market', 'Buy gold', 'Sell market', 'Conservative sell gold',
    'Net margin gold', 'ROI percent', 'Buy stock', 'Sell stock', 'Estimated units per 24h',
    'Sales coverage hours', 'Days of supply', 'Confidence', 'Buy snapshot UTC', 'Sell snapshot UTC'];
  const values = rows.map(row => [row.name, row.id, row.source, row.buyPrice / 10000, row.destination,
    row.sellPrice / 10000, row.profit / 10000, Number(row.roi.toFixed(2)), row.buy.listed, row.sell.listed,
    row.sell.vol24, row.sell.flowHours, row.supplyDays, row.confidence,
    new Date(row.buySnapshot).toISOString(), new Date(row.sellSnapshot).toISOString()]);
  return [headers, ...values].map(row => row.map(csvCell).join(',')).join('\r\n');
}
