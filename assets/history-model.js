const HOUR = 3600000, DAY = 24 * HOUR;
const MARKETS = ['alliance', 'horde', 'neutral'];

// Keep source timestamps and missing hours; larger intervals show the last
// observed price in each UTC bucket, never an invented average or sale price.
export function priceHistory({ collected, details = {}, snapshot, itemId, hours = 24, intervalHours = 1, now = Date.now() } = {}) {
  const cutoff = now - hours * HOUR, interval = intervalHours * HOUR;
  const series = {};
  let dailyCount = 0;
  for (const name of MARKETS) {
    const points = new Map(), daily = new Map(), provider = details[name];
    const add = (target, t, ask, dailyPoint = false) => {
      if (Number.isFinite(t) && t >= cutoff && t <= now && Number.isFinite(ask) && ask >= 0) {
        target.set(t, { t, ask, ...(dailyPoint ? { daily: true } : {}) });
      }
    };
    for (const [i, t] of (provider?.series?.t || []).entries()) add(points, t, provider.series.ask?.[i]);
    const providerFields = Object.fromEntries((provider?.daily?.f || []).map((field, i) => [field, i]));
    for (const row of provider?.daily?.rows || []) add(daily, row[providerFields.d] + DAY - 1, row[providerFields.close], true);
    const own = collected?.markets?.[name], askAt = collected?.fields?.indexOf('ask') ?? -1;
    if (askAt >= 0) for (const row of own?.points || []) add(points, row[0], row[askAt + 1]);
    const closeAt = collected?.dailyFields?.indexOf('close') ?? -1;
    // Collected daily rows already carry the last actual observation time.
    if (closeAt >= 0) for (const row of own?.daily || []) add(daily, row[0], row[closeAt + 1], true);
    const market = snapshot?.markets?.[name], row = market?.rows?.find(row => row[0] === itemId);
    const snapshotAskAt = snapshot?.fields?.indexOf('ask') ?? -1;
    if (row && snapshotAskAt >= 0 && !points.has(market.snapshot)) add(points, market.snapshot, row[snapshotAskAt + 1]);
    const hourlyDays = new Set([...points.keys()].map(t => Math.floor(t / DAY)));
    for (const [t, point] of daily) if (!hourlyDays.has(Math.floor(t / DAY))) points.set(t, point);
    const buckets = new Map();
    for (const point of [...points.values()].sort((a, b) => a.t - b.t)) buckets.set(Math.floor(point.t / interval), point);
    series[name] = [...buckets.values()];
    dailyCount += series[name].filter(point => point.daily).length;
  }
  return { series, dailyCount, count: Object.values(series).reduce((count, points) => count + points.length, 0) };
}

// Rates are never summed across snapshots. An hourly sold count cannot establish
// daily demand; older daily summaries require >=18 distinct observed hours.
export function salesHistory({ collected, details = {}, snapshot, itemId, hours = 24, intervalHours = 1, now = Date.now() } = {}) {
  const cutoff = now - hours * HOUR, interval = intervalHours * HOUR, series = {};
  let dailyCount = 0;
  for (const name of MARKETS) {
    const points = new Map(), daily = new Map(), provider = details[name];
    const add = (target, t, sales, coverage = null, dailyPoint = false) => {
      if (Number.isFinite(t) && t >= cutoff && t <= now && Number.isFinite(sales) && sales >= 0) target.set(t, { t, sales, ...(Number.isFinite(coverage) ? { coverage } : {}), ...(dailyPoint ? { daily: true } : {}) });
    };
    for (const [i, t] of (provider?.series?.t || []).entries()) add(points, t, provider.series.vol24?.[i], provider.series.flowHours?.[i]);
    const fields = Object.fromEntries((provider?.daily?.f || []).map((field, i) => [field, i]));
    for (const row of provider?.daily?.rows || []) {
      const coverage = row[fields.hours], volume = row[fields.vol];
      if (Number.isFinite(volume) && volume >= 0 && coverage >= 18 && coverage <= 24) add(daily, row[fields.d] + DAY - 1, volume * 24 / coverage, coverage, true);
    }
    const own = collected?.markets?.[name], at = Object.fromEntries((collected?.fields || []).map((field, i) => [field, i + 1]));
    for (const row of own?.points || []) add(points, row[0], row[at.vol24], row[at.flowHours]);
    const dailyAt = Object.fromEntries((collected?.dailyFields || []).map((field, i) => [field, i + 1]));
    for (const row of own?.daily || []) {
      const coverage = row[dailyAt.salesCoverageHours], volume = row[dailyAt.soldUnits];
      if (Number.isFinite(volume) && volume >= 0 && coverage >= 18 && coverage <= 24) add(daily, row[0], volume * 24 / coverage, coverage, true);
    }
    const market = snapshot?.markets?.[name], row = market?.rows?.find(row => row[0] === itemId);
    const snapshotAt = Object.fromEntries((snapshot?.fields || []).map((field, i) => [field, i + 1]));
    if (row && !points.has(market.snapshot)) add(points, market.snapshot, row[snapshotAt.vol24], row[snapshotAt.flowHours]);
    const hourlyDays = new Set([...points.keys()].map(t => Math.floor(t / DAY)));
    for (const [t, point] of daily) if (!hourlyDays.has(Math.floor(t / DAY))) points.set(t, point);
    const buckets = new Map();
    for (const point of [...points.values()].sort((a, b) => a.t - b.t)) buckets.set(Math.floor(point.t / interval), point);
    series[name] = [...buckets.values()]; dailyCount += series[name].filter(point => point.daily).length;
  }
  return { series, dailyCount, count: Object.values(series).reduce((count, points) => count + points.length, 0) };
}
