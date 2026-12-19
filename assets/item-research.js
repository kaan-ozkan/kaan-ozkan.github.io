import { moneyNode, formatTime } from './ui-money.js?v=20261220-commerce1';
const NAMES = { alliance: 'Alliance', horde: 'Horde', neutral: 'Blackwater' };
const known = value => typeof value === 'number' && Number.isFinite(value);
const price = value => known(value) ? `${value}c (${Math.floor(value / 10000)}g ${Math.floor(value % 10000 / 100)}s ${Math.round(value % 100)}c)` : 'unknown';
const utc = value => known(value) ? new Date(value).toISOString() : 'unknown';

export function researchPrompt(context, question = '') {
  const { item, markets = {}, route = [], history = {}, costs = {} } = context;
  if (item.id === 0) return [
    'You are Lusus. Give general auction advice for official WoW Forever, EU Normal, using the latest snapshot, item references, recorded charts and the selected route.',
    `Selected route: ${NAMES[route[0]]} → ${NAMES[route[1]]}; destination cut ${known(costs.fee) ? costs.fee*100+'%' : 'unknown'}; allowance ${price(costs.otherCopper)} per unit.`,
    context.summary || 'No browser market summary is available; use the local server snapshot and identify its timestamp.',
    'Evaluate liquidity, cheap depth, prices across all three markets, historical spikes, vendor/deposit costs and the one-hour sale-mail delay. Distinguish observations from inference. Cite references and do not invent effects, confirmed sales or historical observations.',
    ...(String(question).trim() ? [`My question: ${String(question).trim().slice(0,2000)}`] : []),
  ].join('\n');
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
    'Use supplied item references and cite their links to establish item uses in WoW Forever: professions/recipes, consumable uses, quest turn-ins, vendor availability, and likely demand drivers. Verify Forever facts rather than assuming Retail or Classic is identical. If a use cannot be verified from these references, say so. Do not claim a live Google Search.',
    'Assess this flip using the recorded depth, historical prices, inferred demand, AH cuts, vendor-based deposits and expiry losses. Consider price spikes, competition and the one-hour sale-mail delay. Do not treat a minimum ask as a bulk fill or infer confirmed sales from disappearing listings.',
    'Give a concise Buy / Watch / Pass assessment, why, a supported maximum purchase price and quantity, and the uncertainties. Distinguish current web research from the dated snapshot. Ask follow-up questions if my capital or resale target matters.',

  );
  if (String(question).trim()) lines.push(`My question: ${String(question).trim().slice(0, 2000)}`);
  return lines.join('\n');
}

export function requestedRoute(text, fallback) {
  const aliases='(?:alliance|horde|blackk?\\s*water|neutral|bw)', match=String(text).match(new RegExp(`\\b(${aliases})\\s*(?:→|->|\\bto\\b)\\s*(${aliases})\\b`,'i'));
  if (!match) return /\b(?:reverse (?:the )?route|other way(?: around)?|opposite direction)\b/i.test(text) ? fallback.split('-').reverse().join('-') : fallback;
  const route=match.slice(1).map(name=>/^(alliance|horde)$/i.test(name)?name.toLowerCase():'neutral').join('-');
  if (!['alliance-neutral','horde-neutral','neutral-alliance','neutral-horde'].includes(route)) throw new Error('Choose a route between Blackwater and Alliance or Horde.');
  return route;
}

export function requestContext(context) {
  return {scope:context.item.id===0?'market':'item',itemId:context.item.id||null,route:context.route.join('-'),fee:context.costs?.fee,costCopper:context.costs?.otherCopper??0,pricingMode:context.costs?.pricingMode||'conservative',resaleFraction:context.costs?.pricingMode==='joker'?context.costs.resalePercent/100:1};
}

export function researchEndpoint(value) {
  const url=new URL(value);
  if (url.username || url.password || !['','/'].includes(url.pathname) || url.search || url.hash) throw new Error('Invalid chat service configuration.');
  const local=url.protocol==='http:' && ['127.0.0.1','localhost'].includes(url.hostname) && url.port==='8766';
  const hosted=url.origin==='https://forever-lusus.kozkan5624.workers.dev';
  if (!local && !hosted) throw new Error('Invalid chat service configuration.');
  return {endpoint:url.origin,local};
}

export function prepareMessages(previous, question, context = null) {
  const text = String(question).trim(); if (!text || text.length > 2000) throw new Error('Write a question of up to 2,000 characters.');
  let compatible=[];
  for (let i=0;i<previous.length;i+=2) {
    const pair=previous.slice(i,i+2);
    if (pair.length===2 && (!context || pair.every(message=>message.context && Object.keys(context).every(key=>message.context[key]===context[key])))) compatible.push(...pair);
    else compatible=[];
  }
  const recent = compatible.slice(-8).map(message => ({ role: message.role, text: message.text.slice(0, 10000), ...(message.context ? {context:message.context} : {}) }));
  while (recent.length && recent.reduce((sum, message) => sum + message.text.length, text.length) > 20000) recent.splice(0, 2);
  return [...recent, { role: 'user', text }];
}

// The model needs the checked books and chart observations, not a duplicate of
// the complete scanner prompt plus another full market snapshot.
export function analysisBriefing(context) {
  return JSON.stringify({ itemId: context.item.id, route: context.route,
    sourceTimes: context.sourceTimes || Object.fromEntries(Object.entries(context.markets || {}).map(([name,data])=>[name,data.snapshot])),
    browserOverview: context.item.id === 0 ? context.summary?.split('\n')[0] : undefined,
    markets: Object.fromEntries(Object.entries(context.markets || {}).map(([name, data]) => [name, { snapshot: data.snapshot, ask: data.ask, depth: data.depth, checkedLevels: data.levels?.slice(0,6), moreLevels: data.moreLevels }])),
    recordedPrices: Object.fromEntries(Object.entries(context.history || {}).map(([name, points]) => [name, points.slice(-8)])),
  });
}

const CHAT_STORE = 'forever-lusus-chats-v1', SESSION_STORE = 'forever-lusus-access-v1', BROWSER_STORE = 'forever-lusus-browser-session-v1';
const DEFAULT_QUESTION = 'What is this item used for, and would you flip it on my selected route?';
function storedChats() {
  try {
    const records = JSON.parse(localStorage.getItem(CHAT_STORE) || '[]');
    if (!Array.isArray(records)) return new Map();
    return new Map(records.filter(record => Number.isSafeInteger(record.id) && Array.isArray(record.messages) && record.messages.length <= 16 && record.messages.length % 2 === 0 && record.messages.every((message, i) => message.role === (i % 2 ? 'assistant' : 'user') && typeof message.text === 'string' && message.text.length <= 10000)).slice(-8).map(record => [record.id, record]));
  } catch { return new Map(); }
}

export function createResearchPanel({ onLayout = () => {}, onItemSelect = () => {}, onRouteSelect = () => {} } = {}) {
  const create = (tag, cls, text) => { const node = document.createElement(tag); if (cls) node.className = cls; if (text != null) node.textContent = text; return node; };
  const button = (text, cls = 'arb-button') => { const node = create('button', cls, text); node.type = 'button'; return node; };
  const panel = create('aside', 'arb-research-panel'); panel.id = 'arb-research-panel'; panel.hidden = true; panel.setAttribute('aria-labelledby', 'arb-research-title');
  const header = create('header', 'arb-research-header'), heading = create('h2', '', 'Item research · Lusus'); heading.id = 'arb-research-title';
  const close = button('Close'); close.setAttribute('aria-label', 'Close item research'); header.append(heading, close);
  const tabs = create('div', 'arb-research-tabs'); tabs.setAttribute('aria-label', 'Research items');
  const body = create('div', 'arb-research-body'), identity = create('h3'), note = create('p', 'arb-muted', 'Ask about this item or switch to Market advice. Lusus uses sourced item knowledge and dated market data.');
  const marketDetails = create('details', 'arb-chat-market-details'), marketSummary = create('summary', '', 'Included market context'), facts = create('div', 'arb-research-facts'); marketDetails.append(marketSummary, facts);
  const status = create('p', 'arb-muted'); status.setAttribute('role', 'status');
  const connection = create('details', 'arb-chat-connection'), connectionTitle = create('summary', '', 'Lusus AI'), serviceStatus = create('p', 'arb-muted'); serviceStatus.setAttribute('role', 'status');
  const accessLabel = create('label', '', 'Private Lusus access code'), accessInput = create('input'); accessInput.type = 'password'; accessInput.autocomplete = 'current-password'; accessInput.placeholder = 'Code in .local/lusus/access-code.txt'; accessLabel.append(accessInput); accessLabel.hidden=true;
  const unlock = button('Activate AI', 'arb-primary'), recheck = button('Check availability'), lock = button('Deactivate AI', 'arb-text-button'), connectionActions = create('div', 'arb-research-actions'); connectionActions.append(unlock, recheck, lock);
  const setupLink = create('a', 'arb-chat-setup-link', 'Lusus hosting setup ↗'); setupLink.href = 'https://github.com/kaan-ozkan/kaan-ozkan.github.io/blob/main/ops/lusus-zerogpu/README.md'; setupLink.target = '_blank'; setupLink.rel = 'noopener noreferrer';
  const localDashboard = create('a', 'arb-chat-setup-link', 'Open the local dashboard ↗'); localDashboard.href = 'http://127.0.0.1:8766/#arbitrage'; localDashboard.target = '_blank'; localDashboard.rel = 'noopener noreferrer'; localDashboard.hidden=true;
  const connectionLinks = create('div', 'arb-chat-sources'); connectionLinks.append(setupLink, localDashboard);
  connection.append(connectionTitle, serviceStatus, accessLabel, connectionActions, connectionLinks);
  const log = create('div', 'arb-chat-log'); log.setAttribute('role', 'log'); log.setAttribute('aria-label', 'Item conversation'); log.setAttribute('aria-live', 'polite');
  const form = create('form', 'arb-chat-form'), label = create('label', 'arb-research-question-label', 'Ask Lusus about this item'), question = create('textarea'); question.rows = 3; question.maxLength = 2000; question.placeholder = 'Ask a question or follow up…'; label.append(question);
  const actions = create('div', 'arb-research-actions'), send = create('button', 'arb-primary', 'Ask Lusus'), stop = button('Stop'), clear = button('Clear this chat', 'arb-text-button'); send.type = 'submit'; stop.hidden = true; actions.append(send, stop, clear); form.append(label, actions);
  const fallback = create('details', 'arb-research-preview'), summary = create('summary', '', 'Review item briefing'), promptBox = create('textarea'), copy = button('Copy item briefing'); promptBox.readOnly = true; promptBox.rows = 10; promptBox.setAttribute('aria-label', 'Prepared research prompt'); fallback.append(summary, promptBox, copy);
  const help = create('small', 'arb-research-attribution', 'ZeroGPU hosting · free quota and queues apply. No automatic local or paid fallback. Conversation history is saved in this browser; submitted questions are sent to the hosted service.');
  body.append(identity, note, marketDetails, status, connection, log, form, fallback, help); panel.append(header, tabs, body); document.body.append(panel);
  const entries = new Map(), saved = storedChats(); let selected = null, trigger = null, endpoint = '', local = false, health = null, token = '', authenticated = false, connectionBusy = false, connectionText = 'Checking Lusus connection…', persistTimer, connectionTimer, connectionRetries = 0, connectionGeneration = 0;
  function saveAccess(value) { token=value;try { const storage=local?sessionStorage:localStorage,key=local?SESSION_STORE:BROWSER_STORE;if(value)storage.setItem(key,value);else storage.removeItem(key); } catch {} }
  function persist() {
    for (const [id, entry] of entries) saved.set(id, { id, name: entry.context.item.name, question: entry.question, messages: entry.messages.slice(-16) });
    if (saved.has(selected)) { const current = saved.get(selected); saved.delete(selected); saved.set(selected, current); }
    while (saved.size > 8) saved.delete(saved.keys().next().value);
    try { localStorage.setItem(CHAT_STORE, JSON.stringify([...saved.values()])); } catch {}
  }
  const updateBriefing = () => { const entry = entries.get(selected); if (entry) promptBox.value = researchPrompt(entry.context, entry.question); };
  async function api(path, { candidate = token, payload, signal } = {}) {
    const response = await fetch(endpoint + path, { ...(local ? {targetAddressSpace:'loopback'} : {}), method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${candidate}` }, body: payload ? JSON.stringify(payload) : '{}', signal: signal || AbortSignal.timeout(120000) });
    let data; try { data = await response.json(); } catch { throw new Error('The chat service returned an unreadable response. Try again later.'); }
    if (!response.ok) { const error = new Error(data.error?.message || 'The chat request failed.'); error.code = data.error?.code; throw error; }
    return data;
  }
  function updateActions() {
    const entry = entries.get(selected);
    question.disabled = !entry; send.disabled = !entry || entry.busy || !authenticated || !health?.configured || !entry.question.trim();
    stop.hidden = !entry?.busy; clear.disabled = !entry || entry.busy;
    unlock.disabled = connectionBusy || !health?.configured; unlock.hidden=authenticated; recheck.disabled = connectionBusy; lock.hidden = !authenticated; accessLabel.hidden = !local || authenticated;
    unlock.textContent=local?'Unlock chat':'Activate AI';lock.textContent=local?'Lock':'Deactivate AI';
    serviceStatus.textContent = connectionText; connectionTitle.textContent = authenticated ? (local?'Lusus connected · local GPU':'AI active · ZeroGPU') : (local?'Connect local Lusus':'Lusus AI');
    connectionLinks.hidden=!local&&health?.configured===true;
    stop.textContent=local?'Stop':'Stop waiting';
  }
  function safeLink(url, text) {
    let parsed; try { parsed = new URL(url); } catch { return create('span', '', text); }
    if (parsed.protocol !== 'https:') return create('span', '', text);
    const link = create('a', '', text); link.href = parsed.href; link.target = '_blank'; link.rel = 'noopener noreferrer'; return link;
  }
  function appendReply(host, text, references) {
    for (const part of text.split(/(\*\*[^*]+\*\*|\[\d+\])/g)) {
      if (part.startsWith('**') && part.endsWith('**')) host.append(create('strong', '', part.slice(2, -2)));
      else if (/^\[\d+\]$/.test(part) && references[Number(part.slice(1, -1)) - 1]) host.append(safeLink(references[Number(part.slice(1, -1)) - 1].url, part));
      else host.append(document.createTextNode(part));
    }
  }
  function renderChat() {
    const entry = entries.get(selected); log.replaceChildren(); form.hidden = !entry;
    if (!entry) { log.append(create('p', 'arb-muted', 'Choose an item to start a conversation.')); return; }
    for (const message of entry.messages) {
      const bubble = create('article', `arb-chat-message arb-chat-${message.role}`), caption = create('strong', 'arb-chat-author', message.role === 'user' ? 'You' : message.summarySource==='calculation' ? 'Lusus · calculated summary' : 'Lusus');
      const text = create('div', 'arb-chat-text'); appendReply(text, message.text, message.references || []); bubble.append(caption, text);
      if (message.context?.route) { const route=create('small','arb-muted',message.context.route.split('-').map(name=>NAMES[name]||name).join(' → '));bubble.insertBefore(route,text); }
      if (Array.isArray(message.calculations) && message.calculations.length) {
        const computed = create('details', 'arb-chat-calculations'), title = create('summary', '', 'Calculated trade figures · before expiry losses'); computed.open = true; computed.append(title);
        for (const trade of message.calculations.slice(0,3)) {
          if (!trade || !Number.isFinite(trade.buyCopper) || !Number.isFinite(trade.netCopper)) continue;
          const routeLabel = typeof trade.route === 'string' ? trade.route.split('-').map(name => NAMES[name] || name).join(' → ') : '';
          const card = create('div'), name = create('strong', '', `${trade.name || `Item #${trade.itemId}`}${routeLabel ? ' · ' + routeLabel : ''}`); card.append(name);
          for (const [label, value] of [['Buy', trade.buyCopper], ['Target', trade.targetCopper], ['Net / unit', trade.netCopper], ['Max. zero-margin buy', trade.maxBreakEvenBuyCopper]]) {
            const line = create('span', '', label + ' '); line.append(moneyNode(value)); card.append(line);
          }
          card.append(create('small', '', `${Number.isFinite(trade.nearAskUnits) ? trade.nearAskUnits : 'Unknown'} units within +5% · ${trade.totalListed ?? '?'} total listed · source ${formatTime(trade.sellSnapshot)}. Verify the live book.`)); computed.append(card);
        }
        bubble.append(computed);
      }
      if (message.references?.length) {
        const sources = create('div', 'arb-chat-sources');
        for (const [i, reference] of message.references.entries()) sources.append(safeLink(reference.url, `[${i + 1}] ${reference.title}`));
        bubble.append(sources);
      }
      log.append(bubble);
    }
    if (entry.pending) { const pending = create('article', 'arb-chat-message arb-chat-user'); pending.append(create('strong', 'arb-chat-author', 'You'), create('div', 'arb-chat-text', entry.pending)); log.append(pending, create('p', 'arb-muted', 'Lusus is checking the item references and preparing a reply…')); }
    if (entry.error) { const error = create('p', 'arb-chat-error', entry.error); error.setAttribute('role', 'alert'); log.append(error); }
    if (!entry.messages.length && !entry.pending && !entry.error) log.append(create('p', 'arb-muted', 'Ask about crafting uses, demand, pricing, or how many units are worth buying.'));
    log.scrollTop = log.scrollHeight;
  }
  function render() {
    const focused = tabs.contains(document.activeElement) ? document.activeElement.dataset.researchItem : null; tabs.replaceChildren();
    for (const [id, entry] of entries) { const tab = button(entry.context.item.name, ''); tab.dataset.researchItem = id; tab.setAttribute('aria-pressed', String(id === selected)); tab.addEventListener('click', () => { selected = id; render(); onItemSelect(id); }); tabs.append(tab); }
    if (focused) tabs.querySelector(`[data-research-item="${focused}"]`)?.focus({ preventScroll: true });
    const entry = entries.get(selected); identity.textContent = entry ? entry.context.item.name : 'Choose an item'; marketDetails.hidden = !entry; fallback.hidden = !entry; facts.replaceChildren();
    if (entry) {
      if (question.value !== entry.question) question.value = entry.question;
      status.textContent = entry.loading ? 'Checking recorded prices, history, and near-price quantities…' : 'Market context ready. Replies use this dated snapshot and linked item references.';
      for (const [name, market] of Object.entries(entry.context.markets || {})) { const row = create('div', `market-${name}`); row.append(create('strong', '', NAMES[name]), create('span', '', price(market.ask)), create('small', '', `${market.depth?.units == null ? 'Unknown' : `${market.depth.exact ? '' : '≥'}${market.depth.units}`} near-price units · ${market.stock ?? '?'} total listed`)); facts.append(row); }
      updateBriefing();
    } else { status.textContent = 'Use the Lusus button beside an item name or in its detail view.'; question.value = ''; }
    updateActions(); renderChat();
  }
  async function checkConnection() {
    const generation=++connectionGeneration;
    clearTimeout(connectionTimer);
    connectionBusy = true; connectionText = 'Checking Lusus connection…'; updateActions();
    try {
      if (!endpoint) {
        const response = await fetch('assets/research-config.json?v=20261220-commerce1', { cache: 'no-cache', signal: AbortSignal.timeout(10000) }); if (!response.ok) throw new Error('The chat connection is not configured.');
        const config = researchEndpoint((await response.json()).endpoint); if(generation!==connectionGeneration)return;endpoint=config.endpoint;local=config.local;
        try {token=(local?sessionStorage:localStorage).getItem(local?SESSION_STORE:BROWSER_STORE)||'';}catch{}
        localDashboard.hidden=!local;
        if(local){setupLink.textContent='Local Lusus setup ↗';setupLink.href='https://github.com/kaan-ozkan/kaan-ozkan.github.io/blob/main/lusus/README.md';help.textContent='Local inference requires your explicit approval before starting the service. Conversation history is saved in this browser.';}
      }
      const response = await fetch(endpoint + '/health', { ...(local ? {targetAddressSpace:'loopback'} : {}), cache: 'no-store', signal: AbortSignal.timeout(10000) }); if (!response.ok) throw new Error('The chat service is unavailable.');
      const checkedHealth=await response.json();if(generation!==connectionGeneration)return;health=checkedHealth;if (health.service !== 'lusus') throw new Error('Unexpected chat service.');
      if (!health.configured) { authenticated = false; connection.open = true; connectionText = 'Lusus is not ready yet. '+(local?'The local service is stopped or loading. Starting it requires your confirmation.':health.status||'ZeroGPU setup or activation is pending. Your local GPU is not used.'); }
      else if (token) { await api('/session');if(generation!==connectionGeneration)return;authenticated = true; connectionText = local?'Unlocked for this browser tab. Replies use your local GPU.':'AI is active in this browser. Replies use hosted ZeroGPU; free quota and queues apply.'; connection.open = false; }
      else { authenticated = false; connection.open = true; connectionText = local?'Enter the private code from .local/lusus/access-code.txt. This connection uses the local service.':'Activate AI to chat with Lusus. Your choice is remembered in this browser. Replies use hosted ZeroGPU.'; }
    } catch (error) { if(generation!==connectionGeneration)return;authenticated = false; connection.open = true; connectionText = error instanceof TypeError ? (local?'The approved local service is unavailable or blocked by browser network permissions.':'The hosted Lusus service is unavailable. Check availability later; no local or paid fallback was started.') : error.message; if (error.code === 'unauthorized') { saveAccess('');if(!local)connectionText='Activate AI to continue.'; } }
    finally {
      if(generation!==connectionGeneration)return;
      connectionBusy = false; updateActions();
      if (!panel.hidden && health?.configured === false && health.status === 'loading local model' && connectionRetries++ < 20) connectionTimer = setTimeout(checkConnection, 3000);
    }
  }
  unlock.addEventListener('click', async () => {
    if (!health?.configured || connectionBusy) return; const candidate = local?accessInput.value.trim():''; if (local&&!candidate) { accessInput.focus(); return; }
    const generation=++connectionGeneration;connectionBusy = true; connectionText = local?'Unlocking chat…':'Activating AI…'; updateActions();
    try { const session=await api(local?'/session':'/activate', { candidate });if(generation!==connectionGeneration)return;const access=local?candidate:session.token;if(typeof access!=='string'||!access||access.length>240)throw new Error('AI activation did not complete. Try again.');saveAccess(access);authenticated = true;accessInput.value = '';connection.open = false;connectionText = local?'Unlocked for this browser tab. Replies use your local GPU.':'AI is active in this browser. Replies use hosted ZeroGPU; free quota and queues apply.';question.focus(); }
    catch (error) { if(generation===connectionGeneration){authenticated = false; connectionText = error.message;} }
    finally { if(generation===connectionGeneration){connectionBusy = false; updateActions();} }
  });
  accessInput.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); unlock.click(); } });
  recheck.addEventListener('click', checkConnection);
  lock.addEventListener('click', () => { ++connectionGeneration;connectionBusy=false;for (const entry of entries.values()) entry.controller?.abort(); saveAccess('');authenticated = false;connection.open = true;connectionText = local?'Chat locked. Enter the private access code to continue.':'AI is off in this browser. Activate AI whenever you want to chat.';updateActions(); });
  window.addEventListener('storage',event=>{if(!local&&endpoint&&event.key===BROWSER_STORE){for(const entry of entries.values())entry.controller?.abort();try{token=localStorage.getItem(BROWSER_STORE)||'';}catch{token=event.newValue||'';}authenticated=false;checkConnection();}});
  async function submit(event) {
    event?.preventDefault(); const entry = entries.get(selected); if (!entry || entry.busy || !authenticated || !health?.configured || !entry.question.trim()) return;
    let messages, scope;
    try {
      const route=requestedRoute(entry.question,entry.context.route.join('-'));
      if (route!==entry.context.route.join('-')) onRouteSelect(route);
      scope=requestContext(entry.context);messages = prepareMessages(entry.messages, entry.question, scope);
    } catch (error) { entry.error = error.message; renderChat(); return; }
    const submitted = messages.at(-1).text; entry.busy = true; entry.pending = submitted; entry.error = ''; entry.question = ''; entry.controller = new AbortController(); render();
    try {
      const reply = await api('/chat', { payload: {...scope, feeRoute:scope.route, briefing: analysisBriefing(entry.context), messages }, signal: AbortSignal.any([entry.controller.signal, AbortSignal.timeout(120000)]) });
      if (typeof reply.text !== 'string' || !reply.text.trim()) throw new Error('Lusus returned no reply.');
      const context=reply.context||scope;
      if (context.route && context.route!==scope.route && entry.context.route.join('-')===scope.route) onRouteSelect(context.route);
      entry.messages.push({ role: 'user', text: submitted, context }, { role: 'assistant', text: reply.text.slice(0, 10000), context, summarySource:reply.summarySource, references: Array.isArray(reply.references) ? reply.references.slice(0, 8) : [], calculations: Array.isArray(reply.calculations) ? reply.calculations.slice(0,3) : [] }); entry.messages = entry.messages.slice(-16);
    } catch (error) {
      if (!entry.question) entry.question = submitted; entry.error = error.name === 'AbortError' ? (local?'Reply stopped.':'Stopped waiting. The hosted request may continue until its time limit.') : error.message;
      if (error.code === 'unauthorized') { authenticated = false;saveAccess('');connection.open = true;connectionText = local?'The private access code needs to be entered again.':'Activate AI to continue.'; }
    } finally { entry.busy = false; entry.pending = null; entry.controller = null; persist(); if (entries.get(selected) === entry) render(); }
  }
  form.addEventListener('submit', submit); stop.addEventListener('click', () => { entries.get(selected)?.controller?.abort(); api('/cancel').catch(() => {}); });
  clear.addEventListener('click', () => { const entry = entries.get(selected); if (!entry || entry.busy) return; entry.messages = []; entry.error = ''; entry.question = DEFAULT_QUESTION; saved.delete(selected); persist(); render(); });
  question.addEventListener('input', () => { const entry = entries.get(selected); if (entry) { entry.question = question.value; updateBriefing(); updateActions(); clearTimeout(persistTimer); persistTimer = setTimeout(persist, 400); } });
  question.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); if (!send.disabled) form.requestSubmit(); } });
  copy.addEventListener('click', async () => { try { await navigator.clipboard.writeText(promptBox.value); status.textContent = 'Item briefing copied.'; } catch { fallback.open = true; promptBox.focus(); promptBox.select(); status.textContent = 'Select and copy the briefing below.'; } });
  const shell = document.querySelector('.shell');
  function syncMode() { const modal = !panel.hidden && matchMedia('(max-width:700px)').matches; panel.setAttribute('role', modal ? 'dialog' : 'complementary'); if (modal) panel.setAttribute('aria-modal', 'true'); else panel.removeAttribute('aria-modal'); if (shell) shell.inert = modal; }
  window.addEventListener('resize', syncMode);
  function hide() { persist(); panel.hidden = true; document.body.classList.remove('arb-research-open'); syncMode(); onLayout(); if (trigger?.isConnected) trigger.focus({ preventScroll: true }); }
  close.addEventListener('click', hide);
  panel.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); hide(); }
    if (event.key === 'Tab' && matchMedia('(max-width:700px)').matches) { const focusable = [...panel.querySelectorAll('button,a[href],textarea,input,summary')].filter(node => !node.disabled && node.getClientRects().length), first = focusable[0], last = focusable.at(-1); if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); } else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); } }
  });
  checkConnection();
  return {
    get isOpen() { return !panel.hidden; },
    get selectedItemId() { return selected ?? [...saved.keys()].at(-1) ?? null; },
    open(context = null, opener = null) {
      trigger = opener || document.activeElement;
      if (context) {
        selected = context.item.id;
        if (!entries.has(selected) && entries.size >= 8) { const removable = [...entries.keys()].find(id => !entries.get(id).busy); if (removable != null) entries.delete(removable); }
        const prior = entries.get(selected), stored = saved.get(selected);
        if (prior) { prior.context = context; prior.loading = true; }
        else entries.set(selected, { context, question: typeof stored?.question === 'string' ? stored.question.slice(0, 2000) : (selected === 0 ? 'What opportunities and risks stand out in the latest snapshot on my selected route?' : DEFAULT_QUESTION), messages: stored?.messages || [], loading: true, busy: false, error: '', pending: null });
      }
      panel.hidden = false; document.body.classList.add('arb-research-open'); render(); syncMode(); onLayout(); (context ? question : close).focus({ preventScroll: true });
    },
    update(context, loading = false) { const entry = entries.get(context.item.id); if (!entry) return; entry.context = context; entry.loading = loading; if (selected === context.item.id) render(); },
    hide,
  };
}
