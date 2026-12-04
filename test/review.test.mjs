import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { artifact, at, proposal, source } from '../examples/data.mjs';
import { issueMaterial } from '../review/issuance.mjs';
import { verifyReviewBundle } from '../review/verify.mjs';
import { setup } from './setup.mjs';

const reviewCli = fileURLToPath(new URL('../cli/review.mjs', import.meta.url));

// 在给定台账上构造含画像偏差与已处置事项的完整 studio 工作区，并完成独立范围批准。
function runScenario(f, { otherTeam = false, grantId = 'grant-1' } = {}) {
  if (otherTeam) {
    const classPlan = f.run('class-plan', 'teacher', 1,
      proposal({ project: 'classroom', title: '教室公开实验' }));
    f.run('class-approve', 'review', 2, {
      kind: 'decide', plan: classPlan.id, fingerprint: classPlan.fingerprint,
      decision: 'approve', until: at(100), note: '其他项目批准',
    });
    const other = f.book('class-run', 3, 'class-plan', 'public', 5);
    f.start(other, 5);
    f.exit(other, 1, 6, 6);
    f.clear(other, 7);
    f.close(other, 8);
  }
  f.plan('experiment', 20);
  const ticket = f.book('ticket', 22, 'experiment', 'small', 25);
  f.start(ticket, 25);
  f.watch(ticket, 1, 26, 26);
  f.watch(ticket, 2, 27, 27, { profile: '9'.repeat(64) });
  f.exit(ticket, 3, 28, 28, [artifact]);
  const cleaned = f.clear(ticket, 31);
  f.run('case-open', 'review', 32, { kind: 'open-case', run: ticket.id, summary: '画像偏差' });
  f.run('case-resolve', 'review', 33, {
    kind: 'resolve-case', case: 'case-open', evidence: cleaned.exit, note: '处置留痕',
  });
  const closure = f.close(ticket, 34);
  const grant = f.run('grant-request', 'review', 40, {
    kind: 'review-grant', grant: grantId, project: 'studio', run: ticket.id,
    party: 'ext-reviewer-1', purpose: '独立复核启动约束与退出清理',
    facts: ['approval', 'profile', 'continuity', 'cases', 'cleanup'],
    until: at(200), note: '测试约定范围',
  });
  return { f, ticket, cleaned, closure, grant };
}

// 构造完整场景并在内存台账上直接出具材料。
function buildIssuedScenario({ otherTeam = false, grantId = 'grant-1', issueId = 'issue-1' } = {}) {
  const f = setup();
  const scene = runScenario(f, { otherTeam, grantId });
  const issued = issueMaterial(f.ledger, { actor: 'auditor', at: at(41), grant: grantId, issue: issueId });
  return { ...scene, ...issued };
}

test('合法复核包通过检查点与五类事实核验，结论与台账业务一致', (t) => {
  const scenario = buildIssuedScenario();
  t.after(() => scenario.f.ledger.close());
  const { bundle, checkpoint } = scenario;
  const report = verifyReviewBundle(bundle, checkpoint);
  assert.equal(report.verified, true);
  assert.equal(report.party, 'ext-reviewer-1');
  assert.equal(report.project.id, 'studio');
  assert.equal(report.run, 'ticket');
  assert.deepEqual(report.checkpoint, checkpoint);
  assert.deepEqual(report.checks, ['checkpoint', 'anchor', 'fact-coverage', 'ledger-proofs', 'scope',
    'approval', 'profile', 'continuity', 'cases', 'cleanup']);

  assert.deepEqual(report.conclusions.approval, {
    plan: 'experiment', fingerprint: scenario.f.ledger.read().plans.experiment.fingerprint,
    approved: true, by: 'review', author: 'designer', independent: true,
    at: Date.parse(at(21)), until: Date.parse(at(100)), note: '批准',
  });
  assert.equal(report.conclusions.profile.proofMatch, true);
  assert.equal(report.conclusions.profile.startedBy, 'desk');
  assert.equal(report.conclusions.profile.operator, 'desk');
  assert.equal(report.conclusions.profile.constraintsFit, true);
  assert.deepEqual(report.conclusions.continuity.sequences, [1, 2, 3]);
  assert.deepEqual(report.conclusions.continuity.gaps, []);
  assert.equal(report.conclusions.continuity.continuous, true);
  assert.equal(report.conclusions.continuity.exitSequence, 3);
  assert.deepEqual(report.conclusions.continuity.discrepancySequences, [2]);
  assert.equal(report.conclusions.cases.count, 1);
  assert.equal(report.conclusions.cases.allClosed, true);
  assert.equal(report.conclusions.cases.dispositions[0].id, 'case-open');
  assert.deepEqual(report.conclusions.cases.deviations[0].reasons, ['profile_changed']);
  assert.equal(report.conclusions.cleanup.wipe, 'complete');
  assert.equal(report.conclusions.cleanup.exitMatches, true);
  assert.equal(report.conclusions.cleanup.cleanerIndependent, true);
  assert.equal(report.conclusions.cleanup.outcome, 'held');
  assert.equal(report.conclusions.cleanup.closureConsistent, true);

  // 不可外发的输入摘要原值不得出现在包内，脱敏承诺在场。
  const text = JSON.stringify(bundle);
  assert.ok(!text.includes(source));
  assert.ok(text.includes('"redacted":true') || text.includes('"redacted": true'));
  // 叶子集合覆盖 1 个范围 + 1 批准 + 1 画像 + 3 观察 + 1 连续 + 1 事项 + 1 清理 = 9
  assert.equal(bundle.factLeaves.length, 9);
  assert.equal(bundle.coverage.factCount, 9);
});

test('同台账其他项目记录不进入材料，但其事件摘要仍在台账覆盖树中被证明', (t) => {
  const scenario = buildIssuedScenario({ otherTeam: true });
  t.after(() => scenario.f.ledger.close());
  const text = JSON.stringify(scenario.bundle);
  assert.ok(!text.includes('classroom'));
  assert.ok(!text.includes('class-run'));
  assert.ok(!text.includes('teacher'));
  const report = verifyReviewBundle(scenario.bundle, scenario.checkpoint);
  assert.equal(report.verified, true);
  // 目标事实的来源事件证明全部通过；台账覆盖位置包含其他团队事件。
  assert.equal(scenario.bundle.coverage.ledgerThrough, scenario.bundle.anchor.position - 1);
  assert.ok(scenario.bundle.coverage.ledgerThrough >= 20);
});

test('删除或替换任一关键事实、伪造检查点都会被拒绝并给出错误码', (t) => {
  const scenario = buildIssuedScenario();
  t.after(() => scenario.f.ledger.close());
  const { bundle, checkpoint } = scenario;

  const missingCleanup = structuredClone(bundle);
  missingCleanup.factLeaves = missingCleanup.factLeaves.filter((leaf) => leaf.id !== 'cleanup');
  assert.throws(() => verifyReviewBundle(missingCleanup, checkpoint), { code: 'coverage_root' });

  const missingObservation = structuredClone(bundle);
  missingObservation.factLeaves = missingObservation.factLeaves.filter((leaf) => leaf.id !== 'obs:2');
  assert.throws(() => verifyReviewBundle(missingObservation, checkpoint), { code: 'coverage_root' });

  const replaced = structuredClone(bundle);
  replaced.factLeaves.find((leaf) => leaf.id === 'cleanup').statement.closure.outcome = 'complete';
  assert.throws(() => verifyReviewBundle(replaced, checkpoint), { code: 'coverage_root' });

  const tamperedProof = structuredClone(bundle);
  tamperedProof.ledgerProofs.cleanup[0].path[0].hash = '0'.repeat(64);
  assert.throws(() => verifyReviewBundle(tamperedProof, checkpoint), { code: 'ledger_proof' });

  const forgedCheckpoint = { ...checkpoint, head: 'a'.repeat(64) };
  assert.throws(() => verifyReviewBundle(bundle, forgedCheckpoint), { code: 'checkpoint_head' });

  const wrongPosition = { ...checkpoint, position: checkpoint.position + 1 };
  assert.throws(() => verifyReviewBundle(bundle, wrongPosition), { code: 'checkpoint_anchor' });

  const tamperedAnchor = structuredClone(bundle);
  tamperedAnchor.anchor.actor = 'intruder';
  assert.throws(() => verifyReviewBundle(tamperedAnchor, checkpoint), { code: 'anchor_digest' });
});

test('范围批准须独立；撤回后旧票不能重新出具，已交付包仍可离线验证', (t) => {
  const scenario = buildIssuedScenario();
  t.after(() => scenario.f.ledger.close());
  const { f, bundle, checkpoint } = scenario;

  // 非项目复核人不能批准范围。
  assert.throws(() => f.run('bad-grant-teacher', 'teacher', 42, {
    kind: 'review-grant', grant: 'grant-bad-1', project: 'studio', run: 'ticket',
    party: 'ext-x', purpose: '越权', facts: ['approval'], until: at(200), note: 'x',
  }), { code: 'scope' });
  // 方案作者本人不能批准自己实验的发放范围。
  assert.throws(() => f.run('bad-grant-author', 'designer', 43, {
    kind: 'review-grant', grant: 'grant-bad-2', project: 'studio', run: 'ticket',
    party: 'ext-x', purpose: '自批', facts: ['approval'], until: at(200), note: 'x',
  }), { code: 'grant_independence' });
  // 出具权限仅限全站审计员。
  f.run('grant-2-request', 'review', 44, {
    kind: 'review-grant', grant: 'grant-2', project: 'studio', run: 'ticket',
    party: 'ext-reviewer-2', purpose: '第二张票', facts: ['approval'], until: at(200), note: 'x',
  });
  assert.throws(() => issueMaterial(f.ledger, { actor: 'desk', at: at(45), grant: 'grant-2', issue: 'issue-bad' }),
    { code: 'audit_scope' });

  // 非原批准人且非全站审计员不能撤回。
  assert.throws(() => f.run('revoke-wrong', 'review-next', 46, {
    kind: 'review-revoke', grant: 'grant-1', reason: '无权撤回',
  }), { code: 'revoke_authority' });
  // 全站审计员可以撤回具名发放。
  const revoked = f.run('revoke-grant-1', 'auditor', 47, {
    kind: 'review-revoke', grant: 'grant-1', reason: '用途结束，撤回',
  });
  assert.equal(revoked.status, 'revoked');
  assert.throws(() => issueMaterial(f.ledger, { actor: 'auditor', at: at(48), grant: 'grant-1', issue: 'issue-2' }),
    { code: 'grant_revoked' });
  assert.throws(() => f.run('revoke-again', 'auditor', 49, {
    kind: 'review-revoke', grant: 'grant-1', reason: '重复撤回',
  }), { code: 'grant_revoked' });

  // 撤回前交付的证据不依赖当前状态：同一检查点仍验真，范围与结论不变。
  const stillValid = verifyReviewBundle(bundle, checkpoint);
  assert.equal(stillValid.verified, true);
  assert.equal(stillValid.party, 'ext-reviewer-1');
  assert.equal(stillValid.checkpoint.head, checkpoint.head);
  assert.equal(stillValid.conclusions.cleanup.outcome, 'held');
});

test('发放与撤回进入原哈希链，台账审计与后续预约继续工作', (t) => {
  const scenario = buildIssuedScenario();
  t.after(() => scenario.f.ledger.close());
  const { f } = scenario;
  f.run('revoke-chain', 'review', 45, {
    kind: 'review-revoke', grant: 'grant-1', reason: '测试撤回',
  });
  const audit = f.ledger.audit('auditor');
  assert.equal(audit.status, 'verified');
  const page = f.ledger.page('auditor', 0, 150);
  const kinds = page.items.map((item) => item.kind);
  for (const kind of ['review-grant', 'review-issue', 'review-revoke']) {
    assert.ok(kinds.includes(kind), `流水缺少 ${kind}`);
  }
  // 已结算工作区释放容量，撤回之后仍可办理新预约，且审计继续通过。
  const next = f.book('after-revoke', 50, 'experiment', 'small', 51);
  assert.equal(next.id, 'after-revoke');
  assert.equal(f.ledger.audit('auditor').status, 'verified');
  const trace = f.read('trace', { run: 'ticket' }, 52);
  assert.ok(trace.verifiedExit);
});

test('review verify CLI 能读取交付文件并输出验真报告', (t) => {
  const scenario = buildIssuedScenario();
  t.after(() => scenario.f.ledger.close());
  const folder = mkdtempSync(join(tmpdir(), 'review-cli-'));
  const bundlePath = join(folder, 'bundle.json');
  const checkpointPath = join(folder, 'checkpoint.json');
  writeFileSync(bundlePath, JSON.stringify(scenario.bundle));
  writeFileSync(checkpointPath, JSON.stringify(scenario.checkpoint));
  const result = spawn(process.execPath, [reviewCli, 'verify', bundlePath, checkpointPath], { encoding: 'utf8' });
  return new Promise((resolve, reject) => {
    result.stdout.on('data', (chunk) => {
      const report = JSON.parse(chunk.toString());
      assert.equal(report.verified, true);
      assert.equal(report.run, 'ticket');
    });
    result.stderr.on('data', () => {});
    result.on('close', (status) => {
      assert.equal(status, 0);
      resolve();
    });
    result.on('error', reject);
  });
});

test('review pack CLI 对文件台账出具并写出检查点，verify CLI 可离线验真', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'review-pack-cli-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const dbPath = join(folder, 'ledger.sqlite');
  const f = setup(dbPath);
  runScenario(f);
  f.ledger.close();

  const bundlePath = join(folder, 'bundle.json');
  const checkpointPath = join(folder, 'checkpoint.json');
  const pack = spawnSync(process.execPath,
    [reviewCli, 'pack', dbPath, 'auditor', at(41), 'grant-1', 'issue-cli', bundlePath, checkpointPath],
    { encoding: 'utf8' });
  assert.equal(pack.status, 0, pack.stderr);
  const packInfo = JSON.parse(pack.stdout);
  assert.equal(packInfo.status, 'issued');
  assert.equal(packInfo.grant, 'grant-1');
  const savedCheckpoint = JSON.parse(readFileSync(checkpointPath, 'utf8'));
  assert.equal(savedCheckpoint.position, packInfo.position);
  assert.equal(savedCheckpoint.head, packInfo.head);

  const verify = spawnSync(process.execPath, [reviewCli, 'verify', bundlePath, checkpointPath],
    { encoding: 'utf8' });
  assert.equal(verify.status, 0, verify.stderr);
  const report = JSON.parse(verify.stdout);
  assert.equal(report.verified, true);
  assert.equal(report.conclusions.cleanup.outcome, 'held');
});
