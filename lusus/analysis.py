"""Deterministic snapshot analysis. Monetary values are integer copper."""
from __future__ import annotations
import math
import statistics
import time
import re

MARKETS = ('alliance', 'horde', 'neutral')
ROUTES = {'alliance-neutral': ('alliance', 'neutral'), 'horde-neutral': ('horde', 'neutral'), 'neutral-alliance': ('neutral', 'alliance'), 'neutral-horde': ('neutral', 'horde')}


def decision_notes(trade):
    if trade is None: return 'No complete buy/sell quote is available. Profit and a buy limit cannot be established.'
    net = trade['netCopper']; depth = trade.get('nearAskUnits')
    margin = f"POSITIVE potential profit of {net}c/unit before expiry losses" if net > 0 else f"a non-profitable margin of {net}c/unit before expiry losses"
    ceiling = trade['maxBreakEvenBuyCopper']
    alternative = f'For example, a different purchase at {max(0, ceiling-1)}c would leave {ceiling-max(0, ceiling-1)}c before expiry losses, so this verdict applies ONLY to the quoted purchase price.'
    return f"Computed conclusion: purchase {trade['buyCopper']}c, resale target {trade['targetCopper']}c, cut {trade['ahCutCopper']}c, leaves {margin}. The maximum zero-margin PURCHASE price is {ceiling}c; purchases BELOW that ceiling improve profit, not losses. {alternative} Only {depth if depth is not None else 'an unknown number of'} units are verified within +5% of the minimum; {trade.get('totalListed')} total listed units do not establish an executable cheap fill. Unknown deposits, demand and competition require caution, not invented guaranteed losses. Decision category: {trade['assessment']}."


def explanation_text(text):
    """Price ceilings belong in the calculated UI field, never model prose.
    Raw generations remain in offline evaluation reports for honest comparison.
    """
    bounds = re.compile(r'break[ -]?even|zero[ -]?margin|purchase ceiling|maximum.{0,30}(?:buy|purchase)|(?:buy|purchase).{0,30}ceiling|below this price|above this price', re.I)
    lines, removed = [], 0
    for line in text.split('\n'):
        sentences = re.split(r'(?<=[.!?])\s+', line)
        kept = [sentence for sentence in sentences if not bounds.search(sentence)]
        removed += len(sentences)-len(kept)
        if kept or not line: lines.append(' '.join(kept))
    return '\n'.join(lines).strip(), removed


def number(value):
    return type(value) in (int, float) and math.isfinite(value) and value >= 0


def quote(snapshot, market, item_id):
    fields = snapshot.get('fields', [])
    row = next((r for r in snapshot.get('markets', {}).get(market, {}).get('rows', []) if r[0] == item_id), None)
    return dict(zip(fields, row[1:])) if row else {}


def history_summary(payload):
    """Summarize recorded hourly/daily prices without filling missing periods."""
    at = {field:i+1 for i,field in enumerate(payload.get('fields', []))}
    daily_at = {field:i+1 for i,field in enumerate(payload.get('dailyFields', []))}
    result = {}
    for name, market in payload.get('markets', {}).items():
        values = {row[0]:row[at['ask']] for row in market.get('points', []) if 'ask' in at and number(row[at['ask']])}
        hourly_days = {t//86400000 for t in values}
        for row in market.get('daily', []):
            if 'close' in daily_at and row[0]//86400000 not in hourly_days and number(row[daily_at['close']]): values[row[0]]=row[daily_at['close']]
        if values:
            ordered=sorted(values.items()); prices=list(values.values())
            result[name]={'firstObservedAt':ordered[0][0],'lastObservedAt':ordered[-1][0],'observations':len(prices),'firstAskCopper':ordered[0][1],'lastAskCopper':ordered[-1][1],'minAskCopper':min(prices),'medianAskCopper':statistics.median(prices),'maxAskCopper':max(prices),'note':'Observed hourly asks and older daily closes; gaps are unknown, not continuous coverage'}
    return result


def assess(snapshot, item_id, route='neutral-alliance', other_copper=0, now=None, fee_override=None, pricing_mode='conservative', resale_fraction=1):
    if route not in ROUTES: raise ValueError('Unknown trading route')
    source, destination = ROUTES[route]
    buy, sell = quote(snapshot, source, item_id), quote(snapshot, destination, item_id)
    buy_price, ask = buy.get('ask'), sell.get('ask')
    if not number(buy_price) or buy_price <= 0 or not number(ask) or ask <= 0: return None
    now = now or int(time.time() * 1000)
    house = snapshot['markets'][destination]
    history = house.get('historyStats', {}).get(str(item_id), {})
    references = []
    if number(sell.get('lastSoldP')) and sell['lastSoldP'] > 0 and number(sell.get('lastSoldT')) and 0 <= house['snapshot'] - sell['lastSoldT'] <= 72 * 3600000: references.append(sell['lastSoldP'])
    if history.get('priceSamples', 0) >= 6 and number(history.get('historyMedian')) and history['historyMedian'] > 0: references.append(history['historyMedian'])
    conservative = min(ask, int(statistics.median(references))) if references else ask
    target = math.floor(ask * resale_fraction) if pricing_mode == 'joker' else conservative
    fee = fee_override if fee_override is not None else house.get('fee', .15 if destination == 'neutral' else .05)
    cut = math.floor(target * fee)
    demand = history.get('salesPerDay') if history.get('salesCoverageHours', 0) >= 18 else sell.get('vol24')
    depth = buy.get('depth5') if number(buy.get('depth5')) else None
    spike = bool(references and ask > statistics.median(references) * 3)
    stale = any(now - snapshot['markets'][name]['snapshot'] > snapshot.get('staleAfterHours', 3) * 3600000 for name in (source, destination))
    flags = (['inflated ask'] if spike else []) + (['limited price evidence'] if not references else []) + (['stale market'] if stale else []) + (['unknown daily demand'] if not number(demand) else []) + (['cheap depth unverified'] if depth is None else [])
    if pricing_mode == 'joker': flags.append('Joker resale assumption; current ask is not a verified sale')
    if number(demand) and demand < 10: flags.append('Estimated daily demand below 10 units; limited turnover')
    profit = target - cut - buy_price - other_copper
    meta = snapshot.get('items', {}).get(str(item_id), {})
    vendor = meta.get('vendorCopper')
    deposit = max(1, math.floor(vendor * (.25 if destination == 'neutral' else .05))) if number(vendor) else None
    return {'itemId': item_id, 'name': meta.get('name', f'Item #{item_id}'), 'route': route, 'buyCopper': buy_price, 'currentAskCopper': ask, 'targetCopper': target, 'conservativeTargetCopper': conservative, 'pricingMode': pricing_mode, 'ahCutCopper': cut, 'netCopper': profit, 'maxBreakEvenBuyCopper': target - cut - other_copper, 'nearAskUnits': depth, 'nearAskBandPercent': 5, 'totalListed': buy.get('listed'), 'estimatedUnitsPerDay': demand, 'vendorCopper': vendor, 'singleUnitTwoHourDepositCopper': deposit, 'depositAssumption': 'Dashboard 2h single-unit reserve: 5% vendor value on faction, 25% neutral, minimum 1c; refundable on sale, lost on expiry; stack rounding differs', 'flags': flags, 'buySnapshot': snapshot['markets'][source]['snapshot'], 'sellSnapshot': house['snapshot'], 'assessment': 'Pass' if profit <= 0 else 'Watch' if flags else 'Candidate'}


def shortlist(snapshot, route='neutral-alliance', limit=12, other_copper=0, fee_override=None, pricing_mode='conservative', resale_fraction=1):
    # Scan the whole snapshot once, then rank in-memory maps instead of repeatedly
    # searching every market for every item.
    source, destination = ROUTES[route]
    relevant = set(r[0] for r in snapshot['markets'][source]['rows']) & set(r[0] for r in snapshot['markets'][destination]['rows'])
    positions = {name: {row[0]: row for row in snapshot['markets'][name]['rows']} for name in (source, destination)}
    rows = []
    for item_id in relevant:
        compact = {**snapshot, 'markets': {name: {**snapshot['markets'][name], 'rows': [positions[name][item_id]]} for name in (source, destination)}}
        result = assess(compact, item_id, route, other_copper, fee_override=fee_override, pricing_mode=pricing_mode, resale_fraction=resale_fraction)
        if result and result['netCopper'] > 0 and number(result['estimatedUnitsPerDay']) and result['estimatedUnitsPerDay'] > 0:
            rows.append(result)
    rows.sort(key=lambda row: (bool(row['flags']), -(row['netCopper'] * min(row['nearAskUnits'] or 1, row['estimatedUnitsPerDay'] * .05, 20))))
    return rows[:limit]
