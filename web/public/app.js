// Tester console page. Plain JS, no build. Talks only to same-origin /api/*.
'use strict';

const $ = (id) => document.getElementById(id);
const STATE_EVERY_MS = 2000;
const RESULTS_EVERY_MS = 10000;
let meta = null;
let readers = [];
let lastState = null;
let lastResults = [];
let busy = false;

function store(key, value) {
  try { if (value === undefined) return localStorage.getItem(key); localStorage.setItem(key, value); } catch { return null; }
  return null;
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null) node.append(c);
  return node;
}

let toastTimer;
function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 4000);
}

async function api(path, body) {
  const res = await fetch(path, body === undefined ? { cache: 'no-store' } : {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-tcl-request': '1' },
    body: JSON.stringify(body),
  });
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON */ }
  if (!res.ok) throw new Error(data?.error?.message ?? `Request failed (${res.status})`);
  return data;
}

function timeText(iso) {
  const d = new Date(iso);
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : d.toLocaleString();
}

const OUTCOME_TONE = { approved: 'ok', refunded: 'ok', authorized: 'wait', refund_pending: 'wait', canceled: 'idle' };
const OUTCOME_TEXT = { refund_pending: 'refund pending', refund_failed: 'refund failed' };

// A payment can be refunded from the page unless a refund is done or on its way.
function refundable(paymentIntent) {
  return !lastResults.some((r) => r.paymentIntent === paymentIntent && (r.outcome === 'refunded' || r.outcome === 'refund_pending'));
}

function refundButton(paymentIntent, amountText) {
  return el('button', { type: 'button', class: 'mini', onclick: (e) => refund(paymentIntent, amountText, e.currentTarget) }, 'Refund');
}

function codeText(p) {
  return [p.code, p.declineCode && p.declineCode !== p.code ? p.declineCode : null].filter(Boolean).join(' / ');
}

// ---------- tabs ----------
function selectTab(name) {
  for (const t of ['terminal', 'online']) {
    $(`tab-${t}`).setAttribute('aria-selected', String(t === name));
    $(`panel-${t}`).hidden = t !== name;
  }
  store('tcl.tab', name);
}

// ---------- readers ----------
function currentReader() {
  return $('reader').value;
}

function renderReaders() {
  const sel = $('reader');
  const keep = currentReader() || store('tcl.reader');
  sel.replaceChildren(...readers.map((r) =>
    el('option', { value: r.id, selected: r.id === keep }, `${r.label}${r.simulated ? ' (simulated)' : ''}${r.busy ? ' - payment waiting' : ''}${r.online ? '' : ' - offline'}`)));
  if (!readers.some((r) => r.id === keep) && readers[0]) sel.value = readers[0].id;
}

async function loadReaders() {
  readers = (await api('/api/readers')).readers;
  renderReaders();
}

// ---------- state ----------
function renderState(s) {
  const box = $('state');
  const r = s.reader;
  const p = s.payment;
  const head = el('div', { class: 'meta' }, `${r.simulated ? 'Simulated reader' : 'Physical reader'} - ${r.online ? 'online' : 'offline'}`);

  let body;
  if (s.waiting && p) {
    body = [
      el('span', { class: 'pill wait' }, 'Waiting for a card'),
      el('div', { class: 'amount' }, p.amountText),
      el('div', { class: 'meta' }, `${p.description ?? 'Payment'} - started ${timeText(p.createdAt)}`),
      s.prediction ? el('p', {}, el('strong', {}, `Amount ends in .${s.prediction.ending}: `), s.prediction.outcome) : null,
    ];
  } else if (p && s.action && s.action.status !== 'in_progress') {
    const ok = s.action.status === 'succeeded' && p.status === 'succeeded';
    // Manual capture: the card was approved, the website still has to capture the money.
    const authorized = p.status === 'requires_capture';
    body = [
      el('span', { class: `pill ${ok ? 'ok' : authorized ? 'wait' : 'bad'}` }, ok ? 'Approved' : authorized ? 'Authorized, waiting for capture' : 'Not approved'),
      el('div', { class: 'amount' }, p.amountText),
      el('div', { class: 'meta' }, [codeText(p) || s.action.failureCode, timeText(p.createdAt)].filter(Boolean).join(' - ')),
      el('p', { class: 'muted' }, authorized
        ? 'The website captures or releases this payment. Refunds are possible once it is captured.'
        : 'Last result on this reader. Start a new checkout on the website to test again.'),
      ok && refundable(p.id) ? refundButton(p.id, p.amountText) : null,
    ];
  } else {
    body = [
      el('span', { class: 'pill idle' }, 'No payment waiting'),
      el('p', { class: 'muted' }, 'Start a checkout on the website that uses this reader. It shows up here within 2 seconds.'),
    ];
  }
  box.replaceChildren(head, ...body.filter(Boolean));

  $('sim-controls').hidden = !r.simulated;
  $('phys-help').hidden = r.simulated;
  for (const b of $('buttons').querySelectorAll('button')) b.disabled = busy || !s.waiting;
  $('cancel').disabled = busy || !s.waiting;
}

async function refreshState() {
  const id = currentReader();
  if (!id) return;
  try {
    const s = await api(`/api/readers/${encodeURIComponent(id)}/state`);
    if (id !== currentReader()) return;
    const was = lastState;
    lastState = s;
    renderState(s);
    // A payment finished: refresh the shared results list and the reader list.
    if (was?.waiting && !s.waiting) { refreshResults(); loadReaders().catch(() => {}); }
  } catch (err) {
    $('state').replaceChildren(el('span', { class: 'pill bad' }, 'Cannot read the reader'), el('p', { class: 'muted' }, err.message));
  }
}

// ---------- actions ----------
async function present(scenario, label) {
  if (busy) return;
  busy = true;
  renderState(lastState);
  try {
    await api(`/api/readers/${encodeURIComponent(currentReader())}/present`, { scenario });
    toast(`${label}: card presented`);
  } catch (err) {
    toast(err.message);
  } finally {
    busy = false;
    setTimeout(refreshState, 800);
  }
}

// Confirm step for actions the website will notice. Resolves true on the "yes" button.
function ask(title, text, yesLabel) {
  $('confirm-title').textContent = title;
  $('confirm-text').textContent = text;
  $('confirm-yes').textContent = yesLabel;
  const dlg = $('confirm');
  dlg.returnValue = '';
  dlg.showModal();
  return new Promise((resolve) => dlg.addEventListener('close', () => resolve(dlg.returnValue === 'yes'), { once: true }));
}

async function cancelPayment() {
  const p = lastState?.payment;
  if (!p || !lastState.waiting) return;
  if (!await ask('Cancel this payment?', `${p.amountText} will be cleared from the reader. The website will show this payment as failed.`, 'Cancel payment')) return;
  try {
    await api(`/api/readers/${encodeURIComponent(currentReader())}/cancel`, {});
    toast('Payment cleared from the reader');
  } catch (err) {
    toast(err.message);
  }
  refreshState();
}

async function refund(paymentIntent, amountText, button) {
  if (!await ask('Refund this payment?', `${amountText} goes back to the test card. The website will see this payment as refunded.`, 'Refund')) return;
  button.disabled = true;
  try {
    const out = await api(`/api/payments/${encodeURIComponent(paymentIntent)}/refund`, {});
    toast(`Refund of ${out.amountText} sent. The result shows under Recent results.`);
  } catch (err) {
    toast(err.message);
    button.disabled = false;
  }
  refreshResults();
}

// ---------- results ----------
async function refreshResults() {
  try {
    const { results } = await api('/api/results');
    lastResults = results;
    const list = $('results');
    if (!results.length) { list.replaceChildren(el('li', { class: 'muted' }, 'No card-reader payments yet.')); return; }
    list.replaceChildren(...results.map((r) => el('li', {},
      el('span', {}, el('span', { class: `pill ${OUTCOME_TONE[r.outcome] ?? 'bad'}` }, OUTCOME_TEXT[r.outcome] ?? r.outcome), ' ', r.amountText),
      el('span', { class: 'when' }, timeText(r.at)),
      el('span', { class: 'why' }, [codeText(r), r.description].filter(Boolean).join(' - ') || ' '),
      r.outcome === 'approved' && refundable(r.paymentIntent) ? refundButton(r.paymentIntent, r.amountText) : null)));
  } catch (err) {
    $('results').replaceChildren(el('li', { class: 'muted' }, err.message));
  }
}

// ---------- online cards ----------
function renderOnline() {
  $('rules').replaceChildren(...meta.online.rules.map((r) => el('li', {}, r)));
  $('online').replaceChildren(...meta.online.groups.map((g) => [
    el('h2', {}, g.title),
    el('ul', { class: 'cards' }, g.cards.map((c) => el('li', { class: c.kind },
      el('button', { type: 'button', 'aria-label': `Copy ${c.label} card number`, onclick: () => copy(c.number, c.label) },
        el('span', { class: 'num' }, groupDigits(c.number)),
        el('span', { class: 'lbl' }, c.label),
        el('span', { class: 'res' }, c.result))))),
  ]).flat());
}

// Amex (15 digits) is printed 4-6-5; others in groups of 4.
function groupDigits(n) {
  return n.length === 15 ? `${n.slice(0, 4)} ${n.slice(4, 10)} ${n.slice(10)}` : n.replace(/(\d{4})(?=\d)/g, '$1 ');
}

async function copy(number, label) {
  try {
    await navigator.clipboard.writeText(number);
    toast(`${label} copied`);
  } catch {
    toast(`Copy failed. Number: ${number}`);
  }
}

// ---------- start ----------
async function start() {
  $('tab-terminal').addEventListener('click', () => selectTab('terminal'));
  $('tab-online').addEventListener('click', () => selectTab('online'));
  if (store('tcl.tab') === 'online') selectTab('online');

  try {
    meta = await api('/api/meta');
  } catch (err) {
    $('state').replaceChildren(el('span', { class: 'pill bad' }, 'Cannot start'), el('p', {}, err.message));
    return;
  }
  $('who').textContent = meta.email;
  $('buttons').replaceChildren(...meta.buttons.map((b, i) =>
    el('button', { type: 'button', class: `${b.tone}${i === 0 ? ' wide' : ''}`, disabled: true, onclick: () => present(b.scenario, b.label) }, b.label)));
  $('endings').replaceChildren(...meta.endings.map((e) => el('tr', {}, el('td', {}, `.${e.ending}`), el('td', {}, e.outcome))));
  $('cancel').addEventListener('click', cancelPayment);
  $('reader').addEventListener('change', () => { store('tcl.reader', currentReader()); lastState = null; refreshState(); });
  renderOnline();

  try { await loadReaders(); } catch (err) { $('state').replaceChildren(el('span', { class: 'pill bad' }, 'Cannot list readers'), el('p', {}, err.message)); }
  refreshState();
  refreshResults();
  // Poll only while the page is visible, to keep Stripe calls low.
  setInterval(() => { if (document.visibilityState === 'visible' && !$('panel-terminal').hidden) refreshState(); }, STATE_EVERY_MS);
  setInterval(() => { if (document.visibilityState === 'visible' && !$('panel-terminal').hidden) refreshResults(); }, RESULTS_EVERY_MS);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { refreshState(); refreshResults(); } });
}

start();
