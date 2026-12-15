import { ROUTES, opportunities, filterRows, acquisitionCost, rowsToCsv } from './arbitrage-model.js';

const $ = id => document.getElementById(id);
const count = value => value == null ? '—' : new Intl.NumberFormat().format(value);
const money = copper => copper == null ? '—' : `${(copper / 10000).toLocaleString(undefined, { maximumFractionDigits: 4 })}g`;
const date = stamp => new Date(stamp).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });
let snapshot, filtered = [], page = 0, sort = 'profit', direction = -1, loading = false, loadedAt = 0;
let selectedBook = [];
const PAGE_SIZE = 50;
const detailsCache = new Map();
let detailRequest = 0;

function textCell(row, value, className) {
  const cell = document.createElement('td');
  cell.textContent = value;
  if (className) cell.className = className;
  row.append(cell);
  return cell;
}

function options() {
  const value = id => Math.max(0, Number($(id).value) || 0);
  return {
    route: $('arb-route').value, fee: Math.min(.99, value('arb-fee') / 100),
    costCopper: Math.round(value('arb-cost') * 10000), search: $('arb-search').value,
    minProfitCopper: Math.round(value('arb-profit') * 10000), minRoi: value('arb-roi'),
    minVolume: value('arb-volume'), hideQuiet: $('arb-quiet').checked,
  };
}

function render() {
  if (!snapshot) return;
  const settings = options();
  filtered = filterRows(opportunities(snapshot, settings), settings);
  const value = row => sort === 'volume' ? row.sell.vol24 : row[sort];
  filtered.sort((a, b) => {
    const av = value(a), bv = value(b);
    if (av == null) return bv == null ? a.id - b.id : 1;
    if (bv == null) return -1;
    const difference = typeof av === 'string' ? av.localeCompare(bv) : av - bv;
    return difference * direction || a.id - b.id;
  });
  page = Math.min(page, Math.max(0, Math.ceil(filtered.length / PAGE_SIZE) - 1));
  const tbody = $('arb-rows');
  tbody.replaceChildren();
  for (const item of filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)) {
    const row = document.createElement('tr');
    const nameCell = textCell(row, '');
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'arb-item-button'; button.textContent = item.name;
    button.addEventListener('click', () => showDetail(item));
    const meta = document.createElement('div'); meta.className = 'arb-item-meta';
    meta.textContent = `${item.category} · #${item.id}`;
    nameCell.append(button, meta);
    textCell(row, money(item.buyPrice));
    const sale = textCell(row, money(item.sellPrice));
    sale.title = `Current destination ask: ${money(item.sell.ask)}. Estimate may be capped to a recent inferred trade.`;
    textCell(row, money(item.profit), 'arb-profit');
    textCell(row, `${item.roi.toFixed(1)}%`, 'arb-roi');
    textCell(row, `${count(item.buy.listed)} / ${count(item.sell.listed)}`);
    const volume = textCell(row, count(item.sell.vol24));
    volume.title = `${count(item.sell.flowHours)} hours of coverage; ${count(item.sell.sure24)} higher-confidence inferred units. These are units, not transaction counts.`;
    textCell(row, item.supplyDays == null ? '—' : item.supplyDays.toFixed(1));
    const confidenceCell = textCell(row, '');
    const confidence = document.createElement('span'); confidence.className = `arb-confidence ${item.confidence.toLowerCase()}`;
    confidence.textContent = item.confidence; confidenceCell.append(confidence);
    tbody.append(row);
  }
  if (!filtered.length) {
    const row = document.createElement('tr'), cell = textCell(row, 'No opportunities match these filters. Try a lower margin or include quiet markets.', 'arb-empty');
    cell.colSpan = 9; tbody.append(row);
  }
  $('arb-match-count').textContent = count(filtered.length);
  $('arb-page-label').textContent = filtered.length ? `${page * PAGE_SIZE + 1}–${Math.min((page + 1) * PAGE_SIZE, filtered.length)} of ${count(filtered.length)}` : '0 matches';
  $('arb-prev').disabled = page === 0;
  $('arb-next').disabled = (page + 1) * PAGE_SIZE >= filtered.length;
  $('arb-export').disabled = !filtered.length;
}

function renderOverview() {
  $('arb-item-count').textContent = count(Object.keys(snapshot.items).length);
  $('arb-auction-count').textContent = count(Object.values(snapshot.markets).reduce((n, market) => n + (market.auctionCount ?? 0), 0));
  const size = snapshot.storage?.gzipBytes;
  $('arb-storage').textContent = size ? `${(size / 1000).toFixed(0)} KB / hour` : `${snapshot.retentionDays} days`;
  $('arb-storage-caption').textContent = size ? `~${(size * 24 * snapshot.retentionDays / 1000000).toFixed(0)} MB / ${snapshot.retentionDays} days` : 'configured retention';
  const oldest = Math.min(...Object.values(snapshot.markets).map(market => market.snapshot));
  const ageHours = Math.max(0, (Date.now() - oldest) / 3600000);
  const freshness = $('arb-freshness');
  freshness.textContent = ageHours > snapshot.staleAfterHours ? `Stale · ${ageHours.toFixed(1)}h old` : `Snapshot · ${Math.round(ageHours * 60)}m old`;
  freshness.className = `arb-pill ${ageHours > snapshot.staleAfterHours ? 'stale' : 'fresh'}`;
  const status = $('arb-status');
  status.textContent = snapshot.warnings.length ? snapshot.warnings.join(' ') : 'Hourly snapshots · prices in gold · click an item for history and purchase depth.';
  status.classList.toggle('error', snapshot.warnings.length > 0);
  $('arb-timestamps').textContent = Object.values(snapshot.markets).map(m => `${m.label}: ${date(m.snapshot)}`).join('  ·  ') + ' (your local time)';
}

async function load() {
  if (loading || (snapshot && Date.now() - loadedAt < 5 * 60000)) return;
  loading = true;
  $('arb-status').textContent = 'Loading the latest collected markets…';
  try {
    const response = await fetch(`data/latest.json?v=${Math.floor(Date.now() / 300000)}`, { cache: 'no-cache' });
    if (!response.ok) throw new Error(response.status === 404 ? 'The collector has not published its first snapshot yet. Run “Refresh auction markets” in GitHub Actions.' : `Snapshot request failed (${response.status}).`);
    const data = await response.json();
    if (data.schemaVersion !== 1 || data.region !== 'EU' || data.ruleset !== 'Normal' ||
      !Array.isArray(data.fields) || !data.items || !['alliance','horde','neutral'].every(name => Array.isArray(data.markets?.[name]?.rows))) throw new Error('Unsupported or incomplete market snapshot.');
    snapshot = data; loadedAt = Date.now();
    renderOverview(); render();
  } catch (error) {
    $('arb-status').textContent = `${error.message}${snapshot ? ' Retaining the last loaded snapshot.' : ''}`;
    $('arb-status').classList.add('error');
    if (!snapshot) $('arb-freshness').textContent = 'Data unavailable';
  } finally { loading = false; }
}

async function getDetail(market, id) {
  const key = `${market.key}/${id}/${Math.floor(Date.now() / 3600000)}`;
  if (!detailsCache.has(key)) {
    const pending = fetch(`https://auctionhouse.tk.gg/api/m/${market.key}/item/${id}?hours=168`).then(async response => {
      if (!response.ok) throw new Error(`Item history unavailable (${response.status}).`);
      const data = await response.json();
      if (data.house?.key !== market.key || data.item?.id !== id) throw new Error('Item history returned a different market.');
      return data;
    }).catch(error => { detailsCache.delete(key); throw error; });
    detailsCache.set(key, pending);
  }
  return detailsCache.get(key);
}

function chart(series) {
  const host = $('arb-chart'); host.replaceChildren();
  const valid = series.flatMap(({ data }) => data.series.t.map((t, i) => [t, data.series.ask[i]]).filter(([, price]) => Number.isFinite(price)));
  if (valid.length < 2) { const message = document.createElement('p'); message.textContent = 'Not enough price history for a chart.'; host.append(message); return; }
  const xs = valid.map(p => p[0]), ys = valid.map(p => p[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg'); svg.setAttribute('viewBox', '0 0 760 240'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', 'Seven day unit buyout prices for the two markets');
  const addText = (x, y, text, color = '#b4c6b8') => { const node = document.createElementNS(ns, 'text'); node.setAttribute('x', x); node.setAttribute('y', y); node.setAttribute('fill', color); node.setAttribute('font-size', '11'); node.setAttribute('font-family', 'Arial'); node.textContent = text; svg.append(node); };
  for (let i = 0; i < 4; i++) {
    const y = 22 + i * 55;
    const line = document.createElementNS(ns, 'line'); for (const [key, value] of Object.entries({x1:75,x2:745,y1:y,y2:y,stroke:'#294132'})) line.setAttribute(key,value); svg.append(line);
    addText(0, y + 4, money(maxY - (maxY - minY) * i / 3));
  }
  series.forEach(({ label, data }, index) => {
    let path = '', previousT;
    data.series.t.forEach((t, i) => {
      const price = data.series.ask[i];
      if (!Number.isFinite(price)) { previousT = undefined; return; }
      const x = 75 + (t - minX) / (maxX - minX || 1) * 670;
      const y = 187 - (price - minY) / (maxY - minY || 1) * 165;
      path += `${previousT && t - previousT < 2.5 * 3600000 ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)} `; previousT = t;
    });
    const node = document.createElementNS(ns, 'path'); node.setAttribute('d',path); node.setAttribute('fill','none'); node.setAttribute('stroke', index ? '#91cda8' : '#e4c381'); node.setAttribute('stroke-width','2'); svg.append(node);
    addText(75 + index * 210, 230, label, index ? '#91cda8' : '#e4c381');
  });
  addText(75, 207, new Date(minX).toLocaleDateString()); addText(665, 207, new Date(maxX).toLocaleDateString()); host.append(svg);
  const caption = document.createElement('p'); caption.textContent = 'Lowest listed unit prices over 7 days. Gaps remain visible; these are asks, not completed-sale prices.'; host.append(caption);
}

function updateDepth() {
  const quantity = Number($('arb-quantity').value);
  const result = acquisitionCost(selectedBook, quantity);
  $('arb-depth-result').textContent = !result ? 'Enter a whole number of units.' : result.complete ?
    `${count(quantity)} units cost ${money(result.costCopper)} (${money(result.costCopper / quantity)} per unit) in the returned book.` :
    `Only ${count(result.filled)} of ${count(quantity)} units are covered, costing ${money(result.costCopper)}. Further depth is unknown.`;
}

async function showDetail(item) {
  const request = ++detailRequest;
  const dialog = $('arb-detail');
  $('arb-detail-title').textContent = item.name;
  $('arb-detail-status').textContent = 'Loading history and current price levels…';
  $('arb-chart').replaceChildren(); selectedBook = []; $('arb-depth-result').textContent = ''; $('arb-quantity').value = '1';
  $('arb-source-link').href = `https://auctionhouse.tk.gg/m/${snapshot.markets[item.source].key}/${item.id}`;
  if (!dialog.open) dialog.showModal();
  try {
    const [buy, sell] = await Promise.all([getDetail(snapshot.markets[item.source], item.id), getDetail(snapshot.markets[item.destination], item.id)]);
    if (request !== detailRequest || !dialog.open) return;
    selectedBook = buy.book || [];
    $('arb-detail-status').textContent = `${snapshot.markets[item.source].label}: ${date(buy.bookT || buy.house.snapshot)} · ${snapshot.markets[item.destination].label}: ${date(sell.bookT || sell.house.snapshot)} · ${buy.bookMore || 0} further buy-side price levels omitted`;
    chart([{label:snapshot.markets[item.source].label,data:buy},{label:snapshot.markets[item.destination].label,data:sell}]); updateDepth();
  } catch (error) { if (request === detailRequest) $('arb-detail-status').textContent = error.message; }
}

$('arb-filters').addEventListener('submit', event => event.preventDefault());
for (const id of ['arb-search','arb-profit','arb-roi','arb-volume','arb-quiet','arb-fee','arb-cost']) $(id).addEventListener('input', () => { page = 0; render(); });
$('arb-route').addEventListener('change', () => {
  if (snapshot) $('arb-fee').value = String(snapshot.markets[ROUTES[$('arb-route').value][1]].fee * 100);
  page = 0; render();
});
document.querySelectorAll('[data-sort]').forEach(button => button.addEventListener('click', () => {
  direction = sort === button.dataset.sort ? -direction : button.dataset.sort === 'name' ? 1 : -1;
  sort = button.dataset.sort; page = 0;
  document.querySelectorAll('[data-sort]').forEach(other => { other.closest('th').removeAttribute('aria-sort'); other.textContent = other.textContent.replace(/ [↑↓]$/, ''); });
  button.closest('th').setAttribute('aria-sort', direction === 1 ? 'ascending' : 'descending'); button.textContent += direction === 1 ? ' ↑' : ' ↓'; render();
}));
$('arb-prev').addEventListener('click', () => { page--; render(); });
$('arb-next').addEventListener('click', () => { page++; render(); });
$('arb-export').addEventListener('click', () => {
  const blob = new Blob(['\uFEFF', rowsToCsv(filtered)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob), link = document.createElement('a');
  link.href = url; link.download = `wow-forever-eu-normal-${$('arb-route').value}.csv`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
});
$('arb-detail-close').addEventListener('click', () => $('arb-detail').close());
$('arb-quantity').addEventListener('input', updateDepth);
document.addEventListener('tabchange', event => { if (event.detail.tab === 'arbitrage') load(); });
if ($('panel-arbitrage').classList.contains('active')) load();
setInterval(() => { if ($('panel-arbitrage').classList.contains('active')) { if (snapshot) { renderOverview(); render(); } load(); } }, 60000);
