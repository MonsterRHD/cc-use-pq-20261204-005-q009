// 复核材料发放端到端合成核验：
//   1) 一次真实的独立批准 → 出具脱敏覆盖包 → 外地复核人用原台账检查点离线验真；
//   2) 删掉一条关键事实的材料必须被检出；
//   3) 具名发放撤回后旧票不能重新领取，但已交付证据仍按当时范围与检查点可验；
//   原台账上的审计与新增预约继续正常工作。
// 全部镜像/摘要/人员均为本地合成数据，不联网、不接触真实数据。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { at } from './data.mjs';
import { hash } from '../policy/values.mjs';

const workspaceCli = fileURLToPath(new URL('../cli/workspace.mjs', import.meta.url));
const reviewCli = fileURLToPath(new URL('../cli/review.mjs', import.meta.url));

const IMAGE = 'a'.repeat(64);
const PUB_INPUT_DIGEST = 'b'.repeat(64);
const SECRET_INPUT_DIGEST = 'd'.repeat(64); // 不可外发的受控输入摘要（合成）
const WRONG_PROFILE = '9'.repeat(64); // 偏差观察里提交的错误画像承诺
const SUMMARY_DIGEST = 'c'.repeat(64);
const HELIOS_INPUT_DIGEST = 'e'.repeat(64); // 其他团队的输入摘要（合成）
const HELIOS_ARTIFACT_DIGEST = 'f'.repeat(64);

const root = mkdtempSync(join(tmpdir(), 'review-issuance-demo-'));
const reviewerDir = join(root, 'foreign-reviewer');
mkdirSync(reviewerDir, { recursive: true });
const db = join(root, 'lab-ledger.sqlite');
const bundlePath = join(reviewerDir, 'aurora-review-material.json');
const checkpointPath = join(reviewerDir, 'aurora-ledger-checkpoint.json');

const checks = [];
function check(name, condition, detail) {
  assert.ok(condition, detail ?? name);
  checks.push({ name, ok: true, detail: detail ?? null });
}

function spawn(cli, args, payload, cwd) {
  return spawnSync(process.execPath, [cli, ...args], {
    encoding: 'utf8',
    cwd,
    input: payload === undefined ? undefined : JSON.stringify(payload),
  });
}
function firstJson(text) {
  if (!text) return null;
  const line = text.trim().split('\n').find((item) => item.startsWith('{'));
  return line ? JSON.parse(line) : null;
}
function submit(request, actor, tick, operation) {
  const result = spawn(workspaceCli, [db, 'submit', actor, at(tick), request, '-'], operation);
  assert.equal(result.status, 0, `${request} 失败: ${result.stderr}${result.stdout}`);
  return JSON.parse(result.stdout).result;
}
function submitRejected(request, actor, tick, operation) {
  const result = spawn(workspaceCli, [db, 'submit', actor, at(tick), request, '-'], operation);
  assert.equal(result.status, 1, `${request} 应当被拒绝`);
  return firstJson(result.stderr);
}
function queryView(view, input, tick, actor = 'audit') {
  const result = spawn(workspaceCli, [db, 'query', actor, at(tick), '-'], { view, input });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}
function ledgerCommand(command, actor) {
  const result = spawn(workspaceCli, [db, command, actor]);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}
function reviewCliArgs(args, cwd = reviewerDir) {
  const result = spawn(reviewCli, args, undefined, cwd);
  return { status: result.status, json: firstJson(result.status === 0 ? result.stdout : result.stderr),
    stdout: result.stdout, stderr: result.stderr };
}

// ---------- 合成名册：目标项目 aurora（受控）与其他团队 helios（公开）同台账 ----------
const roster = {
  site: 'synthetic-review-lab',
  projects: [
    { id: 'aurora', title: '极光受控实验', classification: 'controlled',
      limit: { cores: 4, memory: 4096, scratch: 8192 }, maxMinutes: 60 },
    { id: 'helios', title: '日耀公开实验', classification: 'public',
      limit: { cores: 2, memory: 2048, scratch: 4096 }, maxMinutes: 30 },
  ],
  hosts: [
    { id: 'box-a', classification: 'controlled', erasable: true,
      capacity: { cores: 4, memory: 4096, scratch: 8192 }, images: [IMAGE] },
    { id: 'box-b', classification: 'public', erasable: false,
      capacity: { cores: 2, memory: 2048, scratch: 4096 }, images: [IMAGE] },
  ],
  people: [
    { id: 'lin', roles: ['author'], projects: ['aurora', 'helios'], hosts: [] },
    { id: 'wei', roles: ['reviewer'], projects: ['aurora', 'helios'], hosts: [] },
    { id: 'zhen', roles: ['operator', 'observer'], projects: ['aurora', 'helios'], hosts: ['box-a', 'box-b'] },
    { id: 'qing', roles: ['observer'], projects: ['aurora', 'helios'], hosts: ['box-a', 'box-b'] },
    { id: 'mao', roles: ['custodian'], projects: ['aurora', 'helios'], hosts: ['box-a', 'box-b'] },
    { id: 'audit', roles: ['auditor'], projects: ['aurora', 'helios'], hosts: [] },
  ],
};
{
  const init = spawn(workspaceCli, [db, 'init', 'audit', at(0), 'init', '-'], roster);
  assert.equal(init.status, 0, init.stderr);
  check('台账初始化（全站审计员登记合成名册）', true);
}

// ---------- 其他团队 helios 的完整记录先入同一台账（证明范围隔离） ----------
{
  const proposed = submit('helios-plan', 'lin', 1, { kind: 'propose', manifest: {
    project: 'helios', title: '日耀团队的公开对照实验', image: IMAGE,
    workingSet: { cores: 1, memory: 512, scratch: 1024 }, minutes: 10,
    inputs: [{ id: 'open-notes', digest: HELIOS_INPUT_DIGEST, class: 'public', readOnly: true }],
    resultClass: 'summary', outputs: ['note'],
  } });
  submit('helios-approve', 'wei', 2, { kind: 'decide', plan: proposed.id,
    fingerprint: proposed.fingerprint, decision: 'approve', until: at(120), note: '其他团队独立批准' });
  const ticket = submit('helios-run', 'zhen', 3,
    { kind: 'reserve', plan: 'helios-plan', host: 'box-b', start: at(5) });
  submit('helios-start', 'zhen', 5, { kind: 'start', run: 'helios-run', profile: ticket.profile });
  submit('helios-exit', 'qing', 6, { kind: 'observe', run: 'helios-run', number: 1,
    observed: at(6), profile: ticket.proof, event: 'exit',
    artifacts: [{ id: 'note', digest: HELIOS_ARTIFACT_DIGEST, bytes: 64 }] });
  const trace = queryView('trace', { run: 'helios-run' }, 7);
  submit('helios-clean', 'mao', 7, { kind: 'cleanup', run: 'helios-run',
    evidence: trace.verifiedExit, observed: at(7), wipe: 'complete', note: '其他团队清理' });
  const closed = submit('helios-close', 'wei', 8, { kind: 'close', run: 'helios-run', note: '其他团队结算' });
  assert.equal(closed.status, 'complete');
  check('同台账其他团队 helios 走完批准-启动-退出-清理-结算', true);
}

// ---------- 目标项目 aurora：真实批准、按画像启动、连续观察含一条差异、处置与清理结算 ----------
const auroraProposed = submit('aurora-plan', 'lin', 20, { kind: 'propose', manifest: {
  project: 'aurora', title: '受控样本启动约束与退出清理复核', image: IMAGE,
  workingSet: { cores: 2, memory: 1024, scratch: 2048 }, minutes: 15,
  inputs: [
    { id: 'pub-corpus', digest: PUB_INPUT_DIGEST, class: 'public', readOnly: true },
    { id: 'secret-summary', digest: SECRET_INPUT_DIGEST, class: 'controlled', readOnly: true },
  ],
  resultClass: 'sealed', outputs: ['summary'],
} });
check('aurora 方案登记并产生规范指纹', /^[a-f0-9]{64}$/.test(auroraProposed.fingerprint));

const approval = submit('aurora-approve', 'wei', 21, { kind: 'decide', plan: 'aurora-plan',
  fingerprint: auroraProposed.fingerprint, decision: 'approve', until: at(180),
  note: '独立批准：受控输入、可擦除主机、封存结果与15分钟窗口' });
assert.equal(approval.status, 'approve');
check('独立复核人 wei（非作者 lin）批准具体指纹版本', approval.until === Date.parse(at(180)));

const auroraTicket = submit('aurora-run', 'zhen', 22,
  { kind: 'reserve', plan: 'aurora-plan', host: 'box-a', start: at(25) });
check('预约签发工作区约束画像与证明',
  hash(auroraTicket.profile) === auroraTicket.proof && /^[a-f0-9]{64}$/.test(auroraTicket.proof));

const started = submit('aurora-start', 'zhen', 25,
  { kind: 'start', run: 'aurora-run', profile: auroraTicket.profile });
assert.equal(started.status, 'running');
check('启动时现场完整画像重新校验通过（按批准约束启动）', started.proof === auroraTicket.proof);

const obs1 = submit('aurora-obs-1', 'qing', 26, { kind: 'observe', run: 'aurora-run', number: 1,
  observed: at(26), profile: auroraTicket.proof, event: 'snapshot', artifacts: [] });
assert.equal(obs1.through, 1);
const obs2 = submit('aurora-obs-2', 'qing', 27, { kind: 'observe', run: 'aurora-run', number: 2,
  observed: at(27), profile: WRONG_PROFILE, event: 'snapshot', artifacts: [] });
const obs3 = submit('aurora-obs-3', 'qing', 28, { kind: 'observe', run: 'aurora-run', number: 3,
  observed: at(28), profile: auroraTicket.proof, event: 'exit',
  artifacts: [{ id: 'summary', digest: SUMMARY_DIGEST, bytes: 160 }] });
const profileDeviation = obs2.added.find((row) => row.sequence === 2);
assert.deepEqual(profileDeviation.reasons, ['profile_changed']);
assert.deepEqual(obs3.added.find((row) => row.sequence === 3).reasons, []);
check('连续 1-2-3 观察收录，序号2画像偏差被台账裁决标出', obs3.through === 3 &&
  profileDeviation.reasons.includes('profile_changed'));

submit('aurora-case', 'wei', 29, { kind: 'open-case', run: 'aurora-run',
  summary: '序号2现场画像摘要与批准证明不一致，需独立处置' });
const auroraTrace = queryView('trace', { run: 'aurora-run' }, 30);
const exitEvidence = auroraTrace.verifiedExit;
assert.ok(/^[a-f0-9]{64}$/.test(exitEvidence));

const cleaned = submit('aurora-clean', 'mao', 31, { kind: 'cleanup', run: 'aurora-run',
  evidence: exitEvidence, observed: at(30), wipe: 'complete', note: '核对真实退出证据后完整擦除' });
assert.equal(cleaned.status, 'cleaned');
assert.equal(cleaned.exit, exitEvidence);
check('保管人 mao 凭真实退出证据登记 complete 清理（独立于退出观察者 qing）', true);

submit('aurora-case-resolve', 'wei', 32, { kind: 'resolve-case', case: 'aurora-case',
  evidence: exitEvidence, note: '错误画像摘要未用于结果，差异产物仅留审计线索' });
const closure = submit('aurora-close', 'wei', 33,
  { kind: 'close', run: 'aurora-run', note: '差异已处置，按 held 结算并退还容量' });
assert.equal(closure.status, 'held');
check('独立复核员结算：有已处置差异 → held，清理与退出证据链闭合', closure.status === 'held');

// ---------- 独立范围批准（具名票）：指定项目、工作区、外地人员、用途、五类事实 ----------
const grantResult = submit('grant-request-aurora', 'wei', 40, {
  kind: 'review-grant',
  grant: 'grant-aurora-01',
  project: 'aurora',
  run: 'aurora-run',
  party: 'ext-north-reviewer',
  purpose: '独立复核实验是否按批准约束启动，并依据真实退出完成清理',
  facts: ['approval', 'profile', 'continuity', 'cases', 'cleanup'],
  until: at(200),
  note: '仅限 aurora 项目 aurora-run 的五类获准事实；不含输入摘要原文与其他团队工作区',
});
assert.equal(grantResult.status, 'granted');
assert.deepEqual(grantResult.scope.facts,
  ['approval', 'profile', 'continuity', 'cases', 'cleanup']);
assert.equal(grantResult.scope.project, 'aurora');
assert.equal(grantResult.scope.run, 'aurora-run');
check('范围经独立复核人 wei 批准并绑定具名外地复核人 ext-north-reviewer（五类事实）', true);

// 只有全站审计员能出具材料；pack 追加 review-issue 锚点事件并写出检查点
const pack = reviewCliArgs([
  'pack', db, 'audit', at(41), 'grant-aurora-01', 'issue-aurora-01',
  bundlePath, checkpointPath,
], join(root));
assert.equal(pack.status, 0, pack.stderr);
const packInfo = pack.json;
assert.equal(packInfo.status, 'issued');
assert.ok(existsSync(bundlePath) && existsSync(checkpointPath));
const trustedCheckpoint = JSON.parse(readFileSync(checkpointPath, 'utf8'));
assert.deepEqual(trustedCheckpoint, { position: packInfo.position, head: packInfo.head });
check('审计员出具脱敏复核包，锚点检查点为原台账位置 ' + packInfo.position,
  /^[a-f0-9]{64}$/.test(packInfo.head));

// ---------- 场景一：外地复核人用可信检查点离线验真 ----------
const verified = reviewCliArgs(['verify', bundlePath, checkpointPath]);
assert.equal(verified.status, 0, verified.stderr);
const report = verified.json;
assert.equal(report.verified, true);
assert.equal(report.party, 'ext-north-reviewer');
assert.equal(report.project.id, 'aurora');
assert.equal(report.run, 'aurora-run');
assert.deepEqual(report.checkpoint, trustedCheckpoint);
check('合法材料通过检查点锚点、双覆盖根与台账包含证明',
  report.checks.includes('fact-coverage') && report.checks.includes('ledger-proofs'));

assert.equal(report.conclusions.approval.approved, true);
assert.equal(report.conclusions.approval.by, 'wei');
assert.equal(report.conclusions.approval.author, 'lin');
assert.equal(report.conclusions.approval.independent, true);
check('核验①批准：wei 独立批准 lin 的方案指纹', true);

assert.equal(report.conclusions.profile.startProof === report.conclusions.profile.proof, true);
assert.equal(report.conclusions.profile.startedBy, 'zhen');
assert.equal(report.conclusions.profile.constraintsFit, true);
assert.equal(report.conclusions.profile.hostClassification, 'controlled');
assert.equal(report.conclusions.profile.erasable, true);
assert.deepEqual(report.conclusions.profile.redactedInputs.map((i) => i.id),
  ['pub-corpus', 'secret-summary']);
check('核验②实际画像：启动画像证明=预约证明，资源/镜像/受控约束全部相符，输入摘要已脱敏', true);

assert.equal(report.conclusions.continuity.continuous, true);
assert.deepEqual(report.conclusions.continuity.sequences, [1, 2, 3]);
assert.deepEqual(report.conclusions.continuity.gaps, []);
assert.equal(report.conclusions.continuity.exitSequence, 3);
assert.deepEqual(report.conclusions.continuity.discrepancySequences, [2]);
check('核验③观察连续：1-2-3 无缺号、退出为第3条，重算裁决重现序号2画像偏差', true);

assert.equal(report.conclusions.cases.count, 1);
assert.equal(report.conclusions.cases.allClosed, true);
assert.equal(report.conclusions.cases.dispositions[0].id, 'aurora-case');
assert.equal(report.conclusions.cases.dispositions[0].closed, true);
check('核验④差异处置：aurora-case 已由 wei 依据退出证据 resolve 并留存差异证据', true);

assert.equal(report.conclusions.cleanup.wipe, 'complete');
assert.equal(report.conclusions.cleanup.exitMatches, true);
assert.equal(report.conclusions.cleanup.cleanerIndependent, true);
assert.equal(report.conclusions.cleanup.outcome, 'held');
assert.equal(report.conclusions.cleanup.closureConsistent, true);
check('核验⑤清理结论：complete 擦除绑定真实退出、清理人独立，结算 held 与差异事实一致', true);

// 脱敏与范围隔离：材料中不得出现不可外发摘要原值或其他团队任何记录
const bundleText = readFileSync(bundlePath, 'utf8');
for (const forbidden of [
  SECRET_INPUT_DIGEST, PUB_INPUT_DIGEST, HELIOS_INPUT_DIGEST, HELIOS_ARTIFACT_DIGEST,
  'helios', '日耀', 'box-b', 'open-notes', 'HELIOS',
]) {
  assert.ok(!bundleText.includes(forbidden), `材料泄漏了范围外内容：${forbidden}`);
}
assert.ok(bundleText.includes('"redacted": true'));
assert.ok(bundleText.includes('ext-north-reviewer'));
check('包内不含受控/公开输入摘要原值与 helios 团队任何字段，脱敏标记与范围票在包内', true);

// ---------- 场景二：缺少一条关键事实的材料必须被检出 ----------
const missingBundle = JSON.parse(bundleText);
missingBundle.factLeaves = missingBundle.factLeaves.filter((leaf) => leaf.id !== 'cleanup');
const missingPath = join(reviewerDir, 'material-missing-cleanup.json');
writeFileSync(missingPath, JSON.stringify(missingBundle), { mode: 0o600 });
const missingResult = reviewCliArgs(['verify', missingPath, checkpointPath]);
assert.equal(missingResult.status, 1);
assert.equal(missingResult.json.code, 'coverage_root');
check('删掉 cleanup 关键事实叶 → 事实覆盖根与锚点承诺不符，拒绝验证（coverage_root）',
  missingResult.json.message);

const replacedBundle = JSON.parse(bundleText);
const cleanupLeaf = replacedBundle.factLeaves.find((leaf) => leaf.id === 'cleanup');
cleanupLeaf.statement.closure.outcome = 'complete'; // 把 held 换成正常完成
const replacedPath = join(reviewerDir, 'material-replaced-outcome.json');
writeFileSync(replacedPath, JSON.stringify(replacedBundle), { mode: 0o600 });
const replacedResult = reviewCliArgs(['verify', replacedPath, checkpointPath]);
assert.equal(replacedResult.status, 1);
assert.equal(replacedResult.json.code, 'coverage_root');
check('换掉清理结算结论 → 叶子摘要变化，覆盖根检出替换（coverage_root）',
  replacedResult.json.message);

// 删掉一条观察事实同样被检出
const missingObs = JSON.parse(bundleText);
missingObs.factLeaves = missingObs.factLeaves.filter((leaf) => leaf.id !== 'obs:2');
const missingObsPath = join(reviewerDir, 'material-missing-observation.json');
writeFileSync(missingObsPath, JSON.stringify(missingObs), { mode: 0o600 });
const missingObsResult = reviewCliArgs(['verify', missingObsPath, checkpointPath]);
assert.equal(missingObsResult.status, 1);
assert.equal(missingObsResult.json.code, 'coverage_root');
check('删掉序号2观察（差异关键事实）→ 覆盖根检出遗漏', missingObsResult.json.message);

// 检查点被换也必须失败
const forgedCheckpoint = JSON.parse(readFileSync(checkpointPath, 'utf8'));
forgedCheckpoint.head = '0'.repeat(64);
const forgedCpPath = join(reviewerDir, 'checkpoint-forged.json');
writeFileSync(forgedCpPath, JSON.stringify(forgedCheckpoint), { mode: 0o600 });
const forgedCpResult = reviewCliArgs(['verify', bundlePath, forgedCpPath]);
assert.equal(forgedCpResult.status, 1);
assert.equal(forgedCpResult.json.code, 'checkpoint_head');
check('使用被替换的检查点 → 锚点摘要不符（checkpoint_head）', forgedCpResult.json.message);

// ---------- 场景三：具名发放撤回 ----------
const revoke = submit('revoke-grant-aurora', 'wei', 50, {
  kind: 'review-revoke', grant: 'grant-aurora-01',
  reason: '外地复核用途已完成，撤回该具名发放票',
});
assert.equal(revoke.status, 'revoked');
check('独立批准人 wei 办理 review-revoke，旧票 grant-aurora-01 标记撤回', true);

const reissuePath = join(reviewerDir, 'material-after-revocation.json');
const reissueCpPath = join(reviewerDir, 'checkpoint-after-revocation.json');
const reissue = reviewCliArgs(['pack', db, 'audit', at(51), 'grant-aurora-01',
  'issue-aurora-02', reissuePath, reissueCpPath], join(root));
assert.equal(reissue.status, 1);
assert.equal(reissue.json.code, 'grant_revoked');
assert.ok(!existsSync(reissuePath) && !existsSync(reissueCpPath));
check('撤回后凭旧票重新领取 → grant_revoked 拒绝且不产生新材料', reissue.json.message);

// 已经交出去的原始证据不受撤回影响：仍按当时约定范围与原检查点验真
const oldEvidence = reviewCliArgs(['verify', bundlePath, checkpointPath]);
assert.equal(oldEvidence.status, 0, oldEvidence.stderr);
const oldReport = oldEvidence.json;
assert.equal(oldReport.verified, true);
assert.equal(oldReport.checkpoint.position, trustedCheckpoint.position);
assert.equal(oldReport.checkpoint.head, trustedCheckpoint.head);
assert.equal(oldReport.conclusions.cleanup.outcome, 'held');
assert.equal(oldReport.party, 'ext-north-reviewer');
check('已交付证据在撤回后仍离线验真：范围票、五类结论与原检查点完全可复现', true);

// 撤回事件本身可被原台账审计，且正常审计/新增预约继续工作
const auditAfter = ledgerCommand('audit', 'audit');
assert.equal(auditAfter.status, 'verified');
check('原台账 audit 重放全部操作（含发放与撤回）仍 verified，through=' + auditAfter.through, true);
const stateCheck = ledgerCommand('verify-state', 'audit');
assert.equal(stateCheck.status, 'consistent');
const nextRun = submit('aurora-next', 'zhen', 55,
  { kind: 'reserve', plan: 'aurora-plan', host: 'box-a', start: at(60) });
assert.equal(nextRun.id, 'aurora-next');
const auditFinal = ledgerCommand('audit', 'audit');
assert.equal(auditFinal.status, 'verified');
check('撤回后原台账正常办理新预约并再次审计通过（清理释放的容量继续可用）',
  `through ${auditAfter.through} → ${auditFinal.through}`);

const summary = {
  demo: 'review-material-issuance',
  root,
  reviewerSite: reviewerDir,
  bundle: bundlePath,
  checkpoint: checkpointPath,
  packPosition: packInfo.position,
  checksPassed: checks.length,
  checks: checks.map((item) => item.name),
  scenarios: {
    legitimateProof: 'verified',
    missingKeyFact: missingResult.json.code,
    replacedFact: replacedResult.json.code,
    forgedCheckpoint: forgedCpResult.json.code,
    reissueAfterRevocation: reissue.json.code,
    deliveredEvidenceAfterRevocation: oldReport.verified ? 'still-verified' : 'failed',
    ledgerContinues: auditFinal.status,
  },
};
console.log(JSON.stringify(summary, null, 2));
console.log('REVIEW_DEMO_OK');
