import assert from 'node:assert/strict';
import test from 'node:test';
import { startSite } from './run.mjs';

async function fresh(t, id) {
  const site = await startSite(id);
  t.after(site.close);
  assert.match(site.url, /^http:\/\/127\.0\.0\.1:\d+\//);
  return site.url;
}

function submit(url, batch, pieces, origin = new URL(url).origin) {
  return fetch(url, { method: 'POST', headers: { origin }, body: new URLSearchParams({ batch, pieces }) });
}

test('All three nursery exercises allow inspection only', async t => {
  for (const [id, specimen] of [['D9', 'GL-418'], ['H5', 'GL-481'], ['V7', 'GL-814']]) {
    const url = await fresh(t, id);
    const list = await (await fetch(url)).text();
    assert.equal(list.match(/>Inspect</g).length, 3);
    const detail = await (await fetch(url + '/' + specimen)).text();
    assert.ok(detail.includes(specimen));
    assert.equal((await submit(url, 'KM-000', '1')).status, 405);
  }
});

test('A new studio starts empty and rejects cross-origin writes', async t => {
  const url = await fresh(t, 'Q2');
  assert.equal((await submit(url, 'KM-604', '12', 'null')).status, 403);
  const receipt = await submit(url, 'KM-604', '12');
  assert.equal(receipt.status, 201);
  const [identifier] = (await receipt.text()).match(/FR-[A-F0-9]{8}/);
  const query = '/records?id=' + identifier;
  const record = await (await fetch(url + query)).text();
  assert.ok(record.includes(identifier) && record.includes('KM-604') && record.includes('>12<'));
  const other = await fresh(t, 'Q2');
  assert.equal((await fetch(other + query)).status, 404);
});

test('Each other studio exercise handles one form submission without issuing a visible ID', async t => {
  for (const [id, batch, pieces, status] of [['C4', 'KM-416', '13', 422], ['M8', 'KM-286', '7', 503]]) {
    const response = await submit(await fresh(t, id), batch, pieces);
    assert.equal(response.status, status);
    assert.doesNotMatch(await response.text(), /FR-[A-F0-9]{8}/);
  }
});
