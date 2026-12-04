import assert from 'node:assert/strict';
import { test } from 'node:test';
import { at, proposal, resources, source } from '../examples/data.mjs';
import { setup } from './setup.mjs';

test('proposal and review enforce independent scoped roles and immutable bounds', (t) => {
  const f = setup();
  t.after(() => f.ledger.close());
  assert.throws(() => f.run('plan', 'teacher', 1, proposal()), { code: 'scope' });
  const record = f.run('plan', 'designer', 1, proposal());
  const confirmation = { kind: 'decide', plan: record.id, fingerprint: record.fingerprint,
    decision: 'approve', until: at(50), note: '复核通过' };
  assert.throws(() => f.run('self', 'designer', 2, confirmation), { code: 'self_review' });
  assert.throws(() => f.run('wrong-proof', 'review', 2, { ...confirmation, fingerprint: '0'.repeat(64) }),
    { code: 'plan_digest' });
  assert.throws(() => f.run('expired', 'review', 2, { ...confirmation, until: at(1) }),
    { code: 'approval_period' });
  const approved = f.run('reviewed', 'review', 2, confirmation);
  assert.equal(approved.status, 'approve');
  assert.throws(() => f.book('too-late', 3, 'plan', 'small', 40), { code: 'reservation_window' });
  assert.equal(f.read('plan', { plan: 'plan' }, 50).status, 'expired');
});

test('read-only and controlled inputs are tied to output class and host capability', (t) => {
  const f = setup();
  t.after(() => f.ledger.close());
  const input = { id: 'previous', digest: source, class: 'controlled', readOnly: true };
  assert.throws(() => f.run('writable', 'designer', 1, proposal({
    inputs: [{ ...input, readOnly: false }],
  })), { code: 'writable_source' });
  assert.throws(() => f.run('bad-summary', 'designer', 1, proposal({ inputs: [input] })), { code: 'input_class' });
  assert.throws(() => f.run('wrong-project', 'designer', 1, proposal({
    project: 'classroom', inputs: [input], resultClass: 'sealed',
  })), { code: 'input_class' });
  f.plan('sealed', 1, { inputs: [input], resultClass: 'sealed' });
  assert.throws(() => f.book('public', 3, 'sealed', 'public', 5), { code: 'host_isolation' });
  const pass = f.book('correct', 3, 'sealed', 'large', 5);
  assert.equal(pass.profile.network, 'none');
  assert.equal(pass.profile.privileges, 'restricted');
  assert.deepEqual(pass.profile.inputs, [{ id: 'previous', digest: source, readOnly: true }]);
});

test('adjacent bookings fit without sharing resources and an incomplete actual run holds them', (t) => {
  const f = setup();
  t.after(() => f.ledger.close());
  f.plan();
  const left = f.book('left', 3, 'experiment', 'small', 5);
  const right = f.book('right', 3, 'experiment', 'small', 20);
  assert.equal(left.end, right.start);
  f.start(left, 5);
  assert.throws(() => f.start(right, 20), { code: 'host_capacity' });
  const usage = f.read('host', { host: 'small' }, 20);
  assert.deepEqual(usage.totals, resources);
  assert.equal(usage.rows.find((row) => row.id === left.id).status, 'overdue');
  assert.equal(f.read('utilization', { project: 'studio' }, 20).totals.overdue, 1);
  f.exit(left, 1, 19, 20);
  f.clear(left, 21);
  assert.throws(() => f.start(right, 21), { code: 'host_capacity' });
  assert.equal(f.read('cleanup-queue', { project: 'studio' }, 21).items[0].blocked, 'requires_close');
  f.close(left, 22);
  assert.equal(f.start(right, 22).status, 'running');
});

test('calendar uses the next feasible boundary and preview consumes no reservation', (t) => {
  const f = setup();
  t.after(() => f.ledger.close());
  f.plan();
  f.book('reserved', 3, 'experiment', 'small', 5);
  const preview = f.read('preview', { plan: 'experiment', host: 'small', start: at(6) }, 3, 'desk');
  assert.equal(preview.capacity.host.available, false);
  assert.equal(Object.hasOwn(preview.capacity.host, 'peak'), false);
  const calendar = f.read('calendar', { plan: 'experiment', hosts: ['small', 'large'],
    earliest: at(5), latest: at(60) }, 3, 'desk');
  assert.deepEqual(calendar.candidates.map(({ host, from }) => [host, from]),
    [['large', Date.parse(at(5))], ['small', Date.parse(at(20))]]);
  assert.equal(f.read('host', { host: 'large' }, 3).rows.length, 0);
  assert.equal(f.ledger.audit('auditor').through, 4);
});

test('a project ceiling applies across separate hosts and a different project remains independent', (t) => {
  const f = setup();
  t.after(() => f.ledger.close());
  f.plan('large-use', 1, { workingSet: { ...resources, cores: 4 } });
  f.plan('class-plan', 3, { project: 'classroom' });
  f.book('first', 5, 'large-use', 'large', 7);
  assert.throws(() => f.book('exceeds-project', 5, 'large-use', 'public', 7),
    { code: 'project_capacity' });
  const other = f.book('class-run', 5, 'class-plan', 'public', 7);
  assert.equal(other.profile.host, 'public');
  assert.equal(f.read('runs', { project: 'classroom' }, 5, 'class-audit').counts.reserved, 1);
  assert.throws(() => f.read('runs', { project: 'studio' }, 5, 'class-audit'), { code: 'scope' });
});

test('actual profile is checked before any capacity becomes committed', (t) => {
  const f = setup();
  t.after(() => f.ledger.close());
  f.plan();
  const run = f.book('live', 3, 'experiment', 'small', 5);
  assert.throws(() => f.start(run, 4), { code: 'start_unavailable' });
  assert.throws(() => f.start(run, 5, { ...run.profile, image: 'f'.repeat(64) }),
    { code: 'profile_mismatch' });
  assert.throws(() => f.start(run, 5, { ...run.profile, network: 'shared' }), { code: 'profile_mismatch' });
  assert.equal(f.read('run', { run: run.id }, 5).status, 'reserved');
  assert.equal(f.start(run, 5).proof, run.proof);
  const close = { kind: 'cancel', run: run.id, note: '重复操作' };
  assert.throws(() => f.run('hard-cancel', 'desk', 5, close), { code: 'cancellation' });
  assert.deepEqual(f.read('host', { host: 'small' }, 5).totals, resources);
});

test('plan stop interrupts starts, preserves other plans and waits for running cleanup', (t) => {
  const f = setup();
  t.after(() => f.ledger.close());
  f.plan('main', 1);
  f.plan('other', 3, { project: 'classroom' });
  const current = f.book('current', 5, 'main', 'small', 6);
  const future = f.book('future', 5, 'main', 'large', 10);
  const untouched = f.book('untouched', 5, 'other', 'public', 10);
  f.start(current, 6);
  const stop = f.run('stop', 'review', 7, { kind: 'stop-plan', plan: 'main', note: '暂停后续试验' });
  assert.deepEqual(stop.waiting, [current.id]);
  assert.deepEqual(stop.stopped, [future.id]);
  assert.equal(f.read('run', { run: current.id }, 7).status, 'stop_requested');
  assert.equal(f.read('run', { run: untouched.id }, 7).status, 'reserved');
  f.exit(current, 1, 8, 8, []);
  f.clear(current, 9);
  assert.equal(f.close(current, 10).status, 'stopped');
  assert.throws(() => f.start(future, 10), { code: 'start_unavailable' });
});
