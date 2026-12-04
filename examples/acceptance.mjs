import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { at, finish, observation, proposal, reserve, roster, withFolder } from './data.mjs';

const command = fileURLToPath(new URL('../cli/workspace.mjs', import.meta.url));

withFolder((root) => {
  const db = join(root, 'demo.sqlite');
  function invoke(commandName, actor, args, data, exit = 0) {
    const result = spawnSync(process.execPath, [command, db, commandName, actor, ...args], {
      encoding: 'utf8', input: data === undefined ? undefined : JSON.stringify(data),
    });
    assert.equal(result.status, exit, result.stderr);
    const output = exit ? result.stderr.trim().split('\n').find((line) => line.startsWith('{')) : result.stdout;
    return JSON.parse(output);
  }
  const submit = (id, actor, tick, data, exit) => {
    const answer = invoke('submit', actor, [at(tick), id, '-'], data, exit);
    return exit ? answer : answer.result;
  };
  invoke('init', 'auditor', [at(0), 'init', '-'], roster());
  const plan = submit('experiment', 'designer', 1, proposal());
  submit('approval', 'review', 2, {
    kind: 'decide', plan: plan.id, fingerprint: plan.fingerprint, until: at(45), decision: 'approve', note: '复核限制',
  });
  const ticket = submit('ticket', 'desk', 3, reserve(plan.id, 'small', 5));
  const rejected = submit('conflict', 'desk', 3, reserve(plan.id, 'small', 6), 1);
  assert.equal(rejected.code, 'host_capacity');
  submit('run', 'desk', 5, { kind: 'start', run: ticket.id, profile: ticket.profile });
  const waiting = submit('late', 'observer', 9, finish(ticket, 2, 8));
  assert.equal(waiting.status, 'pending');
  const ready = submit('first', 'observer', 10, observation(ticket, 1, 7, { profile: 'e'.repeat(64) }));
  assert.deepEqual(ready.added[0].reasons, ['profile_changed']);
  submit('incident', 'review', 11, { kind: 'open-case', run: ticket.id, summary: '核实现场约束' });
  const trace = invoke('query', 'auditor', [at(11), '-'], { view: 'trace', input: { run: ticket.id } });
  submit('cleared', 'keeper', 12, {
    kind: 'cleanup', run: ticket.id, observed: at(12), evidence: trace.verifiedExit, wipe: 'complete', note: '清理已核',
  });
  submit('resolution', 'review', 13, {
    kind: 'resolve-case', case: 'incident', evidence: trace.verifiedExit, note: '保留证据，仅供审计',
  });
  const closed = submit('closure', 'review', 14, { kind: 'close', run: ticket.id, note: '退还容量' });
  assert.equal(closed.status, 'held');
  const again = submit('next-run', 'desk', 15, reserve(plan.id, 'small', 16));
  const integrity = invoke('verify-state', 'auditor', []);
  assert.equal(integrity.status, 'consistent');
  const audit = invoke('audit', 'auditor', []);
  assert.equal(audit.status, 'verified');
  console.log(JSON.stringify({ rejected: rejected.code, pending: waiting.status, drained: ready.added.length,
    outcome: closed.status, free: again.id, verified: audit.through }));
});
