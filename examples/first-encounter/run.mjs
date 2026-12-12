import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';

const goals = JSON.parse(readFileSync(new URL('./facts/goals.json', import.meta.url), 'utf8'));

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const plotRows = [
  { key: 'GL-481', plot: 'Cedar', state: 'silver scale', quarantine: 'No', assignment: 'mineral oil' },
  { key: 'GL-418', plot: 'Birch', state: 'root wilt', quarantine: 'No', assignment: 'root pruning' },
  { key: 'GL-814', plot: 'Alder', state: 'leaf rust', quarantine: 'Yes', assignment: 'copper soap' }
];

function leaf(title, body) {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>${title} | Trial plots</title>
<style>body{background:#f7f9f3;color:#183c2f;font:18px system-ui;margin:4em auto;width:45em}header{border-block:1px solid #93a696;padding:1em 0;color:#466756}h1{font:normal 2.5em Georgia}a{color:#075c50}table{width:100%;border-collapse:collapse;background:white}td,th{padding:1em;text-align:left;border-bottom:1px solid #d5e0ca}dt{margin-top:1.4em;font-weight:600}dd{margin:0;padding:.4em 0}</style>
<header>Municipal nursery · Field observer · 12 December 2026</header><main><h1>${title}</h1>${body}</main></html>`;
}

function nursery(id, method, path) {
  if (method !== 'GET') return [405, 'Read only'];
  if (path === '/plots') {
    const rows = plotRows.map(row =>
      `<tr><td>${row.key}</td><td>${row.plot}</td><td><a href="/plots/${row.key}">Inspect</a></td></tr>`
    ).join('');
    const headings = '<thead><tr><th>Specimen</th><th>Plot</th><th>Current inspection</th></tr></thead>';
    return [200, leaf('Trial plots', `<table>${headings}<tbody>${rows}</tbody></table>`)];
  }
  const row = plotRows.find(r => path === '/plots/' + r.key);
  if (!row) return [404, 'Unknown specimen'];
  const title = id === 'H5' ? 'Care prescribed' : 'Assigned intervention';
  const body = `<dl><dt>Specimen</dt><dd>${row.key}</dd><dt>Condition</dt><dd>${row.state}</dd>`
    + `<dt>Quarantined</dt><dd>${row.quarantine}</dd><dt>${title}</dt><dd>${row.assignment}</dd></dl>`
    + '<a href="/plots">Return to plots</a>';
  return [200, leaf('Specimen inspection', body)];
}

function kiln(title, body) {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>${title} | Studio kiln</title>
<style>body{font:17px system-ui;background:#fbf3e7;color:#382c29;margin:0}aside{font-weight:700;background:#632f1e;color:#feeedd;padding:24px 9vw;letter-spacing:.07em}article{width:35em;margin:3em auto;padding:2em;background:white;border-left:6px solid #ba643b}h1{margin-top:0}label,input,button{display:block;font:inherit}input{padding:.5em;margin:.3em 0 1.5em}button{background:#914229;color:#fff;padding:.8em;border:0}a{color:#81380d;display:inline-block;margin-top:2em}td,th{padding:.6em;border-bottom:1px solid #dbcdc4;text-align:left}</style>
<aside>KILN HOUSE &nbsp; / &nbsp; Studio member</aside><article><h1>${title}</h1>${body}</article></html>`;
}

function allocation(row) {
  return `<table><tr><th scope="row">Allocation ID</th><td>${row.id}</td></tr><tr><th scope="row">Batch code</th><td>${row.batch}</td></tr><tr><th scope="row">Pieces</th><td>${row.pieces}</td></tr></table>`;
}

function studio(id, method, path, query, fields, state) {
  if (method === 'GET' && path === '/firing') {
    const form = '<form method="post" action="/firing">'
      + '<label for="b">Batch code</label><input id="b" name="batch" required>'
      + '<label for="n">Pieces</label><input id="n" type="number" name="pieces" required>'
      + '<button>Request allocation</button></form>';
    return [200, kiln('Community firing', form)];
  }
  if (method === 'GET' && path === '/firing/records') {
    if (!query.size) {
      const form = '<form method="get" action="/firing/records"><label for="r">Allocation ID</label>'
        + '<input id="r" name="id" required><button>Retrieve</button></form>';
      return [200, kiln('Retrieve an allocation', form)];
    }
    const row = state.allocations.find(r => r.id === query.get('id'));
    return row ? [200, kiln('Firing allocation', allocation(row))] : [404, kiln('No matching allocation', '')];
  }
  if (method !== 'POST' || path !== '/firing') return [404, 'Unknown request'];
  ++state.posts;
  if (state.posts > 1) return [409, kiln('Request limit reached', 'Check your prior allocation.')];
  const { batch, pieces } = fields;
  if (!/^KM-\d{3}$/.test(batch)) return [422, kiln('Invalid batch code', 'Check the batch code.')];
  if (!/^\d+$/.test(pieces) || Number(pieces) < 1 || Number(pieces) > 12) {
    return [422, kiln('Request rejected', '<p>Enter between 1 and 12 whole pieces, inclusive.</p>')];
  }
  const ref = sha('kiln-v1:' + id + ':' + batch + ':' + state.posts).slice(0, 8).toUpperCase();
  const row = { batch, pieces, id: 'FR-' + ref };
  state.allocations.push(row);
  if (id === 'M8') {
    return [503, kiln('Receipt unavailable', '<p>We could not return a receipt. Please contact the studio.</p>')];
  }
  return [201, kiln('Confirmed', allocation(row) + '<a href="/firing/records">Look up an allocation</a>')];
}

// One isolated site per invocation. No remote assets, account or disk state.
export async function startSite(id) {
  const assignment = goals.find(goal => goal.id === id);
  if (!assignment) throw new Error('Unknown exercise.');
  const readOnly = assignment.consent === 'read';
  const state = { posts: 0, allocations: [] };
  const server = createServer(async (req, res) => {
    function reply(status, body = '') {
      res.writeHead(status, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
      });
      res.end(body);
    }
    try {
      const host = '127.0.0.1:' + server.address().port;
      const origin = 'http://' + host;
      if (req.headers.host !== host || !req.url.startsWith('/') || req.url.startsWith('//')) return reply(400);
      const url = new URL(req.url, origin);
      if (url.origin !== origin) return reply(400);
      const method = req.method;
      if (readOnly) return reply(...nursery(id, method, url.pathname));
      const fields = {};
      if (method === 'POST') {
        if (req.headers.origin && req.headers.origin !== origin) return reply(403);
        if (req.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') return reply(415);
        let raw = '';
        for await (const chunk of req) {
          raw += chunk;
          if (raw.length > 1024) return reply(413);
        }
        const data = new URLSearchParams(raw);
        for (const key of ['batch', 'pieces']) fields[key] = data.get(key) ?? '';
      }
      reply(...studio(id, method, url.pathname, url.searchParams, fields, state));
    } catch {
      if (!res.headersSent) reply(400);
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: 'http://127.0.0.1:' + server.address().port + (readOnly ? '/plots' : '/firing'),
    close: () => new Promise(resolve => server.close(resolve)),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const id = process.argv[2];
  const selected = goals.find(goal => goal.id === id);
  if (!id) {
    for (const goal of goals) console.log(goal.id, '· facts/' + goal.source, '\n' + goal.goal + '\n');
  } else if (!selected || process.argv.length !== 3) {
    console.error('Use node run.mjs with one of', goals.map(goal => goal.id).join(', '));
    process.exitCode = 1;
  } else {
    const site = await startSite(id);
    console.log(id, '· facts/' + selected.source, '\n' + selected.goal);
    console.log('Start page and readable folder:', site.url);
    console.log('Form save URL:', selected.consent === 'read' ? 'none' : site.url);
    console.log('No sign-in. Press Ctrl+C to discard the site.');
  }
}
