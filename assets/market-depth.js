const finite = value => typeof value === 'number' && Number.isFinite(value);

export function validPriceBook(book) {
  return Array.isArray(book) && book.every(level => Array.isArray(level) && finite(level[0]) && level[0] > 0 && Number.isInteger(level[1]) && level[1] >= 0) && new Set(book.map(level => level[0])).size === book.length;
}

export function neutralGap(markets, faction) {
  const neutral = markets?.neutral?.ask, other = markets?.[faction]?.ask;
  return finite(neutral) && neutral > 0 && finite(other) && other > 0 ? (neutral / other - 1) * 100 : null;
}

export function sortNeutralGaps(rows, faction, direction = 1) {
  return [...rows].sort((a, b) => {
    const av = neutralGap(a.markets, faction), bv = neutralGap(b.markets, faction);
    if (av == null || bv == null) return av == null ? bv == null ? a.id - b.id : 1 : -1;
    return (av - bv) * direction || a.id - b.id;
  });
}

export function matchesNeutralGap(markets, { direction = 'any', faction = 'both', minimum = 10 } = {}) {
  if (direction === 'any') return true;
  const factions = faction === 'both' ? ['alliance', 'horde'] : [faction];
  return factions.every(name => {
    const gap = neutralGap(markets, name);
    return gap != null && (direction === 'cheaper' ? gap < 0 && -gap + 1e-9 >= minimum : gap > 0 && gap + 1e-9 >= minimum);
  });
}

// A summary gives an exact +5% count, not an order book. Other bands retain
// honest bounds until a matching book proves how many units meet the limit.
export function nearPriceDepth(stats, { percent = 5, detail = null, snapshotTime = null } = {}) {
  const ask = stats?.ask, total = stats?.listed;
  if (!finite(ask) || ask <= 0 || !finite(percent) || percent < 0 || percent > 1000) return { units: null, exact: false, total: finite(total) ? total : null, cap: null, source: 'unknown' };
  const cap = Math.floor(ask * (1 + percent / 100) + Number.EPSILON * ask * 16);
  const validTotal = Number.isInteger(total) && total >= 0 ? total : null;
  const summary = Number.isInteger(stats.depth5) && stats.depth5 >= 0 && (validTotal == null || stats.depth5 <= validTotal) ? stats.depth5 : null;
  if (summary != null && (percent === 5 || summary === validTotal && percent >= 5)) return { units: summary, exact: true, total: validTotal, cap, source: 'summary' };
  const matchingBook = validPriceBook(detail?.book) && Number.isFinite(snapshotTime) && detail.bookT === snapshotTime;
  if (matchingBook) {
    const levels = detail.book.filter(level => Array.isArray(level) && finite(level[0]) && level[0] > 0 && Number.isInteger(level[1]) && level[1] >= 0).sort((a, b) => a[0] - b[0]);
    // A different minimum or an incomplete malformed book cannot verify this quote.
    if (levels.length && levels[0][0] === ask && levels.length === detail.book.length) {
      const covered = levels.reduce((sum, [, units]) => sum + units, 0);
      const units = levels.reduce((sum, [price, count]) => sum + (price <= cap ? count : 0), 0);
      const exact = levels.at(-1)[0] > cap || (detail.bookMore === 0 && validTotal == null) || covered === validTotal;
      if ((validTotal == null || covered <= validTotal) && !(percent >= 5 && summary != null && exact && units < summary)) return { units: !exact && percent >= 5 ? Math.max(units, summary ?? 0) : units, exact, total: validTotal, cap, source: 'book' };
    }
  }
  if (percent > 5 && summary != null) return { units: summary, exact: false, total: validTotal, cap, source: 'summary' };
  // Even 0 is a bound, never proof that nothing is available at the minimum.
  return { units: null, exact: false, total: validTotal, cap, source: 'unknown' };
}

export function meetsNearMinimum(row, { minimum = 0, scope = 'neutral', route = ['alliance', 'neutral'], keepUnchecked = true } = {}, depthFor) {
  if (!(minimum > 0)) return true;
  const markets = scope === 'buy' ? [route[0]] : scope === 'both' ? route : [scope];
  return markets.every(name => {
    const depth = depthFor(row.id, name);
    if (depth?.units != null && depth.units >= minimum) return true;
    if (depth?.exact || depth?.total != null && depth.total < minimum) return false;
    return keepUnchecked;
  });
}
