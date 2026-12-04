import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { linkSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { at, proposal, reserve, withFolder } from '../examples/data.mjs';
import { consistency } from '../report/invariants.mjs';
import { query } from '../report/queries.mjs';
import { input } from '../storage/files.mjs';
import { Ledger } from '../storage/ledger.mjs';
import { setup } from './setup.mjs';

test('bounded JSON reader rejects oversize, linked files and non UTF-8', () => {
  withFolder((folder) => {
    const file = join(folder, 'sample.json');
    writeFileSync(file, '{"value":"值班"}');
    assert.deepEqual(input(file), { value: '值班' });
    assert.throws(() => input(file, 8), { code: 'input_file' });
    const alias = join(folder, 'alias');
    symlinkSync(file, alias);
    assert.throws(() => input(alias), { code: 'input_file' });
    linkSync(file, join(folder, 'second-link'));
    assert.throws(() => input(file), { code: 'input_file' });
    const malformed = join(folder, 'malformed');
    writeFileSync(malformed, Buffer.from([0x22, 0xff, 0x22]));
    assert.throws(() => input(malformed), { code: 'json_input' });
  });
});

test('retry recognizes exact content by original actor and does not alter the historical decision', (t) => {
  const f = setup();
  t.after(() => f.ledger.close());
  const original = f.submit('proposal', 'designer', 1, proposal());
  const retry = f.submit('proposal', 'designer', 9, proposal());
  assert.equal(original.head, retry.head);
  assert.equal(retry.duplicate, true);
  assert.equal(retry.position, original.position);
  assert.throws(() => f.submit('proposal', 'teacher', 9, proposal()), { code: 'request_conflict' });
  assert.throws(() => f.submit('proposal', 'designer', 9, proposal({ minutes: 20 })),
    { code: 'request_conflict' });
  assert.equal(f.ledger.audit('auditor').through, 2);
  const history = f.ledger.history(original.position, 'auditor');
  const result = query(history.state, 'auditor', { view: 'plan', input: { plan: 'proposal' } }, at(2));
  assert.equal(result.status, 'proposed');
  assert.throws(() => f.ledger.history(3, 'auditor'), { code: 'history_missing' });
  assert.throws(() => f.ledger.history(2, 'class-audit'), { code: 'audit_scope' });
});

test('rebuild corrects a projection only while the original audit records remain sound', () => {
  withFolder((folder) => {
    const path = join(folder, 'history.sqlite');
    const f = setup(path);
    try {
      f.plan();
      const audit = f.ledger.audit('auditor');
      const outside = new DatabaseSync(path);
      try {
        outside.prepare('UPDATE projection SET state=?').run('{}');
        assert.throws(() => f.ledger.read(), { code: 'projection_digest' });
        assert.equal(f.ledger.audit('auditor').status, 'projection_mismatch');
        assert.equal(f.ledger.audit('auditor', true).status, 'rebuilt');
        assert.equal(f.ledger.audit('auditor').head, audit.head);
        assert.equal(f.read('plan', { plan: 'experiment' }, 2).status, 'approve');
        outside.prepare('UPDATE events SET time=0 WHERE position=2').run();
        assert.throws(() => f.ledger.audit('auditor', true), { code: 'ledger_digest' });
        assert.throws(() => f.ledger.export('auditor', 3), { code: 'ledger_digest' });
      } finally {
        outside.close();
      }
    } finally {
      f.ledger.close();
    }
  });
});

test('verified checkpoint can restore an exact prefix into an empty ledger', (t) => {
  const f = setup();
  const spare = new Ledger(':memory:');
  t.after(() => {
    f.ledger.close();
    spare.close();
  });
  f.plan();
  const point = f.ledger.audit('auditor');
  f.book('ticket', 3, 'experiment', 'small', 5);
  const checkpoint = { position: point.through, head: point.head };
  const original = f.ledger.export('auditor', checkpoint.position);
  assert.equal(original.events.length, checkpoint.position);
  assert.throws(() => f.ledger.export('class-audit', checkpoint.position), { code: 'audit_scope' });
  assert.throws(() => spare.restore('auditor', original, { ...checkpoint, head: 'a'.repeat(64) }),
    { code: 'archive_head' });
  const altered = structuredClone(original);
  altered.events[2].result.status = 'return';
  assert.throws(() => spare.restore('auditor', altered, checkpoint), { code: 'archive_digest' });
  assert.equal(spare.read(), null);
  const status = spare.restore('auditor', original, checkpoint);
  assert.equal(status.head, checkpoint.head);
  assert.equal(spare.audit('auditor').status, 'verified');
  assert.equal(spare.page('auditor', 1, 1).next, 2);
  assert.equal(spare.page('auditor', 2, 1).next, null);
  assert.throws(() => spare.restore('auditor', original, checkpoint), { code: 'restore_nonempty' });
  assert.equal(Object.keys(spare.read().runs).length, 0);
});

test('independent invariant report checks cross-domain references', (t) => {
  const f = setup();
  t.after(() => f.ledger.close());
  f.plan();
  const run = f.book('ticket', 3, 'experiment', 'small', 5);
  f.start(run, 5);
  f.exit(run, 1, 6);
  f.clear(run, 7);
  f.close(run, 8);
  const data = f.ledger.read();
  const point = f.ledger.audit('auditor');
  assert.equal(consistency(data, 'auditor', point).status, 'consistent');
  data.runs[run.id].cleanup.exit = 'f'.repeat(64);
  assert.deepEqual(consistency(data, 'auditor', point).issues.map((row) => row.field), ['cleanup', 'closure']);
  assert.throws(() => consistency(data, 'class-audit', point), { code: 'audit_scope' });
});

function child(path, request) {
  const command = fileURLToPath(new URL('../cli/workspace.mjs', import.meta.url));
  return new Promise((resolve, reject) => {
    const processId = spawn(process.execPath, [command, path, 'submit', 'desk', at(5), request, '-']);
    let stdout = '';
    let stderr = '';
    processId.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    processId.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    processId.on('error', reject);
    processId.on('close', (status) => {
      try {
        const response = status === 0 ? JSON.parse(stdout) :
          JSON.parse(stderr.trim().split('\n').find((line) => line.startsWith('{')));
        resolve({ status, response });
      } catch (error) {
        reject(error);
      }
    });
    processId.stdin.end(JSON.stringify(reserve('experiment', 'small', 6)));
  });
}

test('concurrent CLI bookings serialize and capacity survives restart', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'workspace-concurrent-'));
  const path = join(folder, 'books.sqlite');
  try {
    const f = setup(path);
    f.plan();
    f.ledger.close();
    const results = await Promise.all([child(path, 'first'), child(path, 'second')]);
    assert.deepEqual(results.map((row) => row.status).sort(), [0, 1]);
    assert.equal(results.find((row) => row.status === 1).response.code, 'host_capacity');
    const latest = new Ledger(path);
    try {
      assert.equal(latest.audit('auditor').through, 4);
      assert.equal(Object.keys(latest.read().runs).length, 1);
      const winner = results.find((row) => row.status === 0).response.result.id;
      assert.equal(latest.read().runs[winner].host, 'small');
    } finally {
      latest.close();
    }
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
