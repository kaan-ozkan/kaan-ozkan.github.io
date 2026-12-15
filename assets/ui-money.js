const integers = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const decimals = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const dates = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' });
export const formatCount = value => value == null || !Number.isFinite(value) ? '—' : integers.format(value);
export const formatEstimate = value => value == null || !Number.isFinite(value) ? '—' : decimals.format(value);
export const formatTime = value => Number.isFinite(value) ? dates.format(value) : 'Unknown';

export function moneyParts(value) {
  if (value == null || !Number.isFinite(value)) return null;
  const amount = Math.round(Math.abs(value));
  return { negative: value < 0, gold: Math.floor(amount / 10000), silver: Math.floor(amount % 10000 / 100), copper: amount % 100 };
}

export function moneyText(value) {
  const parts = moneyParts(value);
  return parts ? `${parts.negative ? '−' : ''}${parts.gold}g ${parts.silver}s ${parts.copper}c` : 'Unknown';
}

export function moneyNode(value, { compact = false } = {}) {
  const node = document.createElement('span'); node.className = 'money';
  const parts = moneyParts(value);
  if (!parts) { node.textContent = '—'; node.setAttribute('aria-label', 'Price unknown'); return node; }
  node.setAttribute('aria-label', `${parts.negative ? 'minus ' : ''}${parts.gold} gold, ${parts.silver} silver, ${parts.copper} copper`);
  if (parts.negative) { const sign = document.createElement('span'); sign.className = 'money-sign'; sign.textContent = '−'; node.append(sign); }
  for (const [unit, amount] of [['gold', parts.gold], ['silver', parts.silver], ['copper', parts.copper]]) {
    if (compact && unit === 'gold' && !amount) continue;
    const span = document.createElement('span'); span.className = `coin coin-${unit}`;
    const digits = document.createElement('span'); digits.textContent = unit === 'gold' ? integers.format(amount) : String(amount).padStart(2, '0');
    const mark = document.createElement('span'); mark.className = 'coin-mark'; mark.setAttribute('aria-hidden', 'true'); mark.title = unit;
    span.append(digits, mark); node.append(span);
  }
  return node;
}

export function itemIcon(item, size = 28) {
  const img = document.createElement('img'); img.className = 'arb-item-icon';
  img.width = size; img.height = size; img.alt = ''; img.loading = 'lazy'; img.decoding = 'async';
  const path = item.iconPath;
  const remote = item.icon;
  if (typeof path === 'string' && /^data\/icons\/[a-zA-Z0-9_-]+\.(jpg|jpeg|png|webp)$/.test(path)) img.src = path;
  else if (typeof remote === 'string' && /^https:\/\/render\.worldofwarcraft\.com\//.test(remote)) img.src = remote;
  else img.src = 'assets/item-placeholder.svg';
  img.addEventListener('error', () => { if (!img.src.endsWith('/item-placeholder.svg')) img.src = 'assets/item-placeholder.svg'; }, { once: true });
  return img;
}
