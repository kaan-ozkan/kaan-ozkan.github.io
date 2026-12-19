import { formatTime, formatEstimate, moneyText } from './ui-money.js?v=20261220-commerce1';
export const MARKET_COLORS = { alliance: '#80b9ed', horde: '#e39196', neutral: '#d9bd70' };
export const MARKET_LABELS = { alliance: 'Alliance', horde: 'Horde', neutral: 'Blackwater' };
const SVG = 'http://www.w3.org/2000/svg';
function element(name, attributes, text) {
  const node = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  if (text != null) node.textContent = text;
  return node;
}

export function drawHistory(host, series, { metric = 'ask', labels = MARKET_LABELS, intervalHours = 1, emptyText = 'No recorded observations are available for this range.' } = {}) {
  host.replaceChildren();
  const entries = Object.entries(series).map(([name, points]) => [name, points.filter(point => Number.isFinite(point.t) && Number.isFinite(point[metric]) && point[metric] >= 0).sort((a, b) => a.t - b.t)]);
  const all = entries.flatMap(([, points]) => points);
  if (!all.length) { const empty = document.createElement('p'); empty.className = 'arb-chart-empty'; empty.textContent = emptyText; host.append(empty); return; }
  const minT = Math.min(...all.map(point => point.t)), maxT = Math.max(...all.map(point => point.t));
  const max = Math.max(...all.map(point => point[metric]), 1), min = Math.min(...all.map(point => point[metric]), 0);
  const W = Math.max(300, Math.round(host.clientWidth - 16) || 1000), H = W < 600 ? 250 : 285, left = 96, right = 18, top = 18, bottom = 42;
  const x = t => left + (t - minT) / (maxT - minT || 1) * (W - left - right);
  const y = value => top + (max - value) / (max - min || 1) * (H - top - bottom);
  const metricLabel = metric === 'ask' ? 'Unit buyout price' : metric === 'sales' || metric === 'vol24' ? 'Estimated units sold per day' : metric;
  const svg = element('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${metricLabel} history across markets` });
  const title = element('title', {}, 'All three markets. Use the pointer to inspect an observation.'); svg.append(title);
  for (let i = 0; i < 5; i++) {
    const value = min + (max - min) * i / 4, py = y(value);
    svg.append(element('line', { x1: left, x2: W - right, y1: py, y2: py, stroke: '#29343e', 'stroke-width': 1 }));
    svg.append(element('text', { x: left - 10, y: py + 4, 'text-anchor': 'end', fill: '#9daab6', 'font-size': 12 }, metric === 'ask' ? moneyText(value) : formatEstimate(value)));
  }
  const ticks = W < 600 ? 2 : 4;
  const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', ...((maxT - minT < 48 * 3600000 || W >= 600) ? { hour: '2-digit' } : {}) });
  for (let i = 0; i < ticks; i++) { const t = minT + (maxT - minT) * i / (ticks - 1); svg.append(element('text', { x: x(t), y: H - 14, 'text-anchor': i === 0 ? 'start' : i === ticks - 1 ? 'end' : 'middle', fill: '#9daab6', 'font-size': 12 }, dateFormat.format(t))); }
  for (const [name, points] of entries) {
    if (!points.length) continue;
    const sampled = points.length > 800 ? points.filter((_, i) => i % Math.ceil(points.length / 800) === 0 || i === points.length - 1) : points;
    let d = '', previous;
    const gap = (a, b) => Math.max(a?.daily || b?.daily ? 36 : 3, intervalHours * 1.5) * 3600000;
    for (const [i, point] of sampled.entries()) {
      // Break genuine gaps; daily summaries intentionally use larger spacing.
      const connected = previous && point.t - previous.t <= gap(point, previous), next = sampled[i + 1];
      d += `${connected ? 'L' : 'M'}${x(point.t).toFixed(1)},${y(point[metric]).toFixed(1)} `;
      if (!connected && (!next || next.t - point.t > gap(point, next))) svg.append(element('circle', { cx: x(point.t), cy: y(point[metric]), r: 3, fill: MARKET_COLORS[name] }));
      previous = point;
    }
    svg.append(element('path', { d, fill: 'none', stroke: MARKET_COLORS[name], 'stroke-width': 2, 'vector-effect': 'non-scaling-stroke' }));
  }
  const crosshair = element('line', { x1: 0, x2: 0, y1: top, y2: H - bottom, stroke: '#94a1af', 'stroke-dasharray': '3 3', visibility: 'hidden' }); svg.append(crosshair);
  const tooltip = document.createElement('div'); tooltip.className = 'arb-chart-tooltip'; tooltip.hidden = true;
  let pending;
  svg.addEventListener('pointermove', event => {
    if (pending) cancelAnimationFrame(pending);
    // SVG's default meet scaling can letterbox when CSS limits its height.
    // The screen transform accounts for that padding, scroll, and browser zoom.
    pending = requestAnimationFrame(() => {
      if (!svg.isConnected) return;
      const transform = svg.getScreenCTM(); if (!transform) return;
      const pointer = new DOMPoint(event.clientX, event.clientY).matrixTransform(transform.inverse()), px = pointer.x;
      if (px < left || px > W-right || pointer.y < top || pointer.y > H-bottom) { tooltip.hidden=true;crosshair.setAttribute('visibility','hidden');return; }
      const t = minT + Math.max(0, Math.min(1, (px - left) / (W - left - right))) * (maxT - minT);
      crosshair.setAttribute('x1', Math.max(left, Math.min(W - right, px))); crosshair.setAttribute('x2', Math.max(left, Math.min(W - right, px))); crosshair.setAttribute('visibility', 'visible');
      tooltip.replaceChildren(); tooltip.hidden = false;
      const timestamp = document.createElement('strong'); timestamp.textContent = formatTime(t); tooltip.append(timestamp);
      for (const [name, points] of entries) {
        if (!points.length) continue;
        const point = points.reduce((closest, p) => Math.abs(p.t - t) < Math.abs(closest.t - t) ? p : closest);
        const row = document.createElement('span'); row.style.color = MARKET_COLORS[name]; row.textContent = `${labels[name]}: ${metric === 'ask' ? moneyText(point[metric]) : formatEstimate(point[metric])}${metric === 'sales' ? ' units / day' : ''} · ${formatTime(point.t)} (nearest)${metric === 'sales' && Number.isFinite(point.coverage) ? ` · ${point.coverage}h coverage` : ''}${point.daily ? ' · daily summary' : ''}`; tooltip.append(row);
      }
      const bounds = host.getBoundingClientRect(), offset = 14;
      const cursorX = event.clientX - bounds.left, cursorY = event.clientY - bounds.top;
      let tx = cursorX + offset, ty = cursorY + offset;
      if (tx + tooltip.offsetWidth > host.clientWidth - 8) tx = cursorX - tooltip.offsetWidth - offset;
      if (ty + tooltip.offsetHeight > host.clientHeight - 8) ty = cursorY - tooltip.offsetHeight - offset;
      tooltip.style.left = `${Math.max(8, Math.min(host.clientWidth - tooltip.offsetWidth - 8, tx))}px`;
      tooltip.style.top = `${Math.max(8, Math.min(host.clientHeight - tooltip.offsetHeight - 8, ty))}px`;
      tooltip.style.right = 'auto';
    });
  });
  svg.addEventListener('pointerleave', () => { if (pending) cancelAnimationFrame(pending); tooltip.hidden = true; crosshair.setAttribute('visibility', 'hidden'); });
  host.append(svg, tooltip);
  const legend = document.createElement('div'); legend.className = 'arb-chart-legend';
  for (const [name, points] of entries) { const label = document.createElement('span'); label.style.color = MARKET_COLORS[name]; label.textContent = `${labels[name]} · ${points.length} observations`; legend.append(label); }
  host.append(legend);
}

export function drawEquity(host, curve) {
  const series = { neutral: curve.map(point => ({ t: point.time, ask: point.equityCopper })), alliance: curve.map(point => ({ t: point.time, ask: point.cashCopper })) };
  drawHistory(host, series, { labels: { neutral: 'Conservative equity', alliance: 'Spendable cash' } });
}
