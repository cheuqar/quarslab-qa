import assert from 'node:assert/strict';
import test from 'node:test';
import { launcherLogin } from '../onboarding.mjs';

test('launcher tickets require exact origin and local peer, expire, and cannot be replayed', (t) => {
  const clock = t.mock.method(Date, 'now', () => 1_000);
  const origin = 'http://127.0.0.1:3080';
  const local = { headers: { origin }, socket: { remoteAddress: '127.0.0.1' } };
  const service = launcherLogin(origin);
  const first = service.issue();
  assert.throws(() => service.use({ ...local, headers: { origin: 'http://localhost:3080' } }, first), { status: 401 });
  assert.throws(() => service.use({ ...local, socket: { remoteAddress: '192.0.2.76' } }, first), { status: 401 });
  service.use(local, first);
  assert.throws(() => service.use(local, first), { status: 401 });
  const second = service.issue();
  clock.mock.mockImplementation(() => 91_001);
  assert.throws(() => service.use(local, second), { status: 401 });
});
