import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const data = resolve(process.env.EXPENSE_DEMO_DATA ?? 'expense-demo-data');
await mkdir(data, { recursive: true, mode: 0o700 });
const stylesheet = await readFile(new URL('./style.css', import.meta.url));
const categories = ['Meal', 'Transport', 'Supplies'];
const recordName = /^[a-f0-9-]{36}$/;
const draftIdPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const period = { firstDay: '2026-01-01', lastDay: '2026-12-31' };
const build = 'expense-demo-v1';
const currency = new Intl.NumberFormat('en-HK', { style: 'currency', currency: 'HKD', currencyDisplay: 'code' });

function escape(value) {
  return String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function page(title, content) {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(title)} · Expense Desk</title>
<link rel="stylesheet" href="/style.css"></head>
<body><header><a href="/">Expense Desk</a><nav aria-label="Expense workflows"><a href="/expenses/new">New draft</a><a href="/expenses">Saved drafts</a><a href="/expenses/find">Find a draft</a></nav></header>
<main>${content}</main>
<footer>Practice environment · Build <code>${build}</code> · Synthetic data only</footer></body></html>`;
}

function send(res, status, title, content) {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; style-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
  });
  res.end(page(title, content));
}

function draftForm(input = {}, errors = []) {
  return `<h1>Create an expense draft</h1><p>Enter a practice expense. Saving a draft keeps it available in Saved drafts.</p>
    ${errors.length ? `<div role="alert"><h2>Check your expense details</h2><ul>${errors.map(error => `<li>${escape(error)}</li>`).join('')}</ul></div>` : ''}
    <form action="/expenses/save" method="post">
      <label for="reference">Expense reference</label>
      <input id="reference" name="reference" value="${escape(input.reference)}" maxlength="72" required>
      <label for="category">Category</label>
      <select id="category" name="category" required>
        <option value="">Choose a category</option>
        ${categories.map(item => `<option${item === input.category ? ' selected' : ''}>${item}</option>`).join('')}
      </select>
      <label for="amount">Amount (HKD)</label>
      <input id="amount" name="amount" inputmode="decimal" value="${escape(input.amount)}" required>
      <label for="date">Expense date</label>
      <input id="date" name="date" type="date" min="${period.firstDay}" max="${period.lastDay}" value="${escape(input.date)}" required>
      <label for="justification">Business explanation (if required)</label>
      <textarea id="justification" name="justification" rows="3" maxlength="500">${escape(input.justification)}</textarea>
      <button type="submit">Save draft</button>
    </form>`;
}

function detail(record, saved = false) {
  return `<h1>${saved ? 'Draft saved' : 'Expense draft'}</h1>
    <dl><dt>Draft ID</dt><dd>${escape(record.id)}</dd>
    <dt>Status</dt><dd>Draft</dd><dt>Expense reference</dt><dd>${escape(record.reference)}</dd>
    <dt>Category</dt><dd>${escape(record.category)}</dd>
    <dt>Amount</dt><dd>${escape(currency.format(record.cents / 100))}</dd>
    <dt>Expense date</dt><dd>${escape(record.date)}</dd>
    <dt>Business explanation</dt><dd>${escape(record.justification || 'Not provided')}</dd></dl>
    <div class="links"><a href="/expenses">View saved drafts</a><a href="/expenses/${encodeURIComponent(record.id)}">Open this draft</a></div>`;
}

function findForm() {
  return `<h1>Find a draft</h1><p>Enter the Draft ID shown after saving.</p>
    <form method="get" action="/expenses/lookup">
      <label for="draft-id">Draft ID</label>
      <input id="draft-id" name="draftId" maxlength="36" required>
      <button type="submit">Find draft</button>
    </form>`;
}

async function formInput(req) {
  let byteCount = 0;
  const chunks = [];
  for await (const chunk of req) {
    byteCount += chunk.length;
    if (byteCount > 16 * 1024) return null;
    chunks.push(chunk);
  }
  const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
  return Object.fromEntries(['reference', 'category', 'amount', 'date', 'justification'].map(name => [name, (form.get(name) ?? '').trim()]));
}

function validate(input) {
  const errors = [];
  const parts = /^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(input.amount);
  const cents = parts ? Number(parts[1]) * 100 + Number((parts[2] || '').padEnd(2, '0')) : 0;
  if (!input.reference || input.reference.length > 72) errors.push('Provide an expense reference of 1 to 72 characters.');
  if (!categories.includes(input.category)) errors.push('Choose one of the available categories.');
  if (!cents) errors.push('Enter an amount greater than zero with up to two decimal places.');
  const date = new Date(input.date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date) || !Number.isFinite(date.valueOf()) ||
      date.toISOString().slice(0, 10) !== input.date || input.date < period.firstDay || input.date > period.lastDay) {
    errors.push('Enter an expense date in the 2026 practice period.');
  }
  if (input.justification.length > 500) errors.push('Use at most 500 characters for the business explanation.');
  if (input.category === 'Meal' && cents >= 30_000 && !input.justification) {
    errors.push('Enter a business explanation for this meal expense.');
  }
  return { errors, cents };
}

async function getRecord(id) {
  try {
    return JSON.parse(await readFile(join(data, id + '.json'), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://expenses');
    const path = url.pathname;
    if (req.method === 'GET' && path === '/health') {
      res.writeHead(200).end('ready');
      return;
    }
    if (req.method === 'GET' && path === '/style.css') {
      res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' }).end(stylesheet);
      return;
    }
    if (req.method === 'GET' && path === '/') {
      return send(res, 200, 'Expense Desk', '<div class="welcome"><h1>Expense drafts</h1><p>Prepare and revisit expense claims in the practice workspace.</p><div class="links"><a href="/expenses/new">Create a new expense draft</a><a href="/expenses">Browse saved drafts</a></div></div>');
    }
    if (req.method === 'GET' && path === '/expenses/new') return send(res, 200, 'New expense draft', draftForm());
    if (req.method === 'GET' && path === '/expenses/find') return send(res, 200, 'Find a draft', findForm());
    if (req.method === 'GET' && path === '/expenses/lookup') {
      const id = url.searchParams.get('draftId');
      const record = url.searchParams.size === 1 && draftIdPattern.test(id ?? '') && await getRecord(id);
      return record?.id === id ? send(res, 200, 'Expense draft', detail(record)) :
        send(res, 404, 'Draft unavailable', '<h1>Draft unavailable</h1><p>No draft matches that ID.</p>');
    }
    if (req.method === 'GET' && path === '/expenses') {
      const records = await Promise.all((await readdir(data)).filter(name => recordName.test(name.slice(0, -5)) && name.endsWith('.json')).map(name => getRecord(name.slice(0, -5))));
      const rows = records.filter(Boolean).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      const content = rows.length
        ? `<table><thead><tr><th scope="col">Expense reference</th><th scope="col">Amount</th><th scope="col">Status</th></tr></thead><tbody>${rows.map(record => `<tr><td><a href="/expenses/${escape(record.id)}">${escape(record.reference)}</a></td><td>${escape(currency.format(record.cents / 100))}</td><td>Draft</td></tr>`).join('')}</tbody></table>`
        : '<p>There are no saved drafts yet.</p>';
      return send(res, 200, 'Saved drafts', `<h1>Saved drafts</h1>${content}`);
    }
    if (req.method === 'GET' && path.startsWith('/expenses/') && recordName.test(path.slice(10))) {
      const record = await getRecord(path.slice(10));
      if (record) return send(res, 200, 'Expense draft', detail(record));
    }
    if (req.method === 'POST' && path === '/expenses/save') {
      if (!(req.headers['content-type'] || '').startsWith('application/x-www-form-urlencoded')) {
        return send(res, 415, 'Unsupported form encoding', '<h1>Unsupported form encoding</h1>');
      }
      const input = await formInput(req);
      if (!input) return send(res, 413, 'Form too large', '<h1>Form too large</h1>');
      const validation = validate(input);
      if (validation.errors.length) return send(res, 422, 'Check your expense details', draftForm(input, validation.errors));
      const record = { ...input, cents: validation.cents, id: randomUUID(), createdAt: new Date().toISOString() };
      const candidate = join(data, record.id + '.tmp');
      await writeFile(candidate, JSON.stringify(record) + '\n', { flag: 'wx', mode: 0o600 });
      await rename(candidate, join(data, record.id + '.json'));
      return send(res, 201, 'Draft saved', detail(record, true));
    }
    return send(res, 404, 'Page unavailable', '<h1>Page unavailable</h1>');
  } catch {
    if (!res.headersSent) send(res, 500, 'Expense Desk unavailable', '<h1>Expense Desk unavailable</h1>');
    else res.end();
  }
});

if (process.send && process.env.ASTRA_PERSONAL_MODE === '1') {
  const { managedShutdown } = await import('../../personal/managed.mjs');
  managedShutdown(() => new Promise(resolve => server.close(resolve)));
  server.once('listening', () => process.send({ type: 'ready', port: server.address().port }));
}
server.listen(Number(process.env.EXPENSE_DEMO_PORT || 8787), process.env.EXPENSE_DEMO_HOST || '127.0.0.1');
