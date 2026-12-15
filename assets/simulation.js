import { ROUTES, MARKET_NAMES, getMarketIndex, opportunities, filterRows, sortRows,
  estimateDeposit, salesPerDay, assessPrice, acquisitionCost, median } from './arbitrage-model.js?v=20261216-research9';

const HOUR = 3600000;
const finite = value => typeof value === 'number' && Number.isFinite(value);
const round = value => Math.round(value * 1e8) / 1e8;
const money = value => Math.round(value);
const EPS = 1e-8;

function randomGenerator(seed) {
  let state = Number(seed) >>> 0;
  return () => {
    state += 0x6D2B79F5;
    let value = state;
    value = Math.imul(value ^ value >>> 15, value | 1);
    value ^= value + Math.imul(value ^ value >>> 7, value | 61);
    return ((value ^ value >>> 14) >>> 0) / 4294967296;
  };
}

function poisson(mean, random) {
  if (!(mean > 0)) return 0;
  if (mean > 30) {
    // Normal approximation is bounded/nonnegative; large market flows only.
    const z = Math.sqrt(-2 * Math.log(Math.max(EPS, random()))) * Math.cos(2 * Math.PI * random());
    return Math.max(0, Math.round(mean + Math.sqrt(mean) * z));
  }
  let product = 1, count = 0;
  const threshold = Math.exp(-mean);
  do { count++; product *= random(); } while (product > threshold);
  return count - 1;
}

function snapshotTime(snapshot) {
  return Math.max(...MARKET_NAMES.map(name => snapshot.markets?.[name]?.snapshot || 0));
}

/** Build a historical universe only from points observed by each decision time. */
export function replayFrames(history, catalogSnapshot) {
  const raw = Array.isArray(history) ? history : history?.snapshots;
  if (raw) {
    return raw.filter(s => s?.fields && MARKET_NAMES.every(name => s.markets?.[name]?.rows)).map(s => ({
      time: Math.ceil(snapshotTime(s) / HOUR) * HOUR,
      snapshot: { ...s, items: s.items || catalogSnapshot.items },
    })).sort((a, b) => a.time - b.time).filter((frame, index, frames) => !index || frame.time !== frames[index - 1].time);
  }
  if (!history?.byItem) return [];
  const buckets = new Map();
  const byItem = Object.entries(history.byItem).filter(([id]) => /^\d+$/.test(id));
  for (const [, item] of byItem) for (const market of Object.values(item.markets || {})) {
    for (const row of market.points || []) {
      if (!finite(row[0])) continue;
      const bucket = Math.floor(row[0] / HOUR);
      buckets.set(bucket, Math.max(buckets.get(bucket) || 0, row[0]));
    }
  }
  const fields = ['ask','median','listed','listings','soldHour','vol24','sure24','flowHours','depth5'];
  const frames = [];
  for (const [bucket, maximum] of [...buckets].sort((a, b) => a[0] - b[0])) {
    const markets = Object.fromEntries(MARKET_NAMES.map(name => [name, {
      ...catalogSnapshot.markets[name], rows: [], historyStats: {}, snapshot: 0,
    }]));
    for (const [id, historyItem] of byItem) for (const name of MARKET_NAMES) {
      const source = historyItem.markets?.[name];
      if (!source) continue;
      const points = (source.points || []).filter(row => finite(row[0]) && row[0] <= maximum);
      const current = points.filter(row => Math.floor(row[0] / HOUR) === bucket).at(-1);
      if (!current) continue; // Absence is unknown; never fill from a future/current ask.
      const sourceFields = historyItem.fields || fields.slice(0, 8);
      const stats = Object.fromEntries(sourceFields.map((field, index) => [field, current[index + 1] ?? null]));
      markets[name].rows.push([Number(id), ...fields.map(field => stats[field] ?? null)]);
      markets[name].snapshot = Math.max(markets[name].snapshot, current[0]);
      const earlier = points.filter(row => row[0] < current[0]);
      const askIndex = sourceFields.indexOf('ask') + 1;
      const priorPrices = earlier.map(row => row[askIndex]).filter(price => price > 0);
      markets[name].historyStats[id] = { historyMedian: median(priorPrices), priceSamples: priorPrices.length };
    }
    if (MARKET_NAMES.some(name => markets[name].rows.length)) {
      // Decide at the next hour boundary, by which all selected observations existed.
      const time = Math.ceil(maximum / HOUR) * HOUR;
      for (const name of MARKET_NAMES) if (!markets[name].snapshot) markets[name].snapshot = time;
      frames.push({ time, snapshot: { ...catalogSnapshot, fields, markets,
        fingerprint: `replay-${bucket}`, fetchedAt: new Date(time).toISOString() } });
    }
  }
  return frames;
}

function validatedOptions(input) {
  const result = {
    startingCopper: input.startingCopper ?? Math.round((input.startingGold ?? 100) * 10000),
    hours: input.hours ?? input.cycles ?? 24, waitHours: input.waitHours ?? 1,
    listingDurationHours: input.listingDurationHours ?? input.durationHours ?? 2,
    route: input.route || 'alliance-neutral', marketShare: input.marketShare ?? 0.05,
    maxPerItem: input.maxPerItem ?? 20, maxCapitalFraction: input.maxCapitalFraction ?? 0.25,
    maxTrades: input.maxTrades ?? 2000, fee: input.fee,
    depositRate: input.depositRate, costCopper: input.costCopper ?? 0,
    seed: input.seed ?? 42, mode: input.mode || 'expected', dataMode: input.dataMode || 'auto',
    minRoi: input.minRoi ?? 5, minProfitCopper: input.minProfitCopper ?? 100,
    minBuyOrders: input.minBuyOrders ?? 1, minSellOrders: input.minSellOrders ?? 1,
  };
  if (!input.snapshot?.fields || !MARKET_NAMES.every(name => input.snapshot.markets?.[name])) throw new Error('A complete current market snapshot is required.');
  if (!Number.isSafeInteger(result.startingCopper) || result.startingCopper < 0 || result.startingCopper > 1e12) throw new Error('Starting capital must be a nonnegative whole copper amount, at most 100 million gold.');
  if (!Number.isInteger(result.hours) || result.hours < 1 || result.hours > 168) throw new Error('Simulation horizon must be 1–168 whole hours.');
  if (!Number.isInteger(result.waitHours) || result.waitHours < 1 || result.waitHours > 24) throw new Error('Sale-mail delay must be 1–24 whole hours.');
  if (![2, 8, 24].includes(result.listingDurationHours)) throw new Error('Auction duration must be 2, 8, or 24 hours.');
  if (!ROUTES[result.route]) throw new Error('Choose a supported route through Blackwater.');
  if (!finite(result.marketShare) || result.marketShare < 0 || result.marketShare > 1) throw new Error('Market share must be between 0 and 1.');
  if (!finite(result.maxCapitalFraction) || result.maxCapitalFraction <= 0 || result.maxCapitalFraction > 1) throw new Error('Capital per item must be between 0 and 100%.');
  if (!Number.isInteger(result.maxPerItem) || result.maxPerItem < 1 || result.maxPerItem > 100000) throw new Error('Item inventory cap must be 1–100,000 units.');
  if (!Number.isInteger(result.maxTrades) || result.maxTrades < 1 || result.maxTrades > 5000) throw new Error('Trade limit must be 1–5,000.');
  if (!finite(result.costCopper) || result.costCopper < 0 || !finite(result.minRoi) || result.minRoi < 0 || !finite(result.minProfitCopper) || result.minProfitCopper < 0) throw new Error('Costs and minimum margins cannot be negative.');
  if (result.fee !== undefined && (!finite(result.fee) || result.fee < 0 || result.fee >= 1)) throw new Error('Auction cut must be between 0 and 100%.');
  if (result.depositRate !== undefined && (!finite(result.depositRate) || result.depositRate < 0 || result.depositRate > 10)) throw new Error('Invalid deposit rate.');
  if (!['expected', 'seeded'].includes(result.mode) || !['auto', 'replay', 'snapshot'].includes(result.dataMode)) throw new Error('Unknown simulation mode.');
  return result;
}

/** A span between timestamps is not continuous replay coverage. Never turn
 * missing collection hours into zero demand or fabricated auction expiries. */
export function replayCoverage(history, snapshot, route = 'alliance-neutral') {
  const [source, destination] = ROUTES[route] || ROUTES['alliance-neutral'];
  const frames = replayFrames(history, snapshot);
  const segments = [];
  let segment = [];
  for (const frame of frames) {
    const usable = frame.snapshot.markets[source]?.rows.length && frame.snapshot.markets[destination]?.rows.length;
    if (!usable || (segment.length && frame.time - segment.at(-1).time !== HOUR)) {
      if (segment.length) segments.push(segment);
      segment = [];
    }
    if (usable) segment.push(frame);
  }
  if (segment.length) segments.push(segment);
  const selected = segments.sort((a, b) => b.length - a.length || b.at(-1).time - a.at(-1).time)[0] || [];
  return { frames: selected.length >= 2 ? selected : [], observations: frames.length,
    spanHours: frames.length ? (frames.at(-1).time - frames[0].time) / HOUR : 0,
    continuousHours: Math.max(0, selected.length - 1),
    excludedObservations: frames.length - (selected.length >= 2 ? selected.length : 0) };
}

/** A conservative planning scenario, never a claim of actual fills or profit. */
export function simulateTrades(input) {
  const options = validatedOptions(input);
  const coverage = replayCoverage(input.history, input.snapshot, options.route);
  const frames = coverage.frames;
  const warnings = [];
  const useReplay = options.dataMode !== 'snapshot' && frames.length >= 2 && frames.at(-1).time > frames[0].time;
  const insufficient = `Replay needs at least two consecutive hourly observations for this route. ${coverage.observations} observations span ${coverage.spanHours}h, but there are ${coverage.continuousHours} consecutive usable hours. Choose Current snapshot scenario or collect consecutive hours; missing hours cannot be treated as zero sales.`;
  if (options.dataMode === 'replay' && !useReplay) throw new Error(insufficient);
  if (options.dataMode === 'auto' && !useReplay) warnings.push(insufficient + ' Automatic mode used a current-snapshot scenario.');
  if (useReplay && coverage.excludedObservations) warnings.push(`Replay uses the longest continuous hourly segment; ${coverage.excludedObservations} observations outside it were excluded to avoid crossing missing hours.`);
  const dataMode = useReplay ? 'recorded-replay' : 'snapshot-scenario';
  if (!useReplay) warnings.push('A frozen current snapshot drives this scenario. It is not a historical backtest; prices and estimated market demand are held constant, and source stock is not replenished.');
  if (useReplay && input.history?.selection) warnings.push('Replay covers a currently selected item universe, which introduces selection/survivorship bias; it is not an exhaustive historical backtest.');
  if (useReplay) warnings.push('Replay uses recorded summary prices and inferred flow, not actual individual-auction fills. Current vendor metadata is assumed constant.');
  if (options.mode === 'expected') warnings.push('Expected mode may show fractional sold units. Those values are mathematical expectations, not executable orders or guaranteed sales.');
  else warnings.push('Seeded mode samples hypothetical integer demand. Repeating the same seed reproduces the scenario, not future market outcomes.');
  const startTime = useReplay ? frames[0].time : snapshotTime(input.snapshot);
  const availableHours = useReplay ? Math.floor((frames.at(-1).time - startTime) / HOUR) : options.hours;
  const hours = Math.min(options.hours, availableHours);
  if (hours < options.hours) warnings.push(`Only ${hours} hours of recorded coverage are available; the requested ${options.hours}-hour replay was shortened.`);
  const random = randomGenerator(options.seed);
  const [source, destination] = ROUTES[options.route];
  let cash = options.startingCopper, realized = 0, framePosition = 0;
  const operations = [], positions = [], pending = [], curve = [], budgets = new Map();
  const totals = { startingCopper: cash, grossSalesCopper: 0, feesCopper: 0,
    depositPaidCopper: 0, depositRefundedCopper: 0, depositLostCopper: 0,
    unitsBought: 0, unitsSold: 0, tradesOpened: 0 };
  let current = useReplay ? frames[0].snapshot : input.snapshot;
  let previousDemandStamp = current.markets[destination].snapshot;
  let skippedUnknownDeposit = false, hitTradeLimit = false, missingDepth = false;
  const limits = { inventory: 0, depth: 0, demand: 0, capital: 0, depositRisk: 0 };
  const log = (type, hour, position, quantity, cashDeltaCopper = 0, extra = {}) => operations.push({
    index: operations.length + 1, type, hour, time: startTime + hour * HOUR,
    positionId: position.id, itemId: position.itemId, itemName: position.item.name,
    source, destination, quantity: round(quantity), unitPriceCopper: position.sellPrice,
    cashDeltaCopper, cashCopper: cash, ...extra,
  });
  const alive = position => position.remaining > EPS;

  function portfolio(hour) {
    const market = getMarketIndex(current).markets[destination];
    let inventoryCost = 0, inventoryValue = 0, vendor = 0, held = 0, units = 0;
    for (const position of positions.filter(alive)) {
      const stats = market.get(position.itemId);
      const assessment = assessPrice(stats, position.item, { snapshotTime: current.markets[destination].snapshot });
      const saleValue = assessment.conservativePrice == null ? position.item.vendorCopper ?? 0 :
        assessment.conservativePrice * (1 - position.fee);
      inventoryCost += position.costRemaining;
      inventoryValue += Math.min(position.costRemaining, Math.max(0, saleValue * position.remaining));
      vendor += (position.item.vendorCopper ?? 0) * position.remaining;
      held += position.depositRemaining;
      units += position.remaining;
    }
    const proceeds = pending.reduce((sum, mail) => sum + mail.proceeds - mail.deposit, 0);
    const pendingDeposit = pending.reduce((sum, mail) => sum + mail.deposit, 0);
    const equity = cash + inventoryValue + held + proceeds + pendingDeposit;
    return { hour, time: startTime + hour * HOUR, cashCopper: cash,
      inventoryCostCopper: money(inventoryCost), inventoryValueCopper: money(inventoryValue),
      inventoryVendorCopper: money(vendor), depositsHeldCopper: held,
      pendingProceedsCopper: proceeds, pendingDepositCopper: pendingDeposit,
      equityCopper: money(equity), unsoldUnits: round(units) };
  }

  for (let hour = 0; hour <= hours; hour++) {
    const time = startTime + hour * HOUR;
    if (useReplay) {
      while (framePosition + 1 < frames.length && frames[framePosition + 1].time <= time) framePosition++;
      current = frames[framePosition].snapshot;
    }
    const index = getMarketIndex(current);
    // Only mail that has completed its separate settlement delay becomes cash.
    for (let i = pending.length - 1; i >= 0; i--) if (pending[i].due <= hour) {
      const mail = pending.splice(i, 1)[0];
      cash += mail.proceeds;
      totals.depositRefundedCopper += mail.deposit;
      log('settle', hour, mail.position, mail.quantity, mail.proceeds,
        { proceedsCopper: mail.proceeds - mail.deposit, depositCopper: mail.deposit,
          note: 'Sale proceeds and refundable deposit arrived after the mail delay.' });
    }

    if (hour > 0) {
      // Demand is shared across every eligible position in this item/hour.
      const demand = new Map();
      for (const position of positions.filter(position => alive(position) && position.status === 'listed' && position.listedHour < hour && position.expiresHour >= hour)) {
        const stats = index.markets[destination].get(position.itemId);
        if (!stats || (useReplay && current.markets[destination].snapshot < time - 2.5 * HOUR)) continue;
        if (!demand.has(position.itemId)) {
          const marketFlow = useReplay ?
            current.markets[destination].snapshot > previousDemandStamp && finite(stats.soldHour) ? Math.max(0, stats.soldHour) : 0 :
            stats.flowHours >= 18 && salesPerDay(stats) !== null ? salesPerDay(stats) / 24 : 0;
          const capacity = marketFlow * options.marketShare;
          demand.set(position.itemId, options.mode === 'seeded' ? poisson(capacity, random) : capacity);
        }
        const assessment = assessPrice(stats, position.item, { snapshotTime: current.markets[destination].snapshot });
        if (assessment.conservativePrice == null || assessment.suspicious || assessment.conservativePrice < position.sellPrice) continue;
        const quantity = Math.min(position.remaining, demand.get(position.itemId));
        if (!(quantity > EPS)) continue;
        demand.set(position.itemId, demand.get(position.itemId) - quantity);
        const beforeRemaining = position.remaining;
        const full = beforeRemaining - quantity < EPS;
        const cost = full ? position.costRemaining : position.originalCost * quantity / position.originalQuantity;
        const cumulativeSold = position.originalQuantity - beforeRemaining + quantity;
        const refund = full ? position.depositRemaining : Math.max(0,
          Math.floor(position.originalDeposit * cumulativeSold / position.originalQuantity) - position.depositAssigned);
        position.depositAssigned += refund;
        position.depositRemaining -= refund;
        position.costRemaining -= cost;
        position.remaining = full ? 0 : beforeRemaining - quantity;
        const gross = Math.floor(position.sellPrice * quantity + EPS);
        const fee = Math.floor(gross * position.fee);
        const net = gross - fee;
        realized += net - cost;
        totals.grossSalesCopper += gross; totals.feesCopper += fee; totals.unitsSold += quantity;
        pending.push({ due: hour + options.waitHours, proceeds: net + refund, deposit: refund,
          position, quantity });
        log('sale', hour, position, quantity, 0, { grossCopper: gross, feeCopper: fee,
          depositCopper: refund, proceedsCopper: net, settlesHour: hour + options.waitHours,
          note: options.mode === 'expected' ? 'Expected sale; cash remains locked until settlement.' : 'Hypothetical seeded sale; cash remains locked until settlement.' });
      }
      for (const position of positions.filter(position => alive(position) && position.status === 'listed' && position.expiresHour <= hour)) {
        const lost = position.depositRemaining;
        position.depositRemaining = 0; position.status = 'expired';
        totals.depositLostCopper += lost; realized -= lost;
        log('expire', hour, position, position.remaining, 0, { depositLostCopper: lost,
          note: 'Unsold stock remains in inventory; its remaining deposit was lost.' });
      }
      previousDemandStamp = current.markets[destination].snapshot;
    }

    if (hour < hours && totals.tradesOpened < options.maxTrades) {
      const candidates = sortRows(filterRows(opportunities(current, options, time), {
        ...options, hideQuiet: true, hideSuspicious: true,
      }), 'score', -1);
      for (const trade of candidates) {
        if (totals.tradesOpened >= options.maxTrades) { hitTradeLimit = true; break; }
        const held = positions.filter(position => position.itemId === trade.id && alive(position)).reduce((sum, position) => sum + position.remaining, 0);
        const daily = trade.estimatedSalesPerDay;
        if (!(daily > 0) || !(trade.sell.flowHours >= 18)) continue;
        const depth = Math.floor(Math.min(trade.buy.listed, trade.buy.depth5 ?? 1));
        if (trade.buy.depth5 == null) missingDepth = true;
        if (!(depth > 0)) continue;
        const key = `${source}/${trade.id}`;
        let budget = budgets.get(key);
        if (!budget) {
          budget = { available: depth, lastStock: trade.buy.listed, stamp: trade.buySnapshot };
          budgets.set(key, budget);
        } else if (trade.buySnapshot !== budget.stamp) {
          // Replenish only the observed positive stock increase, never the full
          // stock again merely because a new timestamp arrived.
          budget.available += Math.max(0, trade.buy.listed - budget.lastStock);
          budget.available = Math.min(budget.available, depth);
          budget.lastStock = trade.buy.listed; budget.stamp = trade.buySnapshot;
        }
        const depositOne = estimateDeposit(trade, destination, 1, {
          durationHours: options.listingDurationHours, depositRate: options.depositRate,
        });
        if (depositOne === null) { skippedUnknownDeposit = true; continue; }
        // No full order book in a summary: bound quantity by depth5 and price
        // every acquired unit at that band's upper edge rather than the ask.
        const quotedUnit = Math.ceil(trade.buyPrice * (trade.buy.depth5 > 0 ? 1.05 : 1));
        const allInUnit = quotedUnit + options.costCopper;
        const fee = options.fee ?? current.markets[destination].fee;
        const netUnit = trade.sellPrice - Math.floor(trade.sellPrice * fee) - allInUnit;
        if (netUnit < options.minProfitCopper || netUnit / allInUnit * 100 < options.minRoi) continue;
        const capitalLimit = Math.min(cash, options.startingCopper * options.maxCapitalFraction);
        // Avoid buying more stock than our share of demand can absorb before
        // expiry/end of the run. Existing listed stock shares that demand.
        const saleHours = Math.min(options.listingDurationHours, hours - hour);
        const expectedDemand = daily / 24 * options.marketShare * saleHours;
        const listed = positions.filter(p => p.itemId === trade.id && alive(p) && p.status === 'listed').reduce((n, p) => n + p.remaining, 0);
        const remainingDemand = Math.max(0, expectedDemand - listed);
        const caps = { inventory: Math.floor(options.maxPerItem - held), depth: Math.floor(budget.available),
          demand: remainingDemand >= 1 ? Math.floor(remainingDemand + EPS) : remainingDemand > EPS ? 1 : 0,
          capital: Math.floor(capitalLimit / Math.max(1, allInUnit + depositOne)) };
        let quantity = Math.min(...Object.values(caps));
        for (const [reason, cap] of Object.entries(caps)) if (cap === quantity) limits[reason]++;
        if (!(quantity > 0)) continue;
        const book = !useReplay ? input.books?.[key] : null;
        let purchase;
        let low = 1, high = quantity, best = 0;
        while (low <= high) {
          const candidate = Math.floor((low + high) / 2);
          const quote = book ? acquisitionCost(book, candidate) : { complete: true, costCopper: quotedUnit * candidate };
          const deposit = estimateDeposit(trade, destination, candidate, { durationHours: options.listingDurationHours, depositRate: options.depositRate });
          const perUnit = quote.costCopper / candidate + options.costCopper;
          const margin = trade.sellPrice - Math.floor(trade.sellPrice * fee) - perUnit;
          if (quote.complete && quote.costCopper + options.costCopper * candidate + deposit <= capitalLimit &&
              margin >= options.minProfitCopper && margin / perUnit * 100 >= options.minRoi) {
            best = candidate; purchase = quote; low = candidate + 1;
          } else high = candidate - 1;
        }
        quantity = best;
        if (!quantity || !purchase) continue;
        const deposit = estimateDeposit(trade, destination, quantity, { durationHours: options.listingDurationHours, depositRate: options.depositRate });
        const cost = purchase.costCopper + options.costCopper * quantity;
        const expectedSold = Math.min(quantity, Math.max(0, expectedDemand - listed));
        const expectedMargin = expectedSold * (trade.sellPrice * (1 - fee) - cost / quantity);
        const expectedLostDeposit = deposit * (1 - expectedSold / quantity);
        if (expectedMargin <= expectedLostDeposit) { limits.depositRisk++; continue; }
        const actualUnitCost = cost / quantity;
        const actualNet = trade.sellPrice - Math.floor(trade.sellPrice * fee) - actualUnitCost;
        if (actualNet < options.minProfitCopper || actualNet / actualUnitCost * 100 < options.minRoi) continue;
        const position = { id: totals.tradesOpened + 1, itemId: trade.id, item: trade,
          originalQuantity: quantity, remaining: quantity, originalCost: cost, costRemaining: cost,
          originalDeposit: deposit, depositRemaining: deposit, depositAssigned: 0,
          buyPrice: purchase.costCopper / quantity, sellPrice: trade.sellPrice, fee,
          listedHour: hour, expiresHour: hour + options.listingDurationHours, status: 'listed' };
        cash -= cost;
        log('buy', hour, position, quantity, -cost, { unitPriceCopper: position.buyPrice,
          costCopper: cost, note: book ? 'Cost follows the supplied price-level book.' : 'Quantity capped to near-ask depth; cost uses a conservative price-band allowance.' });
        cash -= deposit;
        log('list', hour, position, quantity, -deposit, { depositCopper: deposit,
          expiresHour: position.expiresHour, note: 'Deposit reserved up front; refundable only for sold units.' });
        budget.available -= quantity;
        positions.push(position);
        totals.tradesOpened++; totals.unitsBought += quantity; totals.depositPaidCopper += deposit;
      }
    }
    curve.push(portfolio(hour));
  }

  if (skippedUnknownDeposit) warnings.push('Items with unknown vendor sell values were skipped because their deposits cannot be estimated safely.');
  if (missingDepth) warnings.push('Some historical observations lack recorded auction depth: those purchases are limited to one unit. Increasing the inventory cap cannot override unknown depth. New collections retain depth.');
  if (hitTradeLimit) warnings.push(`The ${options.maxTrades}-trade planning limit was reached; subsequent purchases were skipped.`);
  if (!totals.tradesOpened) warnings.push('No purchases met the capital, liquidity, margin, depth, and deposit requirements.');
  const final = portfolio(hours);
  Object.assign(totals, {
    cashCopper: cash, inventoryCostCopper: final.inventoryCostCopper,
    inventoryValueCopper: final.inventoryValueCopper, inventoryVendorCopper: final.inventoryVendorCopper,
    depositsHeldCopper: final.depositsHeldCopper, pendingProceedsCopper: final.pendingProceedsCopper,
    pendingDepositCopper: final.pendingDepositCopper, finalEquityCopper: final.equityCopper,
    vendorLiquidationEquityCopper: cash + final.inventoryVendorCopper + final.pendingProceedsCopper + final.pendingDepositCopper,
    vendorLiquidationProfitCopper: cash + final.inventoryVendorCopper + final.pendingProceedsCopper + final.pendingDepositCopper - options.startingCopper,
    realizedProfitCopper: money(realized), unrealizedProfitCopper: final.inventoryValueCopper - final.inventoryCostCopper,
    netProfitCopper: final.equityCopper - options.startingCopper,
    roiPercent: options.startingCopper ? (final.equityCopper - options.startingCopper) / options.startingCopper * 100 : 0,
    unitsBought: round(totals.unitsBought), unitsSold: round(totals.unitsSold), unsoldUnits: final.unsoldUnits,
  });
  const inventory = positions.filter(alive).map(position => ({
    positionId: position.id, itemId: position.itemId, name: position.item.name,
    quantity: round(position.remaining), costCopper: money(position.costRemaining),
    depositHeldCopper: position.depositRemaining, status: position.status,
    listedHour: position.listedHour, expiresHour: position.expiresHour, source, destination,
  }));
  return {
    schemaVersion: 1, mode: options.mode, dataMode, hours, requestedHours: options.hours,
    coverage: { observations: coverage.observations, spanHours: coverage.spanHours, continuousHours: coverage.continuousHours, excludedObservations: coverage.excludedObservations },
    startTime, endTime: startTime + hours * HOUR, totals, operations, equityCurve: curve, inventory, limits,
    assumptions: {
      route: options.route, marketShare: options.marketShare, maxPerItem: options.maxPerItem,
      maxCapitalFraction: options.maxCapitalFraction, listingDurationHours: options.listingDurationHours,
      waitHours: options.waitHours, auctionCut: options.fee ?? input.snapshot.markets[destination].fee,
      depositRatePerTwoHours: options.depositRate ?? (destination === 'neutral' ? 0.25 : 0.05),
      settlement: 'Sale proceeds and the refundable deposit remain unavailable for at least one hour after sale.',
      depth: 'Without a supplied book, buys are capped to depth within 5% and charged at that band’s upper edge; absent depth allows at most one unit.',
      stock: 'Frozen stock is never replenished; replay adds only observed positive stock increases.',
      sizing: 'Purchases respect unsold inventory, recorded depth, available capital and expected demand before expiry/end of run. Expected forfeited deposits must be covered by expected sale margin.',
      valuation: 'Unsold stock is valued no higher than acquisition cost; conservative current proceeds can mark it down. Pending mail is separate from spendable cash.',
      sales: 'Provider-inferred unit flow scaled by the chosen market share; cancellations and expiries are not proven sales.',
      vendorMetadata: 'Current vendor values are held constant; vendor availability is not assumed.',
      depositPostings: 'Non-commodities are listed individually. Known stack limits are honored; otherwise a commodity purchase is assumed to be one posting batch.',
      seed: options.mode === 'seeded' ? options.seed : null,
    }, warnings,
  };
}
