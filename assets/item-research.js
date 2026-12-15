const NAMES = { alliance: 'Alliance', horde: 'Horde', neutral: 'Blackwater' };
const known = value => typeof value === 'number' && Number.isFinite(value);
const price = value => known(value) ? `${value}c (${Math.floor(value / 10000)}g ${Math.floor(value % 10000 / 100)}s ${Math.round(value % 100)}c)` : 'unknown';
const utc = value => known(value) ? new Date(value).toISOString() : 'unknown';

export function researchPrompt(context, question = '') {
  const { item, markets = {}, route = [], history = {}, costs = {} } = context;
  const lines = [
    'Research this item for World of Warcraft: Forever, the official Blizzard game, EU, Normal ruleset.',
    `Item: ${item.name} (ID ${item.id}); category: ${item.category || 'unknown'}.`,
    `My selected route: ${NAMES[route[0]] || '?'} → ${NAMES[route[1]] || '?'}.`,
    `Recorded vendor sell value: ${price(item.vendorCopper)}; vendor purchase value: ${price(item.vendorBuyCopper)}. Vendor stock and access are unverified.`,
    `Selected destination AH cut: ${known(costs.fee) ? `${costs.fee * 100}%` : 'unknown'}; other cost allowance per unit: ${price(costs.otherCopper)}.`,
    'Recorded market observations (c means copper; quantities are units, orders are auctions; demand is inferred, not a transaction ledger):',
  ];
  if (costs.pricingMode === 'joker') lines.push(`Scanner mode: Joker; my resale target is ${costs.resalePercent}% of the destination's current minimum ask, before fees. Compare it with the conservative reference rather than assuming the inflated ask will sell.`);
  for (const [name, label] of Object.entries(NAMES)) {
    const market = markets[name] || {}, depth = market.depth || {};
    lines.push(`${label}: source ${utc(market.snapshot)}; minimum ask ${price(market.ask)}; conservative reference ${price(market.reference)}; ${market.orders ?? 'unknown'} orders; ${market.stock ?? 'unknown'} total units listed; estimated units/day ${market.sales ?? 'unknown'}.`);
    lines.push(`Near ask (+${depth.percent ?? 5}%, cap ${price(depth.cap)}): ${depth.units == null ? 'unknown' : `${depth.exact ? 'exactly' : 'at least'} ${depth.units} units`}. Total stock is NOT the quantity available at the minimum price.`);
    if (market.levels?.length) lines.push(`Matching-snapshot price levels [unit copper, units]: ${JSON.stringify(market.levels.slice(0, 6))}${market.moreLevels ? '; further levels omitted' : ''}.`);
    const points = (history[name] || []).filter(point => known(point[0]) && known(point[1])).slice(-24);
    if (points.length) lines.push(`Last-day recorded prices [UTC month-day/time, copper]: ${JSON.stringify(points.map(([t, p]) => [new Date(t).toISOString().slice(5, 16), p]))}. Missing hours are unknown.`);
    if (market.url) lines.push(`Source: ${market.url}`);
  }
  lines.push(
    'Search the web and cite links to establish what this item does in WoW Forever: professions/recipes, consumable uses, quest turn-ins, vendor availability, and likely demand drivers. Verify Forever mechanics rather than assuming Retail or Classic is identical. If browsing is unavailable or a use cannot be verified, say so.',
    'Assess this flip using the recorded depth, historical prices, inferred demand, AH cuts, vendor-based deposits and expiry losses. Consider price spikes, competition and the one-hour sale-mail delay. Do not treat a minimum ask as a bulk fill or infer confirmed sales from disappearing listings.',
    'Give a concise Buy / Watch / Pass assessment, why, a supported maximum purchase price and quantity, and the uncertainties. Distinguish current web research from the dated snapshot. Ask follow-up questions if my capital or resale target matters.',
    `My question: ${String(question).trim().slice(0, 2000) || 'What is this item used for, and is it a good flip on my selected route?'}`,
  );
  return lines.join('\n');
}

export function chatgptUrl(prompt) {
  const url = new URL('https://chatgpt.com/'); url.searchParams.set('q', prompt); return url.href.length <= 8000 ? url.href : 'https://chatgpt.com/';
}

export function createResearchPanel({ onLayout = () => {}, onItemSelect = () => {} } = {}) {
  const create = (tag, cls, text) => { const node = document.createElement(tag); if (cls) node.className = cls; if (text != null) node.textContent = text; return node; };
  const panel = create('aside', 'arb-research-panel'); panel.id = 'arb-research-panel'; panel.hidden = true; panel.setAttribute('aria-labelledby', 'arb-research-title');
  const header = create('header', 'arb-research-header'), heading = create('h2', '', 'Item research'); heading.id = 'arb-research-title';
  const close = create('button', 'arb-button', 'Close'); close.type = 'button'; close.setAttribute('aria-label', 'Close item research'); header.append(heading, close);
  const tabs = create('div', 'arb-research-tabs'); tabs.setAttribute('aria-label', 'Research items');
  const body = create('div', 'arb-research-body'), identity = create('h3'), note = create('p', 'arb-muted', 'Prepare an item question here, then continue the conversation in ChatGPT using your account.');
  const facts = create('div', 'arb-research-facts'), status = create('p', 'arb-muted'); status.setAttribute('role', 'status');
  const label = create('label', 'arb-research-question-label', 'Ask about this item'), question = create('textarea'); question.rows = 4; question.maxLength = 2000; question.placeholder = 'What is it used for? Is the cheap stock worth buying?'; label.append(question);
  const actions = create('div', 'arb-research-actions'), launch = create('a', 'arb-primary', 'Open ChatGPT ↗'), copy = create('button', 'arb-button', 'Copy research prompt');
  launch.target = '_blank'; launch.rel = 'noopener noreferrer'; launch.referrerPolicy = 'no-referrer'; copy.type = 'button'; actions.append(launch, copy);
  const fallback = create('details', 'arb-research-preview'), summary = create('summary', '', 'Review included prompt'), promptBox = create('textarea'); promptBox.readOnly = true; promptBox.rows = 12; promptBox.setAttribute('aria-label', 'Prepared research prompt'); fallback.append(summary, promptBox);
  const help = create('p', 'arb-muted', 'ChatGPT opens in a separate browser tab. If the question does not appear there, use Copy research prompt. This panel cannot read replies from ChatGPT.');
  const attribution = create('small', 'arb-research-attribution', 'ChatGPT and the logo belong to OpenAI. Independent fan tool.');
  body.append(identity, note, facts, status, label, actions, help, fallback, attribution); panel.append(header, tabs, body); document.body.append(panel);
  const entries = new Map(); let selected = null, trigger = null;
  const updatePrompt = () => {
    const entry = entries.get(selected); if (!entry?.context) return;
    const prompt = researchPrompt(entry.context, entry.question); promptBox.value = prompt;
    launch.href = chatgptUrl(prompt);
    help.textContent = launch.href === 'https://chatgpt.com/' ? 'This context is too long for a launch link. Copy research prompt, open ChatGPT, and paste it there.' : 'ChatGPT opens in a separate browser tab. If the question does not appear there, use Copy research prompt. This panel cannot read replies from ChatGPT.';
  };
  function render() {
    const focused = tabs.contains(document.activeElement) ? document.activeElement.dataset.researchItem : null;
    tabs.replaceChildren();
    for (const [id, entry] of entries) {
      const tab = create('button', '', entry.context.item.name); tab.type = 'button'; tab.dataset.researchItem = id; tab.setAttribute('aria-pressed', String(id === selected));
      tab.addEventListener('click', () => { selected = id; render(); onItemSelect(id); }); tabs.append(tab);
    }
    if (focused) tabs.querySelector(`[data-research-item="${focused}"]`)?.focus({ preventScroll: true });
    const entry = entries.get(selected); identity.textContent = entry ? entry.context.item.name : 'Choose an item';
    question.disabled = !entry; actions.hidden = !entry; fallback.hidden = !entry;
    facts.replaceChildren();
    if (!entry) { status.textContent = 'Use the ChatGPT button beside an item name or in its detail view.'; question.value = ''; return; }
    if (question.value !== entry.question) question.value = entry.question;
    status.textContent = entry.loading ? 'Checking recorded history and available quantities… You can continue with the data already shown.' : 'Market context ready. Open ChatGPT to research item uses and discuss the flip.';
    for (const [name, market] of Object.entries(entry.context.markets || {})) {
      const row = create('div', `market-${name}`), label = create('strong', '', NAMES[name]);
      row.append(label, create('span', '', price(market.ask)), create('small', '', `${market.depth?.units == null ? 'Unknown' : `${market.depth.exact ? '' : '≥'}${market.depth.units}`} near-price units · ${market.stock ?? '?'} total listed`)); facts.append(row);
    }
    updatePrompt();
  }
  const shell = document.querySelector('.shell');
  function syncMode() {
    const modal = !panel.hidden && matchMedia('(max-width:700px)').matches;
    panel.setAttribute('role', modal ? 'dialog' : 'complementary');
    if (modal) panel.setAttribute('aria-modal', 'true'); else panel.removeAttribute('aria-modal');
    if (shell) shell.inert = modal;
  }
  window.addEventListener('resize', syncMode);
  function hide() { panel.hidden = true; document.body.classList.remove('arb-research-open'); syncMode(); onLayout(); if (trigger?.isConnected) trigger.focus({ preventScroll: true }); }
  close.addEventListener('click', hide);
  panel.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); hide(); }
    if (event.key === 'Tab' && matchMedia('(max-width:700px)').matches) {
      const focusable = [...panel.querySelectorAll('button,a[href],textarea,summary')].filter(node => !node.disabled && node.getClientRects().length), first = focusable[0], last = focusable.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
  });
  question.addEventListener('input', () => { const entry = entries.get(selected); if (entry) { entry.question = question.value; updatePrompt(); } });
  copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(promptBox.value); status.textContent = 'Research prompt copied. Paste it into ChatGPT.'; }
    catch { fallback.open = true; promptBox.focus(); promptBox.select(); status.textContent = 'Select and copy the prepared prompt below.'; }
  });
  return {
    get isOpen() { return !panel.hidden; },
    get selectedItemId() { return selected; },
    open(context = null, opener = null) {
      trigger = opener || document.activeElement;
      if (context) {
        selected = context.item.id;
        if (!entries.has(selected) && entries.size >= 8) entries.delete(entries.keys().next().value);
        const prior = entries.get(selected); entries.set(selected, { context, question: prior?.question || '', loading: true });
      }
      panel.hidden = false; document.body.classList.add('arb-research-open'); render(); syncMode(); onLayout(); (context ? question : close).focus({ preventScroll: true });
    },
    update(context, loading = false) {
      const entry = entries.get(context.item.id); if (!entry) return;
      entry.context = context; entry.loading = loading; if (selected === context.item.id) render();
    },
    hide,
  };
}
