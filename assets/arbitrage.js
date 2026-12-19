import { ROUTES, MARKET_NAMES, getMarketIndex, marketItems, opportunities, filterRows, sortRows, assessPrice, acquisitionCost, salesPerDay, rowsToCsv, csvCell } from './arbitrage-model.js?v=20261220-commerce1';
import { moneyNode, moneyText, itemIcon, formatCount, formatEstimate, formatTime } from './ui-money.js?v=20261220-commerce1';
import { drawHistory, drawEquity, MARKET_LABELS } from './charts.js?v=20261220-commerce1';
import { loadItemTabs, saveItemTabs, savedRuns, saveRun, deleteRun } from './workspace-storage.js?v=20261220-commerce1';
import { priceHistory, salesHistory } from './history-model.js?v=20261220-commerce1';
import { neutralGap, matchesNeutralGap, nearPriceDepth, meetsNearMinimum, sortNeutralGaps, validPriceBook } from './market-depth.js?v=20261220-commerce1';

const $ = id => document.getElementById(id);
const HOUR = 3600000;
let snapshot, index, catalog = {}, searchIndex = [], view = 'opportunities', selectedItem = null;
let itemTabs = loadItemTabs(), page = 0, sort = 'score', direction = -1, marketSort = 'name', marketDirection = 1;
let filtered = [], loading = false, loadedAt = 0, lastEtag = '', lastPayloadVersion = '', lastRendered = '', renderVersion = 0;
let searchTimer, searchSelection = -1, searchMatches = [], searchQuery = '', currentHistory, currentDetails = {}, itemRequest = 0;
let simulationWorker, simulationRequest = 0, currentRun = null, runRecords = [], ledgerLimit = 200;
const baseCache = new Map(), sortedCache = new Map(), detailCache = new Map(), historyCache = new Map();
const inlineHistories = new Map();
const books = new Map(), nearDepthCache = new Map();
let bookRevision = 0, bookRenderTimer, depthFilterTimer;
let historyForSimulation, historyForSimulationVersion;
let itemTabSignature = '';
let resizeTimer, pricingMode = 'conservative', checkingPublication = false, publishedRevision = '', pageCheckedAt = 0;
let researchLoader, researchPanel;
let commerceLoader, commercePanel;
const researchRequests = new Map();

function create(tag, className, text) { const node = document.createElement(tag); if (className) node.className = className; if (text != null) node.textContent = text; return node; }
function cell(row, value, className = '') { const node = create('td', className); if (value instanceof Node) node.append(value); else node.textContent = value ?? '—'; row.append(node); return node; }
const active = () => $('panel-arbitrage').classList.contains('active') && !document.hidden;
const field = id => Math.max(0, Number($(id).value) || 0);
const pageSize = () => Number($('arb-page-size').value) || 50;
function item(id) { const row = index?.items.get(Number(id)); return { id: Number(id), name: `Item #${id}`, category: 'Other', ...row, ...(catalog[id] || {}), markets: row?.markets || {} }; }
function localDataUrl(value, fallback) { return typeof value === 'string' && /^data\/[a-zA-Z0-9_./-]+$/.test(value) && !value.includes('..') ? value : fallback; }

function options() {
  return { pricingMode, jokerSellFraction: Math.min(100, Math.max(1, field('arb-joker-target'))) / 100, route: $('arb-route').value, fee: Math.min(.99, field('arb-fee') / 100), costCopper: Math.round(field('arb-cost') * 10000),
    search: $('arb-search').value, minProfitCopper: Math.round(field('arb-profit') * 10000), minSellCopper: Math.round(field('arb-sell-value') * 10000), minRoi: field('arb-roi'),
    minBuyOrders: field('arb-buy-orders'), minSellOrders: field('arb-sell-orders'), minVolume: field('arb-volume'),
    hideQuiet: $('arb-quiet').checked, hideSuspicious: $('arb-hide-suspicious').checked,
    maxSupplyDays: field('arb-max-supply'), minConfidence: $('arb-confidence').value,
    depthPercent: Math.min(1000, field('arb-depth-percent')), depthMinimum: field('arb-depth-min'), depthScope: $('arb-depth-scope').value, keepUnchecked: $('arb-depth-unchecked').checked,
    gapDirection: $('arb-gap-direction').value, gapFaction: $('arb-gap-faction').value, gapMinimum: field('arb-gap-min') };
}

function itemLink(row, { small = false } = {}) {
  const meta = item(row.id), link = create('a', 'arb-item-link'); link.href = `#arbitrage/item/${row.id}`; link.dataset.itemId = row.id;
  if (meta.quality) link.classList.add(`arb-quality-${meta.quality.toLowerCase()}`);
  link.append(itemIcon(meta, small ? 22 : 28));
  const name = create('span', '', row.name || meta.name); name.append(create('small', '', `${meta.category} · #${row.id}`)); link.append(name);
  return link;
}

function researchButton(id = null) {
  const button = create('button', 'arb-research-button'); button.type = 'button';
  if (id) button.dataset.researchId = id;
  button.setAttribute('aria-label', id ? `Research ${item(id).name} with Lusus` : 'Ask Lusus for market advice');
  button.title = id ? 'Ask Lusus about this item' : 'Lusus · market advice';
  const logo = create('img'); logo.src = 'assets/lusus-mark.svg'; logo.width = 18; logo.height = 18; logo.alt = ''; logo.loading = 'lazy'; button.append(logo);
  button.addEventListener('click', () => openItemResearch(id, button)); return button;
}

function researchContext(id, collected = null) {
  const route = ROUTES[$('arb-route').value];
  if (id === 0) {
    const rows = baseOpportunities(options()).rows.filter(row => row.profit > 0).sort((a,b)=>b.score-a.score).slice(0,12);
    return { item: { id: 0, name: 'Market advice' }, route, markets: {}, sourceTimes: Object.fromEntries(MARKET_NAMES.map(name=>[name,snapshot.markets[name].snapshot])), costs: { fee: Math.min(.99, field('arb-fee')/100), otherCopper: Math.round(field('arb-cost')*10000), pricingMode, resalePercent: Math.min(100, Math.max(1, field('arb-joker-target'))) },
      summary: `Browser snapshot: ${snapshot.fetchedAt}; ${index.items.size} items. Market source timestamps: ${JSON.stringify(Object.fromEntries(MARKET_NAMES.map(name=>[name,new Date(snapshot.markets[name].snapshot).toISOString()]))) }\nRoute candidates (not verified sales): ${JSON.stringify(rows.map(row=>({id:row.id,name:row.name,buyCopper:row.buyPrice,targetCopper:row.sellPrice,netCopper:row.profit,unitsPerDay:row.estimatedSalesPerDay,buyOrders:row.buyOrders,sellOrders:row.sellOrders,confidence:row.confidence,suspicious:row.suspicious})))}` };
  }
  const meta = item(id), cutoff = Date.now() - 24 * HOUR;
  const history = {}, askAt = collected?.fields?.indexOf('ask') ?? -1;
  for (const name of MARKET_NAMES) history[name] = askAt < 0 ? [] : (collected.markets?.[name]?.points || []).filter(point => point[0] >= cutoff && point[0] <= Date.now()).map(point => [point[0], point[askAt + 1]]);
  return { item: { id, name: meta.name, category: meta.category, vendorCopper: meta.vendorCopper, vendorBuyCopper: meta.vendorBuyCopper }, route,
    costs: { fee: Math.min(.99, field('arb-fee') / 100), otherCopper: Math.round(field('arb-cost') * 10000), pricingMode, resalePercent: pricingMode === 'joker' ? Math.min(100, Math.max(1, field('arb-joker-target'))) : null }, history,
    markets: Object.fromEntries(MARKET_NAMES.map(name => {
      const stats = meta.markets[name], depth = depthFor(id, name), book = books.get(bookKey(id, name))?.data;
      return [name, { snapshot: snapshot.markets[name].snapshot, ask: stats?.ask, reference: assessPrice(stats, meta, { snapshotTime: snapshot.markets[name].snapshot }).conservativePrice,
        orders: stats?.listings, stock: stats?.listed, sales: salesPerDay(stats), depth: { ...depth, percent: Math.min(1000, field('arb-depth-percent')) },
        levels: book?.book?.map(([price, units]) => [price, units]), moreLevels: book?.bookMore > 0 || book?.book?.length > 6,
        url: `https://auctionhouse.tk.gg/m/${snapshot.markets[name].key}/${id}` }];
    })) };
}

async function refreshResearchContext(id) {
  if (id === 0) { researchPanel.update(researchContext(0)); return; }
  const request = (researchRequests.get(id) || 0) + 1, version = snapshot.fingerprint;
  researchRequests.set(id, request); let own = null;
  const valid = () => researchRequests.get(id) === request && version === snapshot.fingerprint;
  const collected = getCollectedHistory(id).then(data => { own = data; if (valid()) researchPanel.update(researchContext(id, own), true); });
  await Promise.allSettled([collected, ...MARKET_NAMES.map(name => getDetail(name, id, 24))]);
  if (valid()) researchPanel.update(researchContext(id, own));
}

function syncResearchSelection() {
  if (!researchPanel?.isOpen || researchPanel.selectedItemId == null) return;
  const id = researchPanel.selectedItemId; researchPanel.update(researchContext(id), true); refreshResearchContext(id);
}

async function openItemResearch(id = null, trigger = null) {
  if (!snapshot) return;
  try {
    researchLoader ||= import('./item-research.js?v=20261220-commerce1');
    const module = await researchLoader;
    researchPanel ||= module.createResearchPanel({ onLayout: () => window.dispatchEvent(new Event('resize')), onItemSelect: syncResearchSelection, onRouteSelect: route=>{ $('arb-route').value=route;$('arb-route').dispatchEvent(new Event('change')); } });
    const selected = id ?? 0;
    researchPanel.open(researchContext(selected), trigger);
    refreshResearchContext(selected);
  } catch { researchLoader = null; $('arb-status').textContent = 'Unable to load item research. Please try again.'; }
}

function bookKey(id, name, stamp = snapshot.markets[name].snapshot) { return `${snapshot.markets[name].key}/${stamp}/${id}`; }
function depthFor(id, name) {
  const percent = Math.min(1000, field('arb-depth-percent')), key = `${name}/${id}/${percent}`;
  if (!nearDepthCache.has(key)) nearDepthCache.set(key, nearPriceDepth(index.items.get(id)?.markets[name], { percent, detail: books.get(bookKey(id, name))?.data, snapshotTime: snapshot.markets[name].snapshot }));
  return nearDepthCache.get(key);
}
function rememberBook(id, name, stamp, data) {
  if (!validPriceBook(data.book) || data.bookT !== stamp) return;
  const key = bookKey(id, name, stamp), signature = JSON.stringify([data.book, data.bookMore]);
  if (books.get(key)?.signature === signature) return;
  if (books.size >= 180) books.delete(books.keys().next().value);
  books.set(key, { data, signature });
  if (snapshot.markets[name].snapshot !== stamp) return;
  bookRevision++; nearDepthCache.clear();
  clearTimeout(bookRenderTimer); bookRenderTimer = setTimeout(() => { lastRendered = ''; renderTables(); }, 30);
}
function nearCount(id, name) {
  const depth = depthFor(id, name), percent = Math.min(1000, field('arb-depth-percent'));
  const button = create('button', 'arb-near-count'); button.type = 'button'; button.dataset.depthItem = id; button.dataset.depthMarket = name;
  button.dataset.exact = String(depth.exact); button.dataset.units = depth.units ?? '';
  button.textContent = depth.units == null ? 'Check depth' : `${depth.exact ? '' : '≥'}${formatCount(depth.units)} within +${formatEstimate(percent)}%`;
  if (depth.exact && depth.total > 0 && depth.units / depth.total < .1) { button.classList.add('arb-depth-thin'); button.append(create('span', '', ' · thin')); }
  button.title = `${MARKET_LABELS[name]}: ${depth.exact ? 'Count' : 'Confirmed minimum'} up to ${moneyText(depth.cap)} per unit. ${formatCount(depth.total)} total units listed, not sales. Click to check the order book.${depth.exact ? '' : ' The full selected band is not verified yet.'}`;
  button.setAttribute('aria-label', `Check price depth for ${item(id).name} in ${MARKET_LABELS[name]}`);
  button.addEventListener('click', () => {
    const key = `${view}/${id}`, opened = inlineHistories.get(key);
    if (opened) opened.panel.scrollIntoView({ block: 'nearest' });
    else (view === 'market' ? $('arb-market-rows') : $('arb-rows')).querySelector(`[data-inline-history="${id}"]`)?.click();
  });
  return button;
}
function gapBadges(markets) {
  const host = create('div', 'arb-gap-badges'), threshold = field('arb-gap-min');
  for (const [name, label] of [['alliance', 'A'], ['horde', 'H']]) {
    const gap = neutralGap(markets, name), significant = gap != null && Math.abs(gap) + 1e-9 >= threshold;
    const badge = create('span', gap == null || !significant ? 'arb-gap-similar' : gap < 0 ? 'arb-gap-cheaper' : gap > 0 ? 'arb-gap-higher' : 'arb-gap-similar', gap == null ? `${label} —` : `${label} ${gap < 0 ? '↓' : gap > 0 ? '↑' : '='}${formatEstimate(Math.abs(gap))}%`);
    badge.title = gap == null ? `No comparable ${MARKET_LABELS[name]} price` : `Blackwater is ${formatEstimate(Math.abs(gap))}% ${gap < 0 ? 'cheaper' : gap > 0 ? 'more expensive' : 'different'} than ${MARKET_LABELS[name]}, before fees. These compare minimum asks; inspect available depth.`;
    host.append(badge);
  }
  return host;
}

function renderInlineDepth(state) {
  state.depth.replaceChildren();
  for (const name of MARKET_NAMES) {
    const stats = index.items.get(state.id)?.markets[name], band = depthFor(state.id, name), data = books.get(bookKey(state.id, name))?.data;
    const card = create('div', `arb-inline-depth-card market-${name}`);
    const title = create('strong', '', MARKET_LABELS[name]); card.append(title, moneyNode(stats?.ask));
    const near = create('p', '', `${band.units == null ? 'Unknown' : `${band.exact ? '' : '≥'}${formatCount(band.units)}`} units up to `); near.append(moneyNode(band.cap));
    card.append(near, create('small', '', `${formatCount(band.total)} total listed · ${band.source === 'book' ? band.exact ? 'Checked book' : 'Partial book' : band.exact ? '5% snapshot count' : 'Band not fully checked'}`));
    if (data) {
      const levels = create('details'), summary = create('summary', '', 'Price levels'), list = create('div', 'arb-book-levels');
      levels.addEventListener('toggle', () => {
        if (!levels.open || list.childElementCount) return;
        for (const [price, units] of data.book) { const line = create('div'); line.append(moneyNode(price), create('span', '', `${formatCount(units)} units`)); list.append(line); }
      });
      levels.append(summary, list);
      if (data.bookMore > 0) levels.append(create('small', '', `${formatCount(data.bookMore)} further levels omitted by the provider.`));
      card.append(levels);
    }
    state.depth.append(card);
  }
}

function itemNameWithChart(value) {
  const host = create('div', 'arb-item-name'), button = create('button', 'arb-chart-toggle');
  const chartKey = value.chartKey || value.id, key = `${view}/${chartKey}`, state = inlineHistories.get(key);
  button.type = 'button'; button.dataset.inlineHistory = value.id;
  button.setAttribute('aria-expanded', String(Boolean(state)));
  button.setAttribute('aria-controls', `arb-inline-${view}-${chartKey}`);
  button.setAttribute('aria-label', `Price history for ${value.name}`); button.title = 'Expand price history';
  button.textContent = state ? '▴' : '▾';
  if (state) state.button = button;
  button.addEventListener('click', () => {
    const opened = inlineHistories.get(key);
    if (opened) { closeInlineHistory(opened); return; }
    const state = createInlineHistory(value.id, key, button);
    inlineHistories.set(key, state); button.closest('tr').after(state.row);
    button.setAttribute('aria-expanded', 'true'); button.textContent = '▴'; loadInlineHistory(state);
  });
  host.append(itemLink(value), button, researchButton(value.id)); return host;
}

function closeInlineHistory(state) {
  state.request++; inlineHistories.delete(state.key); state.row.remove();
  state.button.setAttribute('aria-expanded', 'false'); state.button.textContent = '▾';
}

function createInlineHistory(id, key, button) {
  const row = create('tr', 'arb-inline-history-row'), container = cell(row, ''), panel = create('section', 'arb-inline-history');
  container.colSpan = ({market:11,vendor:6,profession:5})[view] || 10; panel.id = `arb-inline-${key.replace('/', '-')}`;
  const heading = create('div', 'arb-inline-heading'), title = create('h4', '', `${item(id).name} · price history`);
  title.id = `${panel.id}-title`; panel.setAttribute('aria-labelledby', title.id);
  const controls = create('div', 'arb-chart-controls');
  const select = (caption, values, selected, name) => {
    const label = create('label', '', caption), input = create('select'); input.dataset.inlineControl = name;
    for (const [value, text] of values) { const option = create('option', '', text); option.value = value; input.append(option); }
    input.value = selected; label.append(input); controls.append(label); return input;
  };
  const range = select('Range', [[24, '24 hours'], [72, '3 days'], [168, '7 days'], [720, '30 days']], 24, 'range');
  const week = create('button', 'arb-button', '7 days'); week.type = 'button'; week.dataset.inlineDays = '168'; week.title = 'Show the last 7 days';
  const interval = select('Interval', [[1, 'Hourly'], [6, '6-hour close'], [24, 'Daily close']], 1, 'interval');
  const retry = create('button', 'arb-text-button', 'Retry history'); retry.type = 'button'; retry.hidden = true;
  const close = create('button', 'arb-text-button', 'Close chart'); close.type = 'button';
  controls.append(week, researchButton(id), retry, close); heading.append(title, controls);
  const depth = create('div', 'arb-inline-depth'), chart = create('div', 'arb-chart'), status = create('p', 'arb-muted'); status.setAttribute('role', 'status');
  const salesHeading = create('h4', 'arb-sales-heading', 'Estimated sales · units / day'), salesChart = create('div', 'arb-chart arb-sales-chart'), salesStatus = create('p', 'arb-muted');
  salesChart.setAttribute('aria-label', 'Estimated daily sales by market');
  panel.append(heading, depth, chart, status, salesHeading, salesChart, salesStatus); container.append(panel);
  const state = { id, key, button, row, panel, depth, chart, status, salesChart, salesStatus, retry, hours: 24, interval: 1, coverage: 0, request: 0, details: {}, own: null };
  week.addEventListener('click', () => { range.value = '168'; range.dispatchEvent(new Event('change')); });
  range.addEventListener('change', () => { state.hours = Number(range.value); if (state.coverage >= state.hours && !state.loading) renderInlineHistory(state); else loadInlineHistory(state); });
  interval.addEventListener('change', () => { state.interval = Number(interval.value); renderInlineHistory(state); });
  retry.addEventListener('click', () => { historyCache.delete(`${snapshot.fingerprint}/${id}`); loadInlineHistory(state); });
  close.addEventListener('click', () => { closeInlineHistory(state); state.button.focus({ preventScroll: true }); });
  return state;
}

function renderInlineHistory(state) {
  if (!state.row.isConnected) return;
  const wrap = state.row.closest('.arb-table-wrap'); state.panel.style.width = `${Math.max(250, wrap.clientWidth - 28)}px`;
  renderInlineDepth(state);
  const history = priceHistory({ collected: state.own, details: state.details, snapshot, itemId: state.id, hours: state.hours, intervalHours: state.interval });
  drawHistory(state.chart, history.series, { intervalHours: state.interval, emptyText: state.loading ? 'Loading price history…' : 'No recorded prices in this range.' });
  const sales = salesHistory({ collected: state.own, details: state.details, snapshot, itemId: state.id, hours: state.hours, intervalHours: state.interval });
  drawHistory(state.salesChart, sales.series, { metric: 'sales', intervalHours: state.interval, emptyText: state.loading ? 'Loading estimated sales history…' : 'No sales estimates recorded in this range. Missing sales stay unknown.' });
  state.salesStatus.textContent = `${formatCount(sales.count)} recorded estimates · inferred units per day, not confirmed transactions. Historical 24h estimates are not added together.${sales.dailyCount ? ' Older daily summaries require at least 18 observed hours and are normalized to 24 hours.' : ''} Uses the range and interval above.`;
  const interval = state.interval === 1 ? 'Hourly prices' : `${state.interval}-hour closing prices`;
  const unmatched = MARKET_NAMES.some(name => state.details[name] && state.details[name].bookT !== snapshot.markets[name].snapshot);
  state.status.textContent = `${interval} · ${formatCount(history.count)} observations · your local time. Missing hours stay unknown.${history.dailyCount ? ' Older daily summaries are included where hourly data is unavailable.' : ''}${state.loading ? ' Loading market history…' : ''}${state.failures ? ` ${state.failures} history source(s) unavailable; showing available observations.` : ''}${unmatched ? ' Books have a different snapshot; refresh market data before comparing depth.' : ''}`;
  state.retry.hidden = !state.failures; state.retry.disabled = state.loading;
}

async function loadInlineHistory(state) {
  const request = ++state.request, version = snapshot.fingerprint, hours = state.hours;
  if (state.version !== version) { state.own = null; state.details = {}; state.coverage = 0; }
  state.version = version; state.loading = true; state.failures = 0; renderInlineHistory(state);
  const valid = () => inlineHistories.get(state.key) === state && request === state.request && version === snapshot.fingerprint;
  const own = getCollectedHistory(state.id).then(data => { if (valid()) { state.own = data; renderInlineHistory(state); } return data; });
  const sources = await Promise.allSettled(MARKET_NAMES.map(async name => ({ name, data: await getDetail(name, state.id, hours) })));
  const collected = await own;
  if (!valid()) return;
  state.details = {}; state.failures = collected ? 0 : 1;
  for (const source of sources) { if (source.status === 'fulfilled') state.details[source.value.name] = source.value.data; else state.failures++; }
  state.coverage = hours; state.loading = false; renderInlineHistory(state);
}

function clearCalculations() { baseCache.clear(); sortedCache.clear(); nearDepthCache.clear(); lastRendered = ''; renderVersion++; }
function baseOpportunities(settings) {
  const stale = MARKET_NAMES.some(name => Date.now() - snapshot.markets[name].snapshot > snapshot.staleAfterHours * HOUR);
  const key = `${settings.route}/${settings.fee}/${settings.costCopper}/${settings.pricingMode}/${settings.jokerSellFraction}/${stale}`;
  if (!baseCache.has(key)) baseCache.set(key, opportunities(snapshot, settings));
  return { rows: baseCache.get(key), key };
}
function sorted(rows, key, order, identity) {
  const cacheKey = `${identity}/${key}/${order}`;
  if (!sortedCache.has(cacheKey)) {
    const gap = /^neutral-(alliance|horde)-gap$/.exec(key);
    sortedCache.set(cacheKey, gap ? sortNeutralGaps(rows, gap[1], order) : sortRows(rows, key, order));
  }
  return sortedCache.get(cacheKey);
}

async function renderCommerce() {
  if (!snapshot || !['vendor','profession'].includes(view)) return;
  try {
    commerceLoader ||= import('./commerce.js?v=20261220-commerce1');
    const module = await commerceLoader;
    commercePanel ||= module.createCommerceViews({itemName:itemNameWithChart,
      beforeRender:()=>{for(const state of [...inlineHistories.values()])if(/^(vendor|profession)\//.test(state.key))closeInlineHistory(state);},
      onMetadata:metadata=>{
        for(const [id,meta] of Object.entries(metadata)){
          const old=catalog[id]||{},placeholder=old.category==='Unknown'||/^Item[ #]/.test(old.name||'');
          catalog[id]={...meta,...old,icon:old.icon||meta.icon,name:placeholder?meta.name||old.name:old.name||meta.name,quality:placeholder?meta.quality||old.quality:old.quality||meta.quality};
        }
        searchIndex=Object.entries(catalog).map(([id,meta])=>({id:Number(id),name:meta.name||`Item #${id}`,lower:(meta.name||'').toLowerCase()}));
      }
    });
    if (['vendor','profession'].includes(view)) await commercePanel.update(snapshot,$('arb-search').value,view);
  } catch { commerceLoader=null;$('arb-status').textContent='Unable to load vendor and profession tools. Refresh to retry.'; }
}

function renderTables() {
  if (['vendor','profession'].includes(view)) {renderCommerce();return;}
  if (!snapshot || !['market', 'opportunities'].includes(view)) return;
  const settings = options();
  $('arb-joker-info').hidden = view !== 'opportunities' || pricingMode !== 'joker';
  $('arb-market-comparison').hidden = view !== 'market';
  document.querySelector('[data-sort="sellPrice"]').textContent = pricingMode === 'joker' ? 'Target sell / unit' : 'Est. sell / unit';
  document.querySelector('[data-sort="profit"]').textContent = pricingMode === 'joker' ? 'Target net / unit' : 'Net / unit';
  if (view === 'opportunities') {
    const base = baseOpportunities(settings);
    filtered = filterRows(sorted(base.rows, sort, direction, base.key), settings);
    if (pricingMode === 'joker') filtered = filtered.filter(row => row.profit > 0);
    if ($('arb-vendor-only').checked) filtered = filtered.filter(row => row.vendorCopper != null && row.buyPrice < row.vendorCopper);
  } else {
    const [buyName, sellName] = ROUTES[settings.route];
    const query = settings.search.trim().toLowerCase();
    filtered = sorted(marketItems(snapshot), marketSort, marketDirection, 'market').filter(row => {
      const buy = row.markets[buyName], sell = row.markets[sellName];
      if (query && !row.name.toLowerCase().includes(query) && String(row.id) !== query) return false;
      if (settings.minSellCopper > 0 && !(sell?.ask >= settings.minSellCopper)) return false;
      if (settings.minBuyOrders > 0 && !(buy?.listings >= settings.minBuyOrders)) return false;
      if (settings.minSellOrders > 0 && !(sell?.listings >= settings.minSellOrders)) return false;
      if (settings.minVolume > 0 && !(salesPerDay(sell) >= settings.minVolume)) return false;
      if (settings.hideQuiet && !(salesPerDay(sell) > 0)) return false;
      if ($('arb-vendor-only').checked && !(buy?.ask > 0 && row.vendorCopper != null && buy.ask < row.vendorCopper)) return false;
      if (!matchesNeutralGap(row.markets, { direction: settings.gapDirection, faction: settings.gapFaction, minimum: settings.gapMinimum })) return false;
      return !settings.hideSuspicious || !MARKET_NAMES.some(name => assessPrice(row.markets[name], row, { snapshotTime: snapshot.markets[name].snapshot }).suspicious);
    });
  }
  filtered = filtered.filter(row => meetsNearMinimum(row, { minimum: settings.depthMinimum, scope: settings.depthScope, route: ROUTES[settings.route], keepUnchecked: settings.keepUnchecked }, depthFor));
  page = Math.max(0, Math.min(page, Math.ceil(filtered.length / pageSize()) - 1));
  const visible = filtered.slice(page * pageSize(), (page + 1) * pageSize());
  const signature = `${view}/${renderVersion}/${sort}/${direction}/${marketSort}/${marketDirection}/${settings.depthPercent}/${settings.gapMinimum}/${bookRevision}/${visible.map(row => row.id).join(',')}`;
  if (signature !== lastRendered) {
    const keys = new Set(visible.map(row => `${view}/${row.id}`));
    for (const state of inlineHistories.values()) if (!keys.has(state.key)) closeInlineHistory(state);
    const fragment = document.createDocumentFragment();
    for (const value of visible) {
      const row = create('tr'); row.dataset.item = value.id;
      cell(row, itemNameWithChart(value), 'arb-name-col');
      if (view === 'opportunities') {
        const buy = cell(row, moneyNode(value.buyPrice), `market-${value.source}`); buy.title = `${MARKET_LABELS[value.source]} · ${formatCount(value.buy.listed)} units listed`;
        const sale = cell(row, moneyNode(value.sellPrice), `market-${value.destination}`); sale.title = `Current ask ${moneyText(value.sell.ask)}; conservative reference ${moneyText(value.conservativeSellPrice)}; conservative net ${moneyText(value.conservativeProfit)}. ${value.riskReasons.join('. ')}`;
        if (pricingMode === 'joker') {
          sale.append(create('small', 'arb-subnumber', `Ref ${moneyText(value.conservativeSellPrice)}`));
          if (value.sellAssessment.priceRatio > 1.5) sale.append(create('small', 'arb-subnumber arb-joker-spike', `Ask ${formatEstimate(value.sellAssessment.priceRatio)}× ref`));
          else if (value.suspicious) sale.append(create('small', 'arb-subnumber arb-joker-spike', 'Unverified price spike'));
        }
        cell(row, moneyNode(value.profit), `arb-profit${value.profit < 0 ? ' negative' : ''}`);
        cell(row, `${formatEstimate(value.roi)}%`, 'arb-roi');
        for (const [name, stats] of [[value.source, value.buy], [value.destination, value.sell]]) {
          const countCell = cell(row, formatCount(stats.listings), `market-${name}`); countCell.append(create('small', 'arb-subnumber', `${formatCount(stats.listed)} total listed`), nearCount(value.id, name));
        }
        const volume = cell(row, formatEstimate(value.estimatedSalesPerDay)); volume.title = `${formatCount(value.sell.salesCoverageHours ?? value.sell.flowHours)} observed hours · estimates of units, not buyer count`;
        cell(row, value.supplyDays == null ? '—' : formatEstimate(value.supplyDays));
        const score = cell(row, '', 'arb-score'), dot = create('span', `arb-risk-dot ${value.confidence.toLowerCase()}`); score.append(dot, document.createTextNode(formatEstimate(value.score))); score.title = `${pricingMode === 'joker' ? 'Joker ranks spread and estimated demand without penalizing spikes. ' : ''}${value.confidence} confidence. ${value.riskReasons.join('. ')}`;
        if (value.suspicious) row.classList.add('arb-suspect');
      } else {
        for (const name of MARKET_NAMES) {
          const stats = value.markets[name];
          const priceCell = cell(row, moneyNode(stats?.ask), `market-start market-${name}`);
          if (name === 'neutral') priceCell.append(gapBadges(value.markets));
          const assessment = assessPrice(stats, value, { snapshotTime: snapshot.markets[name].snapshot });
          if (assessment.suspicious) { priceCell.title = assessment.reasons.join('. '); priceCell.append(create('small', 'arb-subnumber arb-suspect', 'Price spike')); }
          const orders = cell(row, formatCount(stats?.listings), `market-${name}`); orders.append(create('small', 'arb-subnumber', `${formatCount(stats?.listed)} total listed`), nearCount(value.id, name));
          cell(row, formatEstimate(salesPerDay(stats)));
        }
        cell(row, moneyNode(value.vendorCopper));
      }
      fragment.append(row);
      const expanded = inlineHistories.get(`${view}/${value.id}`); if (expanded) fragment.append(expanded.row);
    }
    const tbody = view === 'market' ? $('arb-market-rows') : $('arb-rows');
    if (!visible.length) { const row = create('tr'); const empty = cell(row, 'No items match these filters. Try Wide scan or lower the minimum order counts.', 'arb-empty'); empty.colSpan = view === 'market' ? 11 : 10; fragment.append(row); }
    tbody.replaceChildren(fragment); lastRendered = signature;
    for (const state of inlineHistories.values()) {
      if (state.version !== snapshot.fingerprint) loadInlineHistory(state); else renderInlineHistory(state);
    }
  }
  $('arb-match-count').textContent = formatCount(filtered.length);
  $('arb-page-label').textContent = filtered.length ? `${page * pageSize() + 1}–${Math.min((page + 1) * pageSize(), filtered.length)} of ${formatCount(filtered.length)}` : '0 matches';
  $('arb-prev').disabled = page === 0; $('arb-next').disabled = (page + 1) * pageSize() >= filtered.length;
  $('arb-export').disabled = !filtered.length;
  updateSortIndicators();
}

function updateSortIndicators() {
  for (const header of document.querySelectorAll('.arb-table th[aria-sort]')) header.removeAttribute('aria-sort');
  for (const button of document.querySelectorAll('[data-sort],[data-market-sort]')) {
    const isMarket = Boolean(button.dataset.marketSort), key = isMarket ? marketSort : sort;
    const selected = (button.dataset.marketSort || button.dataset.sort) === key;
    button.dataset.active = String(selected);
    if (selected) button.closest('th').setAttribute('aria-sort', (isMarket ? marketDirection : direction) === 1 ? 'ascending' : 'descending');
  }
}

function renderOverview() {
  if (!snapshot) return;
  $('arb-item-count').textContent = formatCount(index.rows.length);
  $('arb-auction-count').textContent = formatCount(MARKET_NAMES.reduce((n, name) => n + (snapshot.markets[name].auctionCount || 0), 0));
  const oldest = Math.min(...MARKET_NAMES.map(name => snapshot.markets[name].snapshot));
  const age = Math.max(0, Date.now() - oldest), stale = age > snapshot.staleAfterHours * HOUR;
  $('arb-freshness').textContent = `${stale ? 'Stale' : 'Snapshot'} · ${age >= HOUR ? `${formatEstimate(age / HOUR)}h` : `${Math.round(age / 60000)}m`} old`;
  $('arb-freshness').className = `arb-pill ${stale ? 'stale' : 'fresh'}`;
  $('arb-collected-summary').textContent = snapshot.history?.pointCount ? `${formatCount(snapshot.history.pointCount)} collected observations` : 'Hourly market snapshots';
  $('arb-timestamps').textContent = MARKET_NAMES.map(name => `${MARKET_LABELS[name]}: ${formatTime(snapshot.markets[name].snapshot)}`).join(' · ') + ' · your local time';
  $('arb-sync-status').textContent = `Collector check: ${formatTime(Date.parse(snapshot.fetchedAt))}${pageCheckedAt ? ` · Page check: ${formatTime(pageCheckedAt)}` : ''}`;
  const size = snapshot.storage?.gzipBytes;
  $('arb-storage').textContent = size ? `Hourly summaries ~${Math.round(size / 1000)} KB · ${snapshot.retentionDays}-day retention` : '';
}

async function requestSnapshot(force) {
  const gzip = 'DecompressionStream' in globalThis;
  const paths = gzip ? ['data/latest.json.gz', 'data/latest.json'] : ['data/latest.json'];
  let lastError;
  for (const path of paths) {
    try {
      const response = await fetch(`${path}?v=${encodeURIComponent(`${publishedRevision || Math.floor(Date.now() / 60000)}${force || !snapshot ? `/${Date.now()}` : ''}`)}`, { cache: 'no-cache', signal: AbortSignal.timeout(45000) });
      if (!response.ok) throw new Error(response.status === 404 ? 'The collector has not published its first snapshot yet. Run “Refresh auction markets” in GitHub Actions.' : `Snapshot request failed (${response.status}).`);
      const etag = `${path}/${response.headers.get('ETag') || ''}`;
      if (!force && snapshot && response.headers.get('ETag') && etag === lastEtag) { await response.body?.cancel(); return null; }
      const manualGzip = path.endsWith('.gz') && !response.headers.get('Content-Encoding')?.includes('gzip');
      const data = manualGzip ? await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).json() : await response.json();
      if (data.schemaVersion !== 1 || data.region !== 'EU' || data.ruleset !== 'Normal' || !Array.isArray(data.fields) || !data.items || !MARKET_NAMES.every(name => Array.isArray(data.markets?.[name]?.rows))) throw new Error('Unsupported or incomplete market snapshot.');
      lastEtag = etag; return data;
    } catch (error) { lastError = error; }
  }
  throw lastError;
}

async function load(force = false) {
  if (loading || (!force && snapshot && Date.now() - loadedAt < 300000)) return;
  loading = true; $('arb-refresh').disabled = true;
  if (!snapshot) $('arb-status').textContent = 'Loading collected market data…';
  try {
    const data = await requestSnapshot(force); loadedAt = Date.now(); pageCheckedAt = loadedAt;
    const version = data && `${data.fingerprint}/${data.fetchedAt}/${data.catalog?.cachedItems || 0}/${lastEtag}`;
    if (data && version !== lastPayloadVersion) {
      snapshot = data; lastPayloadVersion = version; index = getMarketIndex(data); catalog = { ...catalog, ...data.items };
      searchIndex = Object.entries(catalog).map(([id, meta]) => ({ id: Number(id), name: meta.name || `Item #${id}`, lower: (meta.name || '').toLowerCase() }));
      clearCalculations(); renderItemTabs(); renderTables();
      if (view === 'item') showItem(selectedItem);
    syncResearchSelection();
      $('sim-run').disabled = false;
    }
    renderOverview();
    $('arb-status').textContent = snapshot.warnings?.join(' ') || '';
    $('arb-status').className = `arb-message${snapshot.warnings?.length ? ' notice' : ''}`;
  } catch (error) {
    $('arb-status').textContent = `${error.message}${snapshot ? ' Keeping the previous collected data.' : ''}`;
    $('arb-status').className = 'arb-message error';
    if (!snapshot) $('arb-freshness').textContent = 'Data unavailable';
  } finally { loading = false; $('arb-refresh').disabled = false; }
}

// Poll the small publication status, downloading a market payload only when
// collection advances. A revision URL avoids reusing the previous CDN object.
async function checkPublication() {
  if (checkingPublication || loading) return;
  checkingPublication = true;
  try {
    const response = await fetch(`data/status.json?check=${Date.now()}`, { cache: 'no-store', signal: AbortSignal.timeout(10000) });
    if (!response.ok) { await load(); return; }
    const status = await response.json(); pageCheckedAt = Date.now();
    if (status.schemaVersion !== 1 || !Number.isFinite(Date.parse(status.checkedAt))) { await load(); return; }
    const newer = !snapshot || Date.parse(status.checkedAt) > Date.parse(snapshot.fetchedAt) || MARKET_NAMES.some(name => status.markets?.[name] > snapshot.markets[name].snapshot);
    if (newer) {
      publishedRevision = `${status.checkedAt}/${status.publishedAt || ''}`;
      $('arb-status').textContent = 'A newer collection is available. Loading updated prices…';
      await load(true);
    } else { renderOverview(); }
  } catch { await load(); }
  finally { checkingPublication = false; }
}

function parseRoute() {
  const match = /^#arbitrage(?:\/(opportunities|market|vendor|profession|simulation|item)(?:\/(\d+))?)?$/.exec(location.hash);
  if (!match) return { view: 'opportunities', id: null };
  const id = Number(match[2]);
  return match[1] === 'item' && Number.isSafeInteger(id) && id > 0 ? { view: 'item', id } : { view: match[1] === 'item' ? 'opportunities' : match[1] || 'opportunities', id: null };
}

function activateWorkspace() {
  if (!location.hash.startsWith('#arbitrage')) { $('arb-search-results').hidden = true; return; }
  const route = parseRoute(), changed = view !== route.view || selectedItem !== route.id;
  view = route.view; selectedItem = route.id;
  for (const name of ['opportunities', 'market', 'vendor', 'profession', 'item', 'simulation']) $(`arb-view-${name}`).hidden = view !== name;
  $('arb-joker-info').hidden = view !== 'opportunities' || pricingMode !== 'joker';
  $('arb-market-comparison').hidden = view !== 'market';
  const listView = view === 'opportunities' || view === 'market';
  $('arb-filter-area').hidden = !listView; $('arb-pagination').hidden = !listView; $('arb-export').hidden = !listView;
  for (const id of ['arb-profit', 'arb-roi', 'arb-sort']) $(id).closest('label').hidden = view === 'market';
  for (const name of ['opportunities', 'market', 'vendor', 'profession', 'simulation']) { const link = $(`arb-tab-${name}`); link.setAttribute('aria-selected', String(view === name)); link.tabIndex = view === name ? 0 : -1; }
  if (view === 'item' && !itemTabs.includes(selectedItem)) { itemTabs.push(selectedItem); itemTabs = itemTabs.slice(-20); saveItemTabs(itemTabs); }
  renderItemTabs();
  if (changed) { page = 0; lastRendered = ''; }
  if (snapshot) { renderOverview(); if (listView || ['vendor','profession'].includes(view)) renderTables(); else if (view === 'item') showItem(selectedItem); }
  if (view === 'simulation') refreshSavedRuns();
  if (view === 'simulation' && snapshot) {
    const first = snapshot.history?.firstObservation;
    const last = Math.max(...MARKET_NAMES.map(name => snapshot.markets[name].snapshot));
    const coverage = Number.isFinite(first) ? Math.max(0, Math.floor((last - first) / HOUR)) : 0;
    $('sim-data-note').textContent = `Recorded timestamps span about ${coverage}h; this may include missing hours. Replay requires consecutive hourly observations and uses only a continuous segment. Choose a snapshot scenario to plan a longer horizon. Sale proceeds remain unavailable for the selected mail delay after a modeled sale.`;
  }
  if (active()) { if (snapshot) checkPublication(); else load(); }
}

function renderItemTabs() {
  const signature = itemTabs.map(id => `${id}:${item(id).name}`).join('|');
  if (signature === itemTabSignature) {
    for (const link of $('arb-item-tabs').querySelectorAll('[data-item-tab]')) {
      const selected = view === 'item' && selectedItem === Number(link.dataset.itemTab);
      link.setAttribute('aria-selected', String(selected)); link.tabIndex = selected ? 0 : -1;
    }
    return;
  }
  const focusedId = document.activeElement?.dataset?.itemTab;
  const fragment = document.createDocumentFragment();
  for (const id of itemTabs) {
    const wrap = create('span', 'arb-item-tab-wrap'), link = create('a', 'arb-subtab', item(id).name);
    link.href = `#arbitrage/item/${id}`; link.dataset.itemTab = id; link.role = 'tab'; link.setAttribute('aria-selected', String(view === 'item' && selectedItem === id)); link.setAttribute('aria-controls', 'arb-view-item'); link.tabIndex = view === 'item' && selectedItem === id ? 0 : -1;
    const close = create('button', '', '×'); close.type = 'button'; close.dataset.closeItem = id; close.setAttribute('aria-label', `Close ${item(id).name} tab`);
    close.addEventListener('click', () => {
      itemTabs = itemTabs.filter(value => value !== id); saveItemTabs(itemTabs); renderItemTabs();
      if (view === 'item' && selectedItem === id) location.hash = itemTabs.length ? `arbitrage/item/${itemTabs.at(-1)}` : 'arbitrage/opportunities';
    });
    wrap.append(link, close); fragment.append(wrap);
  }
  $('arb-item-tabs').replaceChildren(fragment);
  itemTabSignature = signature;
  if (focusedId) $('arb-item-tabs').querySelector(`[data-item-tab="${focusedId}"]`)?.focus({ preventScroll: true });
}

function updateSearch() {
  page = 0; renderTables();
  const query = $('arb-search').value.trim().toLowerCase();
  const selectedId = query === searchQuery ? searchMatches[searchSelection]?.id : null;
  searchQuery = query;
  if (!query || !snapshot) {
    searchSelection = -1; searchMatches = [];
    $('arb-search-results').replaceChildren(); $('arb-search-results').hidden = true;
    $('arb-search').setAttribute('aria-expanded', 'false'); $('arb-search').removeAttribute('aria-activedescendant'); return;
  }
  searchMatches = searchIndex.filter(meta => meta.lower.includes(query) || String(meta.id) === query).sort((a, b) => Number(String(b.id) === query) - Number(String(a.id) === query) || Number(b.lower.startsWith(query)) - Number(a.lower.startsWith(query)) || a.name.localeCompare(b.name)).slice(0, 8);
  searchSelection = selectedId == null ? -1 : searchMatches.findIndex(match => match.id === selectedId);
  const fragment = document.createDocumentFragment();
  for (const [position, match] of searchMatches.entries()) {
    const anchor = create('a', 'arb-search-result'); anchor.id = `arb-search-option-${position}`; anchor.href = `#arbitrage/item/${match.id}`; anchor.role = 'option'; anchor.setAttribute('aria-selected', String(position === searchSelection));
    anchor.append(itemIcon(item(match.id)), create('span', '', match.name), create('small', '', `#${match.id}`));
    anchor.addEventListener('click', () => { $('arb-search-results').hidden = true; $('arb-search').setAttribute('aria-expanded', 'false'); }); fragment.append(anchor);
  }
  if (!searchMatches.length) fragment.append(create('div', 'arb-search-empty', 'No matching collected items. Try another name or item ID.'));
  $('arb-search-results').replaceChildren(fragment); $('arb-search-results').hidden = false; $('arb-search').setAttribute('aria-expanded', 'true');
  if (searchSelection >= 0) $('arb-search').setAttribute('aria-activedescendant', `arb-search-option-${searchSelection}`);
  else $('arb-search').removeAttribute('aria-activedescendant');
}

async function getDetail(name, id, hours = 720) {
  const stamp = snapshot.markets[name].snapshot;
  const prefix = `${snapshot.markets[name].key}/${snapshot.markets[name].snapshot}/${id}/`, key = `${prefix}${hours}`;
  for (const cachedHours of [24, 72, 168, 720]) if (cachedHours >= hours && detailCache.has(`${prefix}${cachedHours}`)) return detailCache.get(`${prefix}${cachedHours}`);
  if (detailCache.size > 120) detailCache.delete(detailCache.keys().next().value);
  if (!detailCache.has(key)) {
    detailCache.set(key, fetch(`https://auctionhouse.tk.gg/api/m/${snapshot.markets[name].key}/item/${id}?hours=${hours}&v=${snapshot.markets[name].snapshot}`, { signal: AbortSignal.timeout(30000) }).then(async response => {
      if (!response.ok) throw new Error(`${MARKET_LABELS[name]} detail unavailable (${response.status})`);
      const data = await response.json();
      if (data.item?.id !== id || data.house?.key !== snapshot.markets[name].key) throw new Error('Item history returned a different item or market.');
      rememberBook(id, name, stamp, data);
      return data;
    }).catch(error => { detailCache.delete(key); throw error; }));
  }
  return detailCache.get(key);
}

async function getCollectedHistory(id) {
  const key = `${snapshot.fingerprint}/${id}`;
  if (historyCache.size > 100) historyCache.delete(historyCache.keys().next().value);
  if (!historyCache.has(key)) {
    historyCache.set(key, fetch(`${localDataUrl(snapshot.history?.baseUrl, 'data/history/')}${id}.json?v=${encodeURIComponent(snapshot.fingerprint)}`, { signal: AbortSignal.timeout(30000) }).then(async response => {
      if (!response.ok) return null;
      const data = await response.json(); return data.itemId === id ? data : null;
    }).catch(() => { historyCache.delete(key); return null; }));
  }
  return historyCache.get(key);
}

function renderItemSummary(id) {
  const meta = item(id), host = $('arb-item-identity'); host.className = 'arb-item-identity'; host.replaceChildren(itemIcon(meta, 44));
  const title = create('div'); title.append(create('h3', '', meta.name), create('p', '', `${meta.category} · Item #${id}${meta.itemLevel ? ` · Item level ${meta.itemLevel}` : ''}`)); title.querySelector('h3').id = 'arb-item-title'; host.append(title);
  $('arb-item-research-action').replaceChildren(researchButton(id));
  const cards = document.createDocumentFragment();
  for (const name of MARKET_NAMES) {
    const stats = meta.markets[name], market = snapshot.markets[name];
    const card = create('section', `arb-market-card market-${name}`); card.dataset.market = name;
    card.append(create('h4', '', MARKET_LABELS[name]), moneyNode(stats?.ask));
    const list = create('dl');
    for (const [label, value] of [['Orders', formatCount(stats?.listings)], ['Units listed', formatCount(stats?.listed)], ['Est. units / day', formatEstimate(salesPerDay(stats))], ['Sales coverage', `${formatCount(stats?.salesCoverageHours ?? stats?.flowHours)}h`]]) list.append(create('dt', '', label), create('dd', '', value));
    card.append(list, create('p', 'arb-market-time', stats ? formatTime(market.snapshot) : 'No current market record · availability unknown')); cards.append(card);
  }
  $('arb-item-markets').replaceChildren(cards);
  const vendor = $('arb-item-vendor'); vendor.replaceChildren();
  for (const [label, value] of [['Vendor pays you', meta.vendorCopper], ['Vendor charges', meta.vendorBuyCopper]]) { const span = create('span'); span.append(create('strong', '', label), moneyNode(value)); vendor.append(span); }
  vendor.append(create('small', 'arb-muted', 'Recorded vendor values; stock and access are not guaranteed.'));
  const context = $('arb-item-risk'); context.replaceChildren();
  const reasons = [];
  for (const name of MARKET_NAMES) {
    const assessment = assessPrice(meta.markets[name], meta, { snapshotTime: snapshot.markets[name].snapshot });
    for (const reason of assessment.reasons) reasons.push(`${MARKET_LABELS[name]}: ${reason}`);
  }
  if (meta.nonCommodity) reasons.push('Gear, recipes, and individual variants have less certain sales estimates.');
  if (!reasons.length) reasons.push('No large price anomaly detected from the available references. This does not guarantee a sale.');
  for (const reason of reasons) context.append(create('li', '', reason));
}

async function showItem(id) {
  if (!snapshot || !id) return;
  const request = ++itemRequest; currentHistory = null; currentDetails = {};
  renderItemSummary(id); $('arb-item-history-status').textContent = 'Loading collected history and current books…'; $('arb-item-chart').replaceChildren(); $('arb-depth-result').textContent = 'Loading price-level depth…';
  const own = getCollectedHistory(id).then(data => { if (request === itemRequest && selectedItem === id) { currentHistory = data; renderItemChart(); } });
  const sources = await Promise.allSettled(MARKET_NAMES.map(async name => ({ name, data: await getDetail(name, id) })));
  if (request !== itemRequest || selectedItem !== id || view !== 'item') return;
  let unavailable = 0;
  for (const source of sources) { if (source.status === 'fulfilled') currentDetails[source.value.name] = source.value.data; else unavailable++; }
  await own;
  if (request !== itemRequest) return;
  renderItemChart(); updateDepth();
  if (unavailable) $('arb-item-history-status').textContent += ` ${unavailable} provider market response(s) unavailable; collected data is retained.`;
}

function renderItemChart() {
  if (!snapshot || view !== 'item') return;
  const metric = $('arb-history-metric').value, hours = Number($('arb-history-range').value), cutoff = Date.now() - hours * HOUR;
  const series = Object.fromEntries(MARKET_NAMES.map(name => [name, new Map()]));
  let providerPoints = 0, collectedPoints = 0;
  for (const name of MARKET_NAMES) {
    const provider = currentDetails[name];
    if (provider && $('arb-provider-history').checked) {
      for (const [i, t] of (provider.series?.t || []).entries()) {
        if (t < cutoff) continue;
        const point = { t, ask: provider.series.ask?.[i], listed: provider.series.listed?.[i], listings: provider.series.listings?.[i] };
        // Do not label an hourly sold count as a daily estimate.
        if (metric === 'vol24') continue;
        series[name].set(t, point); providerPoints++;
      }
      const daily = provider.daily;
      if (daily?.f && metric === 'ask') {
        const at = Object.fromEntries(daily.f.map((field, i) => [field, i]));
        for (const row of daily.rows || []) {
          const t = row[at.d] + 24 * HOUR - 1;
          if (t < cutoff || t > Date.now() || series[name].has(t)) continue;
          if ((provider.series?.t || []).some(hour => Math.abs(hour - t) < 24 * HOUR)) continue;
          series[name].set(t, { t, ask: row[at.close], daily: true }); providerPoints++;
        }
      }
    }
    const own = currentHistory?.markets?.[name];
    if (own) {
      const fields = currentHistory.fields || [];
      for (const row of own.points || []) {
        const t = row[0]; if (t < cutoff) continue;
        series[name].set(t, { t, ...Object.fromEntries(fields.map((field, i) => [field, row[i + 1]])) }); collectedPoints++;
      }
      const dailyAt = Object.fromEntries((currentHistory.dailyFields || []).map((field, i) => [field, i + 1]));
      const hourlyDays = new Set((own.points || []).map(point => Math.floor(point[0] / (24 * HOUR))));
      for (const row of own.daily || []) {
        const t = row[0]; if (t < cutoff || series[name].has(t)) continue;
        if (hourlyDays.has(Math.floor(t / (24 * HOUR)))) continue;
        if (metric !== 'ask' && metric !== 'vol24') continue;
        const coverage = row[dailyAt.salesCoverageHours];
        series[name].set(t, { t, ask: row[dailyAt.close], vol24: coverage >= 18 ? row[dailyAt.soldUnits] * 24 / coverage : null, daily: true }); collectedPoints++;
      }
    }
  }
  const arrays = Object.fromEntries(MARKET_NAMES.map(name => [name, [...series[name].values()]]));
  drawHistory($('arb-item-chart'), arrays, { metric, emptyText: metric === 'vol24' ? 'Daily-demand history needs more collected coverage. The current estimate is shown in the market cards.' : 'No recorded prices in this range yet. History will grow with each distinct hourly observation.' });
  const sales = salesHistory({ collected: currentHistory, details: $('arb-provider-history').checked ? currentDetails : {}, snapshot, itemId: selectedItem, hours });
  drawHistory($('arb-item-sales-chart'), sales.series, { metric: 'sales', emptyText: 'No sales estimates recorded yet. Missing hours stay unknown.' });
  $('arb-item-sales-status').textContent = `${formatCount(sales.count)} recorded estimates · inferred units per day, not confirmed transactions.${sales.dailyCount ? ' Older daily rates require at least 18 hours of coverage.' : ''}`;
  $('arb-item-history-status').textContent = `${formatCount(collectedPoints)} collected observations${$('arb-provider-history').checked ? ` · ${formatCount(providerPoints)} provider price observations` : ''}. All timestamps are source observations; gaps stay unknown.`;
}

function updateDepth() {
  const name = $('arb-book-market').value, detail = currentDetails[name], quantity = Number($('arb-quantity').value);
  $('arb-source-link').href = snapshot ? `https://auctionhouse.tk.gg/m/${snapshot.markets[name].key}/${selectedItem}` : '#';
  if (!detail) { $('arb-depth-result').textContent = 'Current price-level depth is unavailable for this market.'; return; }
  const quote = acquisitionCost(detail.book || [], quantity);
  $('arb-depth-result').textContent = !quote ? 'Enter a positive whole number of units.' : quote.complete ? `${formatCount(quantity)} units cost ${moneyText(quote.costCopper)} in the returned book. Updated ${formatTime(detail.bookT || detail.house.snapshot)}.` : `Only ${formatCount(quote.filled)} of ${formatCount(quantity)} units are covered, costing ${moneyText(quote.costCopper)}. Additional depth is unknown.`;
}

function download(name, body, type = 'text/csv;charset=utf-8') { const url = URL.createObjectURL(new Blob([body], { type })), link = create('a'); link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
function exportTable() {
  if (view === 'opportunities') download(`forever-${$('arb-route').value}.csv`, '\uFEFF' + rowsToCsv(filtered));
  else {
    const header = ['Item', 'Item ID', ...MARKET_NAMES.flatMap(name => [`${name} unit gold`, `${name} orders`, `${name} units`, `${name} estimated units/day`]), 'Vendor sell gold', 'Near-ask band percent', ...MARKET_NAMES.flatMap(name => [`${name} near units or minimum`, `${name} depth exact`, `${name} near cap gold`]), 'BW vs Alliance percent', 'BW vs Horde percent'];
    const rows = filtered.map(row => [row.name, row.id, ...MARKET_NAMES.flatMap(name => [row.markets[name]?.ask == null ? null : row.markets[name].ask / 10000, row.markets[name]?.listings, row.markets[name]?.listed, salesPerDay(row.markets[name])]), row.vendorCopper == null ? null : row.vendorCopper / 10000, Math.min(1000, field('arb-depth-percent')), ...MARKET_NAMES.flatMap(name => { const depth = depthFor(row.id, name); return [depth.units, depth.exact ? 'Yes' : 'No', depth.cap == null ? null : depth.cap / 10000]; }), neutralGap(row.markets, 'alliance'), neutralGap(row.markets, 'horde')]);
    download('forever-eu-normal-markets.csv', '\uFEFF' + [header, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n'));
  }
}

async function refreshSavedRuns(selected) {
  try { runRecords = await savedRuns(); } catch { runRecords = []; }
  const select = $('sim-saved-runs'), value = selected ?? select.value;
  select.replaceChildren(new Option('Current run', ''));
  for (const run of runRecords) select.append(new Option(`${formatTime(run.savedAt)} · ${run.result.hours}h · ${moneyText(run.result.totals.startingCopper)}`, run.id));
  select.value = value;
  $('sim-delete').disabled = !select.value;
}

async function runSimulation(event) {
  event.preventDefault(); if (!snapshot || simulationWorker) return;
  const input = { snapshot, startingCopper: Math.round(field('sim-start-gold') * 10000), hours: field('sim-hours'), waitHours: field('sim-wait-hours'), listingDurationHours: Number($('sim-duration').value), route: $('sim-route').value, marketShare: field('sim-market-share') / 100, maxPerItem: field('sim-max-item'), mode: $('sim-mode').value, dataMode: $('sim-data-mode').value, seed: field('sim-seed'), maxTrades: 1000, minBuyOrders: field('sim-buy-orders'), minSellOrders: field('sim-sell-orders') };
  const request = ++simulationRequest; currentRun = null; $('sim-results').replaceChildren(); $('sim-ledger').replaceChildren(); $('sim-export').disabled = true; $('sim-saved-runs').value = ''; $('sim-status').className = 'arb-message'; $('sim-run').disabled = true; $('sim-cancel').hidden = false; $('sim-status').textContent = 'Preparing the collected data. The simulation runs in a background worker…';
  try {
    if (input.dataMode !== 'snapshot') {
      if (!historyForSimulation || historyForSimulationVersion !== snapshot.fingerprint) {
        const response = await fetch(localDataUrl(snapshot.history?.simulationUrl, 'data/simulation-history.json'), { signal: AbortSignal.timeout(30000) });
        historyForSimulation = response.ok ? await response.json() : null; historyForSimulationVersion = snapshot.fingerprint;
      }
      input.history = historyForSimulation;
    }
    if (request !== simulationRequest) return;
    const worker = new Worker('assets/simulation-worker.js?v=20261220-commerce1', { type: 'module' }); simulationWorker = worker;
    worker.onmessage = async ({ data }) => {
      if (request !== simulationRequest) return;
      worker.terminate(); simulationWorker = null; $('sim-run').disabled = false; $('sim-cancel').hidden = true;
      if (data.error) { $('sim-status').className = 'arb-message error'; $('sim-status').textContent = data.error; return; }
      currentRun = { input: { ...input, snapshot: undefined, history: undefined }, result: data.result };
      ledgerLimit = 200; renderSimulation(currentRun);
      try {
        const record = await saveRun(currentRun);
        if (request !== simulationRequest) return;
        await refreshSavedRuns(record?.id || '');
        if (request !== simulationRequest) return;
        $('sim-status').textContent = `${data.result.dataMode === 'recorded-replay' ? 'Recorded-history replay' : 'Current-snapshot scenario'} completed in ${Math.round(data.elapsedMs)} ms. ${record ? 'Saved in this browser.' : 'Browser storage is unavailable; export the operations to keep this run.'}`;
      } catch { $('sim-status').textContent = 'Run completed. Browser storage is full or unavailable; export the operations to keep it.'; }
    };
    worker.onerror = error => { if (request === simulationRequest) { worker.terminate(); simulationWorker = null; $('sim-run').disabled = false; $('sim-cancel').hidden = true; $('sim-status').textContent = `Simulation failed: ${error.message}`; } };
    worker.postMessage(input);
  } catch (error) { $('sim-status').textContent = `Unable to run simulation: ${error.message}`; $('sim-run').disabled = false; $('sim-cancel').hidden = true; }
}

function renderSimulation(run) {
  const result = run.result, totals = result.totals, host = $('sim-results'); host.replaceChildren();
  const buys = result.operations.filter(op => op.type === 'buy');
  host.append(create('p', 'sim-run-summary', `This run: ${formatCount(result.assumptions.maxPerItem)} max. unsold units/item · ${formatCount(buys.length)} purchases · largest purchase ${formatCount(Math.max(0, ...buys.map(op => op.quantity)))} units. Requested ${result.requestedHours ?? result.hours}h; ran ${result.hours}h. Route ${result.assumptions.route}; starting capital ${moneyText(totals.startingCopper)}; demand share ${formatEstimate(result.assumptions.marketShare * 100)}%; listing ${result.assumptions.listingDurationHours}h; mail delay ${result.assumptions.waitHours}h; ${result.mode} outcomes. Cash excludes unsold inventory and pending mail; total profit compares equity against starting capital.`));
  if (result.limits) host.append(create('p', 'arb-muted', `Purchase limits encountered: ${Object.entries(result.limits).map(([key, count]) => `${key === 'depositRisk' ? 'deposit risk' : key}: ${formatCount(count)}`).join(' · ')}. Raising the inventory cap only helps when inventory is the binding limit.`));
  const grid = create('div', 'sim-results-grid');
  for (const [label, value, numeric] of [['Spendable cash', totals.cashCopper], ['Conservative equity', totals.finalEquityCopper], ['Realized profit / loss', totals.realizedProfitCopper], ['Total scenario profit / loss', totals.netProfitCopper], ['Unsold inventory value', totals.inventoryValueCopper], ['Deposits still reserved', totals.depositsHeldCopper], ['Pending sale proceeds', totals.pendingProceedsCopper], ['Pending deposit refunds', totals.pendingDepositCopper], ['AH fees paid', totals.feesCopper], ['Deposits forfeited', totals.depositLostCopper], ['Estimated units sold', totals.unitsSold, true], ['Unsold units', totals.unsoldUnits, true]]) {
    const card = create('div', 'sim-result-card'); if (label.includes('profit / loss')) card.classList.add(value < 0 ? 'sim-loss' : 'sim-gain'); card.append(create('small', '', label), numeric ? create('span', '', formatEstimate(value)) : moneyNode(value)); grid.append(card);
  }
  host.append(grid);
  const notes = create('details', 'sim-assumptions'); notes.open = true; notes.append(create('summary', '', `${result.dataMode === 'recorded-replay' ? 'Recorded replay' : 'Snapshot scenario'} · ${result.hours} hours · ${formatEstimate(totals.roiPercent)}% conservative ROI · assumptions & limitations`));
  const list = create('ul'); for (const warning of result.warnings || []) list.append(create('li', '', warning));
  list.append(create('li', '', `${result.assumptions.waitHours}h mail delay after each modeled sale; ${result.assumptions.auctionCut * 100}% auction cut; ${result.assumptions.depositRatePerTwoHours * 100}% of vendor sell value reserved per 2h of listing.`));
  for (const field of ['sizing', 'depth', 'stock', 'valuation', 'sales', 'depositPostings']) if (result.assumptions[field]) list.append(create('li', '', result.assumptions[field]));
  notes.append(list); host.append(notes);
  if (result.equityCurve?.length) { const chart = create('div', 'arb-chart'); chart.style.marginTop = '12px'; host.append(chart); drawEquity(chart, result.equityCurve); }
  $('sim-export').disabled = false; renderLedger();
}

function renderLedger() {
  const operations = currentRun?.result.operations || [], host = $('sim-ledger');
  const table = create('table', 'arb-table'), thead = create('thead'), head = create('tr');
  for (const label of ['Hour', 'Operation', 'Item', 'Units', 'Unit price', 'Cash change', 'Cash after']) head.append(create('th', '', label));
  thead.append(head); table.append(thead); const tbody = create('tbody');
  for (const operation of operations.slice(0, ledgerLimit)) {
    const row = create('tr'); row.dataset.operation = operation.type; row.dataset.hour = operation.hour; row.dataset.position = operation.positionId;
    row.title = operation.note || '';
    cell(row, `${operation.hour}h`); cell(row, operation.type, 'operation-type'); cell(row, itemLink({ id: operation.itemId, name: operation.itemName }, { small: true })); cell(row, formatEstimate(operation.quantity)); cell(row, moneyNode(operation.unitPriceCopper)); cell(row, moneyNode(operation.cashDeltaCopper)); cell(row, moneyNode(operation.cashCopper)); tbody.append(row);
  }
  if (!operations.length) { const row = create('tr'); cell(row, 'No trades met this scenario’s capital, liquidity, price, and deposit requirements.', 'arb-empty').colSpan = 7; tbody.append(row); }
  table.append(tbody); host.replaceChildren(table);
  if (operations.length > ledgerLimit) {
    const more = create('button', 'arb-button', `Show next ${Math.min(200, operations.length - ledgerLimit)} operations (${formatCount(operations.length)} total)`); more.type = 'button'; more.style.margin = '10px'; more.addEventListener('click', () => { const top = host.scrollTop; ledgerLimit += 200; renderLedger(); host.scrollTop = top; }); host.append(more);
  }
}

$('arb-search-form').addEventListener('submit', event => { event.preventDefault(); clearTimeout(searchTimer); updateSearch(); const match = searchMatches[searchSelection >= 0 ? searchSelection : 0]; if (match) { location.hash = `arbitrage/item/${match.id}`; $('arb-search-results').hidden = true; $('arb-search').setAttribute('aria-expanded', 'false'); } });
$('arb-search').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(updateSearch, 90); });
$('arb-search').addEventListener('keydown', event => {
  if (event.key === 'Escape') { event.preventDefault(); $('arb-search-results').hidden = true; $('arb-search').setAttribute('aria-expanded', 'false'); }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault(); if ($('arb-search-results').hidden) updateSearch(); if (!searchMatches.length) return;
    searchSelection = (searchSelection + (event.key === 'ArrowDown' ? 1 : -1) + searchMatches.length) % searchMatches.length;
    for (const [position, option] of [...$('arb-search-results').children].entries()) option.setAttribute('aria-selected', String(position === searchSelection));
    $('arb-search').setAttribute('aria-activedescendant', `arb-search-option-${searchSelection}`);
  }
});
document.addEventListener('pointerdown', event => {
  if (!event.target.closest('.arb-search')) { $('arb-search-results').hidden = true; $('arb-search').setAttribute('aria-expanded', 'false'); }
  if (!event.target.closest('.arb-advanced')) document.querySelector('.arb-advanced').open = false;
});
document.addEventListener('focusin', event => { if (!event.target.closest('.arb-advanced')) document.querySelector('.arb-advanced').open = false; });
document.addEventListener('keydown', event => { if (event.key === 'Escape') document.querySelector('.arb-advanced').open = false; });
document.addEventListener('keydown', event => { if (active() && event.key === '/' && !['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName)) { event.preventDefault(); $('arb-search').focus(); } });
$('arb-filters').addEventListener('submit', event => event.preventDefault());
for (const id of ['arb-profit', 'arb-sell-value', 'arb-roi', 'arb-volume', 'arb-buy-orders', 'arb-sell-orders', 'arb-max-supply', 'arb-confidence', 'arb-hide-suspicious', 'arb-quiet', 'arb-vendor-only']) $(id).addEventListener('input', () => { page = 0; renderTables(); });
for (const id of ['arb-depth-percent', 'arb-depth-min', 'arb-depth-scope', 'arb-depth-unchecked', 'arb-gap-direction', 'arb-gap-faction', 'arb-gap-min']) $(id).addEventListener('input', () => {
  const apply = () => { page = 0; nearDepthCache.clear(); renderTables(); if (id === 'arb-depth-percent') syncResearchSelection(); };
  if (['arb-depth-percent', 'arb-depth-min', 'arb-gap-min'].includes(id)) { clearTimeout(depthFilterTimer); depthFilterTimer = setTimeout(apply, 120); }
  else apply();
});
$('arb-gap-sort').addEventListener('change', () => {
  const [faction, order] = $('arb-gap-sort').value.split('-');
  if (faction === 'column') { marketSort = 'name'; marketDirection = 1; }
  else { marketSort = `neutral-${faction}-gap`; marketDirection = order === 'discount' ? 1 : -1; }
  page = 0; lastRendered = ''; renderTables();
});
for (const id of ['arb-fee', 'arb-cost', 'arb-joker-target']) $(id).addEventListener('input', () => { page = 0; clearCalculations(); renderTables(); syncResearchSelection(); });
$('arb-route').addEventListener('change', () => { if (snapshot) $('arb-fee').value = snapshot.markets[ROUTES[$('arb-route').value][1]].fee * 100; page = 0; clearCalculations(); renderTables(); syncResearchSelection(); });
$('arb-sort').addEventListener('change', () => { sort = $('arb-sort').value; direction = ['name', 'supplyDays'].includes(sort) ? 1 : -1; page = 0; lastRendered = ''; renderTables(); });
for (const button of document.querySelectorAll('[data-sort],[data-market-sort]')) button.addEventListener('click', () => {
  if (button.dataset.marketSort) $('arb-gap-sort').value = 'column';
  if (button.dataset.marketSort) { marketDirection = marketSort === button.dataset.marketSort ? -marketDirection : button.dataset.marketSort === 'name' ? 1 : -1; marketSort = button.dataset.marketSort; }
  else { direction = sort === button.dataset.sort ? -direction : button.dataset.sort === 'name' ? 1 : -1; sort = button.dataset.sort; if ([...$('arb-sort').options].some(option => option.value === sort)) $('arb-sort').value = sort; }
  page = 0; lastRendered = ''; renderTables();
});
for (const button of document.querySelectorAll('[data-preset]')) button.addEventListener('click', () => {
  const joker = button.dataset.preset === 'joker', wide = button.dataset.preset === 'wide', liquid = button.dataset.preset === 'liquid';
  pricingMode = joker ? 'joker' : 'conservative';
  for (const [id, value] of [['arb-buy-orders', joker ? 1 : wide ? 0 : liquid ? 10 : 3], ['arb-sell-orders', joker ? 1 : wide ? 0 : liquid ? 10 : 3], ['arb-volume', wide || joker ? 0 : liquid ? 20 : 1], ['arb-profit', 0], ['arb-roi', wide || joker ? 0 : 5], ['arb-max-supply', liquid ? 14 : ''], ['arb-confidence', '']]) $(id).value = value;
  $('arb-quiet').checked = !wide && !joker; $('arb-hide-suspicious').checked = !joker; $('arb-vendor-only').checked = false;
  $('arb-sort').querySelector('option[value="score"]').textContent = joker ? 'Spread × estimated demand' : 'Risk-adjusted score';
  sort = 'score'; direction = -1; $('arb-sort').value = sort;
  for (const other of document.querySelectorAll('[data-preset]')) other.setAttribute('aria-pressed', String(other === button));
  page = 0; clearCalculations(); renderTables(); syncResearchSelection();
});
$('arb-prev').addEventListener('click', () => { page--; renderTables(); }); $('arb-next').addEventListener('click', () => { page++; renderTables(); });
$('arb-page-size').addEventListener('change', () => { page = 0; lastRendered = ''; renderTables(); });
$('arb-refresh').addEventListener('click', () => load(true)); $('arb-export').addEventListener('click', exportTable);
for (const id of ['arb-history-range', 'arb-history-metric', 'arb-provider-history']) $(id).addEventListener('change', renderItemChart);
for (const id of ['arb-book-market', 'arb-quantity']) $(id).addEventListener('input', updateDepth);
$('arb-copy-link').addEventListener('click', async () => { try { await navigator.clipboard.writeText(location.href); $('arb-copy-link').textContent = 'Link copied'; setTimeout(() => { $('arb-copy-link').textContent = 'Copy item link'; }, 1800); } catch { $('arb-item-history-status').textContent = `Item link: ${location.href}`; } });
$('arb-workspace-tabs').addEventListener('keydown', event => {
  if (event.target.getAttribute('role') !== 'tab') return;
  const links = [...$('arb-workspace-tabs').querySelectorAll('[role="tab"]')], position = links.indexOf(event.target);
  const next = event.key === 'ArrowRight' ? (position + 1) % links.length : event.key === 'ArrowLeft' ? (position + links.length - 1) % links.length : event.key === 'Home' ? 0 : event.key === 'End' ? links.length - 1 : null;
  if (next != null) { event.preventDefault(); links[next].focus(); links[next].click(); }
});
$('sim-form').addEventListener('submit', runSimulation);
$('sim-cancel').addEventListener('click', () => { simulationRequest++; simulationWorker?.terminate(); simulationWorker = null; $('sim-run').disabled = !snapshot; $('sim-cancel').hidden = true; $('sim-status').textContent = 'Simulation stopped. Previously completed results remain available.'; });
$('sim-saved-runs').addEventListener('change', () => { const record = runRecords.find(run => run.id === $('sim-saved-runs').value); $('sim-delete').disabled = !record; if (record) { currentRun = record; ledgerLimit = 200; renderSimulation(record); $('sim-status').textContent = `Saved run from ${formatTime(record.savedAt)}. Inputs and operations are stored locally in this browser.`; } });
$('sim-delete').addEventListener('click', async () => { const id = $('sim-saved-runs').value; if (!id) return; try { await deleteRun(id); await refreshSavedRuns(''); $('sim-status').textContent = 'Saved run deleted from this browser. The displayed result remains available until replaced.'; } catch { $('sim-status').textContent = 'Unable to delete the saved run.'; } });
$('sim-export').addEventListener('click', () => { if (currentRun) download(`forever-simulation-${Date.now()}.json`, JSON.stringify(currentRun, null, 2), 'application/json'); });
document.addEventListener('tabchange', event => { if (event.detail.tab === 'arbitrage') activateWorkspace(); else researchPanel?.hide(); });
document.addEventListener('visibilitychange', () => { if (active()) { renderOverview(); checkPublication(); } });
window.addEventListener('focus', () => { if (active()) checkPublication(); });
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    for (const state of inlineHistories.values()) renderInlineHistory(state);
    if (view === 'item' && snapshot) renderItemChart();
    if (view === 'simulation' && currentRun) {
      const chart = $('sim-results').querySelector('.arb-chart');
      if (chart) drawEquity(chart, currentRun.result.equityCurve);
    }
  }, 100);
});
setInterval(() => { if (!active()) return; renderOverview(); checkPublication(); }, 60000);
activateWorkspace();
$('arb-research-action').append(researchButton());

$('sim-form').addEventListener('input', () => { if (currentRun && !simulationWorker) $('sim-status').textContent = 'Settings changed. Press Run simulation to apply them; the results below still show the previous run.'; });
