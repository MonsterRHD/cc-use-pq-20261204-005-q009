import assert from 'node:assert/strict';
import { test } from 'node:test';
import { artifact, at, finish, observation, source } from '../examples/data.mjs';
import { hash } from '../policy/values.mjs';
import { setup } from './setup.mjs';

function running(f, host = 'small') {
  f.plan();
  const ticket = f.book('ticket', 3, 'experiment', host, 5);
  f.start(ticket, 5);
  return ticket;
}

test('late observations wait behind exact sequence gaps and cannot be reordered by capture time', (t) => {
  const f = setup();
  t.after(() => f.ledger.close());
  const run = running(f);
  const second = f.watch(run, 2, 8, 9);
  assert.equal(second.status, 'pending');
  assert.equal(f.read('observations', { run: run.id }, 9).items[0].verdict, null);
  assert.deepEqual(f.read('observations', { run: run.id }, 9).missing, [{ start: 1, end: 1 }]);
  assert.throws(() => f.watch(run, 1, 9, 9), { code: 'observation_order' });
  assert.throws(() => f.watch(run, 129, 10, 10), { code: 'observation_gap' });
  const final = f.watch(run, 1, 7, 10);
  assert.equal(final.through, 2);
  assert.deepEqual(final.added.map((row) => row.sequence), [1, 2]);
  const history = f.read('observations', { run: run.id, after: 1 }, 10);
  assert.equal(history.items[0].acceptedAt, Date.parse(at(10)));
  assert.equal(history.items[0].at, Date.parse(at(8)));
});

test('same observation remains idempotent and timing bounds still apply to new evidence', (t) => {
  const f = setup();
  t.after(() => f.ledger.close());
  const run = running(f);
  const first = observation(run, 1, 6);
  assert.throws(() => f.run('self-observation', 'desk', 6, first), { code: 'independent_observer' });
  assert.throws(() => f.run('pre-start', 'observer', 6, observation(run, 1, 4)), { code: 'observation_window' });
  f.run('normal', 'observer', 6, first);
  const duplicate = f.run('copied', 'observer', 7, first);
  assert.equal(duplicate.status, 'duplicate');
  assert.equal(duplicate.through, 1);
  assert.throws(() => f.run('conflict', 'observer', 8, { ...first, profile: 'd'.repeat(64) }),
    { code: 'observation_conflict' });
  assert.throws(() => f.watch(run, 2, 10, 9), { code: 'observation_window' });
  assert.equal(f.read('run', { run: run.id }, 9).through, 1);
});

test('observation file rolls back as a whole and deduplicates exact copies', (t) => {
  const f = setup();
  t.after(() => f.ledger.close());
  const run = running(f);
  const item = ({ kind, run, ...rest }) => rest;
  const first = item(observation(run, 1, 7));
  const final = item(finish(run, 2, 8));
  const stage = (items) => ({ kind: 'observation-file', run: run.id, items });
  assert.throws(() => f.run('bad', 'observer', 9, stage([first, { ...first, observed: at(6) }])),
    { code: 'file_conflict' });
  assert.throws(() => f.run('rollback', 'observer', 9, stage([first, { ...final, observed: at(6) }])),
    { code: 'observation_order' });
  assert.equal(f.read('run', { run: run.id }, 9).through, 0);
  const handled = f.run('good', 'observer', 9, stage([final, first, first]));
  assert.equal(handled.unique, 2);
  assert.equal(handled.input, 3);
  assert.deepEqual(handled.applied.map((row) => row.sequence), [1, 2]);
  assert.equal(f.read('run', { run: run.id }, 9).status, 'awaiting_cleanup');
  assert.throws(() => f.watch(run, 3, 10), { code: 'exit_order' });
});

test('independent cleanup and incident resolution retain discrepant artifacts', (t) => {
  const f = setup();
  t.after(() => f.ledger.close());
  const run = running(f);
  f.exit(run, 2, 8, 8, [{ ...artifact, id: 'undeclared' }]);
  assert.throws(() => f.clear(run, 9, 'keeper', { evidence: '0'.repeat(64) }), { code: 'incomplete_exit' });
  const applied = f.watch(run, 1, 6, 9, { profile: 'f'.repeat(64) });
  assert.deepEqual(applied.added[1].reasons, ['unexpected_output', 'missing_output']);
  assert.throws(() => f.clear(run, 9, 'desk'), { code: 'scope' });
  assert.throws(() => f.clear(run, 9, 'keeper', { observed: at(6) }), { code: 'cleanup_time' });
  assert.throws(() => f.clear(run, 9, 'keeper', { wipe: 'unknown' }), { code: 'wipe_incomplete' });
  const clear = f.clear(run, 9);
  assert.throws(() => f.close(run, 10), { code: 'deviation_open' });
  f.run('issue', 'review', 10, { kind: 'open-case', run: run.id, summary: '不合规现场记录' });
  assert.throws(() => f.run('wrong-reviewer', 'review-next', 11, {
    kind: 'resolve-case', case: 'issue', evidence: clear.exit, note: '复核',
  }), { code: 'case_authority' });
  f.run('decision', 'review', 11, { kind: 'resolve-case', case: 'issue', evidence: clear.exit, note: '留审计' });
  assert.equal(f.close(run, 12).status, 'held');
  assert.equal(f.read('case', { case: 'issue' }, 12).closed.evidence.length, 2);
  const result = f.read('result', { run: run.id }, 12);
  assert.equal(result.status, 'audit_only');
  assert.deepEqual(result.items, []);
  assert.equal(f.read('utilization', { project: 'studio', limit: 0 }, 12).omitted, 1);
});

test('result review protects artifact handles on source withdrawal and does not revive old reviews', (t) => {
  const f = setup();
  t.after(() => f.ledger.close());
  const run = running(f);
  f.exit(run, 1, 7);
  f.clear(run, 8);
  const closure = f.close(run, 9);
  assert.equal(closure.status, 'complete');
  const view = (tick) => f.read('result', { run: run.id }, tick, 'designer');
  assert.equal(view(9).status, 'awaiting_review');
  const release = { kind: 'review-result', run: run.id, manifest: hash(closure.artifacts),
    decision: 'allow', until: at(60), reason: '批准非敏感摘要' };
  assert.throws(() => f.run('self-approval', 'designer', 10, release), { code: 'result_independence' });
  assert.throws(() => f.run('wrong-manifest', 'review', 10, { ...release, manifest: '9'.repeat(64) }),
    { code: 'result_manifest' });
  f.run('published', 'review', 10, release);
  assert.deepEqual(view(11).items, [artifact]);
  const stop = { kind: 'stop-input', project: 'studio', digest: source, reason: '样本暂时停用' };
  f.run('input-stop', 'review', 12, stop);
  assert.deepEqual(view(12).items, []);
  assert.equal(view(12).status, 'source_stopped');
  const restoration = { kind: 'release-input', project: 'studio', digest: source,
    proof: 'd'.repeat(64), reason: '核验源恢复' };
  assert.throws(() => f.run('restore-self', 'review', 13, restoration), { code: 'input_clearance' });
  f.run('restored', 'review-next', 13, restoration);
  assert.equal(view(13).status, 'source_stopped');
  assert.equal(f.book('new', 14, 'experiment', 'small', 15).id, 'new');
  assert.equal(f.read('input-impact', { project: 'studio', digest: source }, 14).restored.length, 1);
});

test('host restriction cancels waiting work and independent clearance requires actual settlement', (t) => {
  const f = setup();
  t.after(() => f.ledger.close());
  f.plan();
  const run = f.book('first', 3, 'experiment', 'small', 5);
  const later = f.book('later', 3, 'experiment', 'small', 20);
  f.start(run, 5);
  const order = f.run('restriction', 'keeper', 6, { kind: 'restrict-host', host: 'small', reason: '核查主机' });
  assert.deepEqual(order.active, [run.id]);
  assert.deepEqual(order.cancelled, [later.id]);
  assert.equal(f.read('host', { host: 'small' }, 6).restricted.reason, '核查主机');
  const proof = { kind: 'clear-host', host: 'small', proof: { report: '1'.repeat(64), runs: [run.id] }, note: '复查' };
  assert.throws(() => f.run('same-keeper', 'keeper', 7, proof), { code: 'host_clearance' });
  assert.throws(() => f.run('too-early', 'keeper-next', 7, proof), { code: 'host_still_occupied' });
  assert.throws(() => f.book('blocked', 7, 'experiment', 'small', 8), { code: 'host_policy' });
  f.exit(run, 1, 8, 8, []);
  f.clear(run, 9);
  f.close(run, 10);
  f.run('cleared', 'keeper-next', 11, proof);
  assert.equal(f.read('host', { host: 'small' }, 11).restricted, null);
  assert.equal(f.book('available', 12, 'experiment', 'small', 13).id, 'available');
});

test('input suspension stops only borrowers of the named input and refuses premature recovery', (t) => {
  const f = setup();
  t.after(() => f.ledger.close());
  f.plan('first-plan');
  f.plan('second-plan', 3, { inputs: [{ id: 'different', digest: '2'.repeat(64), class: 'public', readOnly: true }] });
  const active = f.book('active', 5, 'first-plan', 'small', 6);
  const future = f.book('future', 5, 'first-plan', 'public', 10);
  const unaffected = f.book('different', 5, 'second-plan', 'large', 10);
  f.start(active, 6);
  const impact = f.run('source-stop', 'review', 7, {
    kind: 'stop-input', project: 'studio', digest: source, reason: '核实资料归属',
  });
  assert.deepEqual(impact.cancelled, [future.id]);
  assert.deepEqual(impact.draining, [active.id]);
  assert.equal(f.read('run', { run: unaffected.id }, 7).status, 'reserved');
  assert.throws(() => f.run('early-recovery', 'review-next', 8, {
    kind: 'release-input', project: 'studio', digest: source, proof: '7'.repeat(64), reason: '恢复',
  }), { code: 'input_still_running' });
  assert.equal(f.read('input-impact', { project: 'studio', digest: source }, 8).current.actor, 'review');
  f.exit(active, 1, 8, 9, []);
  f.clear(active, 10);
  assert.equal(f.close(active, 11).status, 'stopped');
  assert.equal(f.start(unaffected, 11).status, 'running');
});

test('sealed results are distinct from publicly reviewed summary handles', (t) => {
  const f = setup();
  t.after(() => f.ledger.close());
  f.plan('sealed-plan', 1, { resultClass: 'sealed' });
  const run = f.book('sealed', 3, 'sealed-plan', 'small', 5);
  f.start(run, 5);
  f.exit(run, 1, 6);
  f.clear(run, 7);
  const closed = f.close(run, 8);
  assert.equal(closed.status, 'complete');
  assert.deepEqual(f.read('result', { run: run.id }, 8, 'designer'), { run: run.id, status: 'sealed', items: [] });
  assert.throws(() => f.run('never-public', 'review', 9, {
    kind: 'review-result', run: run.id, manifest: hash(closed.artifacts),
    decision: 'allow', until: at(20), reason: '仅用于验证封存限制',
  }), { code: 'result_unavailable' });
  assert.throws(() => f.read('result', { run: run.id }, 9, 'teacher'), { code: 'scope' });
});
