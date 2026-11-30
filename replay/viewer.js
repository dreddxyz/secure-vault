'use strict';

const evidence = JSON.parse(document.getElementById('evidence').textContent);
const byId = (id) => document.getElementById(id);
const theme = byId('theme');
theme.value = document.documentElement.dataset.theme || 'system';
theme.addEventListener('change', () => {
  const root = document.documentElement;
  if (theme.value === 'system') delete root.dataset.theme;
  else root.dataset.theme = theme.value;
  try {
    if (theme.value === 'system') localStorage.removeItem('vault-replay.theme');
    else localStorage.setItem('vault-replay.theme', theme.value);
  } catch { /* The selection still applies for this session. */ }
});

let scenario = evidence.cases[0];
let position = scenario.focus;
let timer = null;

function quantity(wei) {
  const n = BigInt(wei);
  if (scenario.unit === 'wei') return n.toString();
  const scale = 10n ** 18n;
  const fraction = (n % scale).toString().padStart(18, '0').replace(/0+$/, '');
  return (n / scale).toString() + (fraction ? '.' + fraction : '');
}

function amount(wei) {
  return quantity(wei) + ' ' + scenario.unit;
}

function actionLabel(event) {
  if (event.action === 'fund') return 'Deposit ' + event.amount + ' ' + scenario.unit;
  return event.action === 'collect' ? 'Collect payout' : 'Read balances';
}

function explanation(event) {
  const { original, fresh } = event;
  if (event.action === 'fund') {
    const first = BigInt(original.vested) - BigInt(original.vestedBefore);
    const second = BigInt(fresh.vested) - BigInt(fresh.vestedBefore);
    if (first === second) return 'Both vaults recorded this deposit. It adds ' + amount(first) + ' to each vested balance immediately.';
    return 'This deposit immediately unlocks ' + amount(first) + ' on the original clock and ' + amount(second) + ' on the new clock.';
  }
  if (event.action === 'collect') {
    const previous = scenario.events[position - 1];
    const payout = (key) => event[key].outcome === 'nothing due' ? 'returned NothingDue' :
      'paid ' + amount(BigInt(event[key].paid) - BigInt(previous?.[key].paid ?? 0));
    return 'The original vault ' + payout('original') + '. The per-deposit vault ' + payout('fresh') + '.';
  }
  return 'Cumulative entitlement is ' + amount(original.vested) + ' on the original clock and ' + amount(fresh.vested) + ' on the per-deposit clock.';
}

function cell(row, value, className) {
  const td = row.insertCell();
  if (className) td.className = className;
  td.textContent = value;
  return td;
}

function buildLedger() {
  const body = byId('ledger');
  body.replaceChildren();
  scenario.events.forEach((event, index) => {
    const row = body.insertRow();
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'step-button';
    button.textContent = String(index + 1).padStart(2, '0');
    button.setAttribute('aria-label', 'Inspect step ' + (index + 1) + ', ' + actionLabel(event));
    cell(row, '').append(button);
    cell(row, event.day);
    cell(row, actionLabel(event));
    cell(row, amount(event.original.due), 'num');
    cell(row, amount(event.fresh.due), 'num');
    row.addEventListener('click', () => selectStep(index));
  });
}

function drawChart() {
  const canvas = byId('chart');
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height) return;
  const ratio = Math.min(window.devicePixelRatio || 1, 3);
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const c = canvas.getContext('2d');
  c.scale(ratio, ratio);
  const left = width < 400 ? 45 : 54, right = width - 13, top = 19, bottom = height - 27;
  const { events, unit } = scenario;
  const units = (s) => Number(s) / (unit === 'ETH' ? 1e18 : 1);
  const peak = Math.max(...events.map((e) => Math.max(units(e.original.vested), units(e.fresh.vested)))) || 1;
  const magnitude = 10 ** Math.floor(Math.log10(peak / 4));
  let spacing = ([1, 2, 5, 10].find((v) => v * magnitude >= peak / 4) ?? 10) * magnitude;
  if (unit === 'wei') spacing = Math.max(1, spacing);
  const ticks = Math.ceil(peak / spacing), maximum = ticks * spacing;
  const lastDay = Math.max(1, events.at(-1).day);
  const x = (day) => left + day / lastDay * (right - left);
  const y = (value) => bottom - value / maximum * (bottom - top);
  const axisLabel = (n) => new Intl.NumberFormat('en', { maximumSignificantDigits: 3, notation: n >= 1e5 || (n > 0 && n < 0.01) ? 'scientific' : 'standard' }).format(n);
  c.font = '11px Consolas, monospace';
  c.textAlign = 'right';
  c.fillStyle = '#b2c9bc';
  c.fillText(unit, left - 9, 10);
  for (let i = 0; i <= ticks; i++) {
    const at = y(i * spacing);
    c.strokeStyle = '#37534a';
    c.beginPath(); c.moveTo(left, at); c.lineTo(right, at); c.stroke();
    c.fillText(axisLabel(i * spacing), left - 9, at + 4);
  }
  const dayTicks = [...new Set([0, Math.round(lastDay / 3), Math.round(lastDay * 2 / 3), lastDay])];
  for (const day of dayTicks) {
    c.textAlign = day === lastDay ? 'right' : day === 0 ? 'left' : 'center';
    c.fillText('Day ' + day, x(day), height - 6);
  }
  function points(policy) {
    return events.flatMap((e) => [
      [x(e.day), y(units(e[policy].vestedBefore))],
      [x(e.day), y(units(e[policy].vested))],
    ]);
  }
  function path(points) {
    c.beginPath();
    points.forEach(([px, py], i) => i ? c.lineTo(px, py) : c.moveTo(px, py));
  }
  const first = points('original'), second = points('fresh');
  path([...first, ...second.toReversed()]);
  c.closePath(); c.fillStyle = 'rgba(172,218,177,.12)'; c.fill();
  const current = events[position], marker = x(current.day);
  c.strokeStyle = '#91a99d';
  c.setLineDash([2, 4]); path([[marker, top - 4], [marker, bottom]]); c.stroke();
  for (const [line, color, dashed] of [[first, '#9ae5be', false], [second, '#ffc28d', true]]) {
    c.strokeStyle = color; c.lineWidth = 2.8; c.lineJoin = 'round';
    c.setLineDash(dashed ? [6, 4] : []);
    path(line); c.stroke();
    const [px, py] = line[position * 2 + 1];
    c.setLineDash([]); c.beginPath();
    if (dashed) { c.moveTo(px, py - 4.5); c.lineTo(px + 4.5, py); c.lineTo(px, py + 4.5); c.lineTo(px - 4.5, py); c.closePath(); }
    else c.arc(px, py, 6.5, 0, Math.PI * 2);
    c.fillStyle = '#142e2a'; c.fill(); c.lineWidth = 2.2; c.stroke();
  }
}

function render() {
  const event = scenario.events[position];
  byId('step-count').textContent = 'Step ' + (position + 1) + ' of ' + scenario.events.length;
  byId('day').textContent = 'Day ' + event.day;
  byId('event-title').textContent = actionLabel(event);
  byId('event-note').textContent = explanation(event);
  for (const key of ['original', 'fresh']) {
    const small = document.createElement('small');
    small.textContent = scenario.unit;
    byId(key + '-due').replaceChildren(document.createTextNode(quantity(event[key].due) + ' '), small);
  }
  byId('scrub').value = String(position + 1);
  byId('scrub').setAttribute('aria-valuetext', 'Step ' + (position + 1) + ', day ' + event.day);
  byId('prev').disabled = position === 0;
  byId('next').disabled = position === scenario.events.length - 1;
  Array.from(byId('ledger').rows).forEach((row, i) => {
    row.classList.toggle('selected', i === position);
    if (i === position) row.querySelector('button').setAttribute('aria-current', 'step');
    else row.querySelector('button').removeAttribute('aria-current');
  });
  byId('exact').replaceChildren();
  for (const [key, label] of Object.entries({ funded: 'Deposited', vestedBefore: 'Vested before action', vested: 'Vested after action', paid: 'Released', received: 'Recipient balance', due: 'Available', held: 'Vault balance', outcome: 'Call outcome' })) {
    const row = byId('exact').insertRow();
    cell(row, label); cell(row, event.original[key], 'num'); cell(row, event.fresh[key], 'num');
  }
  drawChart();
}

function stop() {
  clearInterval(timer);
  timer = null;
  byId('play').textContent = '▶ Play';
}

function selectStep(index, playing = false) {
  if (!playing) stop();
  byId('export-note').hidden = true;
  position = Math.max(0, Math.min(scenario.events.length - 1, index));
  history.replaceState(null, '', '#' + scenario.id + '/' + (position + 1));
  render();
}

function selectCase(selected, index) {
  scenario = selected;
  byId('scenario').value = scenario.id;
  byId('title').textContent = scenario.title;
  byId('description').textContent = scenario.description;
  byId('term').textContent = scenario.termDays + '-day term';
  byId('scrub').max = String(scenario.events.length);
  buildLedger();
  selectStep(index ?? scenario.focus);
}

function route() {
  const [id, step] = location.hash.slice(1).split('/');
  const found = evidence.cases.find((c) => c.id === id);
  if (found) selectCase(found, /^[1-9]\d*$/.test(step) ? Number(step) - 1 : found.focus);
  else if (id !== 'method' || !byId('ledger').rows.length) selectCase(scenario, scenario.focus);
}

for (const s of evidence.cases) byId('scenario').add(new Option(s.title, s.id));
byId('scenario').addEventListener('change', (e) => selectCase(evidence.cases.find((s) => s.id === e.target.value)));
byId('scrub').addEventListener('input', (e) => selectStep(Number(e.target.value) - 1));
byId('prev').addEventListener('click', () => selectStep(position - 1));
byId('next').addEventListener('click', () => selectStep(position + 1));
byId('play').addEventListener('click', () => {
  if (timer !== null) return stop();
  if (position === scenario.events.length - 1) selectStep(0);
  byId('play').textContent = 'Ⅱ Pause';
  timer = setInterval(() => {
    selectStep(position + 1, true);
    if (position === scenario.events.length - 1) stop();
  }, 1350);
});
function download(filename, contents, type) {
  const link = document.createElement('a');
  const url = URL.createObjectURL(new Blob([contents], { type }));
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

byId('export').addEventListener('click', () => {
  stop();
  const name = 'Replay-' + scenario.id + '-' + (position + 1) + '.t.sol';
  download(name, checkpointTest(scenario, position), 'text/plain');
  byId('export-note').textContent = 'Save the file in this repo’s test/ folder. Run forge test --match-path test/' + name;
  byId('export-note').hidden = false;
});
byId('download').addEventListener('click', () => {
  const receipt = { format: evidence.format, contractSha256: evidence.contractSha256, caseSha256: scenario.sha256,
    scenario: scenario.id, termDays: scenario.termDays, unit: scenario.unit, step: position + 1,
    actions: scenario.events.slice(0, position + 1).map(({ day, action, amount }) => ({ day, action, amount })),
    result: scenario.events[position] };
  download(scenario.id + '-step-' + (position + 1) + '.json', JSON.stringify(receipt, null, 2) + '\n', 'application/json');
});
window.addEventListener('hashchange', route);
document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });
new ResizeObserver(drawChart).observe(byId('chart').parentElement);
route();
