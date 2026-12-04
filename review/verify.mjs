import { digest, ensure, hash, number } from '../policy/values.mjs';
import { merkleRoot, verifyMerkleProof } from './merkle.mjs';
import { FACT_CATEGORIES } from './scope.mjs';

const HEX64 = /^[a-f0-9]{64}$/;

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

function asObject(value, code, label) {
  ensure(value && typeof value === 'object' && !Array.isArray(value), code, `${label}须为对象`);
  return value;
}

// 外地复核人入口：只需要材料包与另行保管的原台账检查点 {position,head}，
// 不打开数据库、不依赖当前台账状态——发放撤回后已交付证据仍按当时范围与检查点可验。
export function verifyReviewBundle(rawBundle, rawCheckpoint) {
  const bundle = asObject(rawBundle, 'bundle_schema', '复核材料');
  const checkpoint = asObject(rawCheckpoint, 'checkpoint_shape', '检查点');
  ensure(bundle.schema === 1 && bundle.kind === 'review-material',
    'bundle_schema', '不是受支持的复核材料包');
  const cpPosition = number(checkpoint.position, 1, Number.MAX_SAFE_INTEGER, '检查点位置');
  const cpHead = digest(checkpoint.head);

  const anchor = asObject(bundle.anchor, 'anchor_missing', '材料锚点事件');
  ensure(Number.isSafeInteger(anchor.position) && anchor.position === cpPosition,
    'checkpoint_anchor', '检查点位置与出具锚点事件不一致');
  ensure(typeof anchor.digest === 'string' && HEX64.test(anchor.digest),
    'anchor_digest', '锚点事件摘要无效');
  const anchorDigest = hash({
    position: anchor.position, request: anchor.request, actor: anchor.actor, at: anchor.at,
    input: anchor.input, result: anchor.result, parent: anchor.parent,
  });
  ensure(anchorDigest === anchor.digest, 'anchor_digest', '出具事件内容摘要不符，锚点已被改动');
  ensure(anchor.digest === cpHead, 'checkpoint_head', '材料锚点与可信原台账检查点不同');
  const anchorInput = asObject(anchor.input, 'anchor_binding', '锚点事件输入');
  ensure(anchorInput.kind === 'review-issue' && anchorInput.issue === bundle.issue,
    'anchor_binding', '锚点未绑定本出具编号');
  ensure(anchor.result?.status === 'issued', 'anchor_binding', '锚点事件不是成功出具记录');

  const leaves = Array.isArray(bundle.factLeaves) ? bundle.factLeaves : null;
  ensure(leaves && leaves.length > 0, 'leaves_missing', '材料缺少事实叶子');
  for (const leaf of leaves) {
    asObject(leaf, 'leaf_shape', '事实叶子');
    ensure(typeof leaf.id === 'string' && leaf.id.length > 0 &&
      (leaf.category === 'scope' || FACT_CATEGORIES.includes(leaf.category)),
    'leaf_shape', `事实叶子类别未知：${leaf?.id}`);
    ensure(leaf.statement && typeof leaf.statement === 'object', 'leaf_shape', `事实 ${leaf.id} 缺少陈述`);
    ensure(Array.isArray(leaf.sources) && leaf.sources.length > 0, 'leaf_sources', `事实 ${leaf.id} 缺少来源`);
  }

  // 事实覆盖根：任何叶子的删除、替换、重排都会改变重算根，与锚点承诺不符。
  const factRoot = merkleRoot(leaves.map((leaf) => hash(leaf)));
  const coverage = asObject(bundle.coverage, 'coverage_root', '覆盖声明');
  ensure(coverage.factRoot === factRoot && anchorInput.factRoot === factRoot,
    'coverage_root', '事实覆盖摘要不符：获准核查的关键事实被删去或换掉');
  ensure(coverage.factCount === leaves.length && anchorInput.factCount === leaves.length,
    'coverage_count', '事实数量与覆盖承诺不一致');
  ensure(coverage.ledgerRoot === anchorInput.ledgerRoot &&
    coverage.ledgerThrough === anchorInput.ledgerThrough, 'coverage_ledger', '台账覆盖承诺不一致');

  // 每条事实的来源事件都必须包含在锚点承诺的原台账前缀覆盖树中。
  const proofs = asObject(bundle.ledgerProofs, 'ledger_proof', '台账包含路径');
  for (const leaf of leaves) {
    const entries = proofs[leaf.id];
    ensure(Array.isArray(entries) && entries.length === leaf.sources.length,
      'ledger_proof', `事实 ${leaf.id} 缺少台账包含证明`);
    for (const source of leaf.sources) {
      ensure(Number.isSafeInteger(source.position) && HEX64.test(source.digest),
        'ledger_proof', `事实 ${leaf.id} 来源引用无效`);
      const entry = entries.find((item) => item.position === source.position);
      ensure(entry && Array.isArray(entry.path), 'ledger_proof',
        `事实 ${leaf.id} 来源事件 ${source.position} 缺少包含路径`);
      const indexLeaf = hash({ position: source.position, digest: source.digest });
      ensure(verifyMerkleProof(indexLeaf, entry.path, anchorInput.ledgerRoot),
        'ledger_proof', `来源事件位置 ${source.position} 不能在原台账覆盖树中验证`);
    }
  }

  const byId = new Map(leaves.map((leaf) => [leaf.id, leaf]));
  const scopeLeaf = byId.get('scope');
  ensure(scopeLeaf, 'scope_missing', '材料缺少独立批准的范围票');
  const grant = scopeLeaf.statement;
  ensure(anchorInput.grant === grant.ticket, 'grant_binding', '锚点未绑定范围票');
  ensure(bundle.grant && hash(bundle.grant) === hash(grant), 'grant_binding', '材料头部范围与范围票叶子不一致');
  ensure(Array.isArray(grant.facts) && grant.facts.length > 0 &&
    grant.facts.every((category) => FACT_CATEGORIES.includes(category)), 'grant_scope', '范围票类别无效');
  for (const leaf of leaves) {
    ensure(leaf.category === 'scope' || grant.facts.includes(leaf.category),
      'scope_exceeded', `材料含批准范围之外的事实类别：${leaf.category}`);
  }
  for (const category of grant.facts) {
    const id = category === 'continuity' ? 'continuity' : category;
    ensure(byId.has(id), 'fact_missing', `获准类别 ${category} 的关键事实缺失`);
  }

  const checks = ['checkpoint', 'anchor', 'fact-coverage', 'ledger-proofs', 'scope'];
  const conclusions = evaluateFacts(byId, grant, checks);

  return {
    verified: true,
    format: bundle.format,
    schema: bundle.schema,
    issue: bundle.issue,
    party: grant.party,
    purpose: grant.purpose,
    project: grant.project,
    run: grant.run,
    checkpoint: { position: cpPosition, head: cpHead },
    anchorPosition: anchor.position,
    factCount: leaves.length,
    root: factRoot,
    checks,
    conclusions,
  };
}

const sorted = (values) => [...values].sort((a, b) => String(a).localeCompare(String(b), 'en'));

function evaluateFacts(byId, grant, checks) {
  const result = {};

  // ---- 批准 ----
  const approvalLeaf = byId.get('approval');
  let approval = null;
  let profile = null;
  let continuity = null;
  let cases = null;
  let cleanup = null;
  const obsLeaves = [...byId.values()]
    .filter((leaf) => leaf.id.startsWith('obs:'))
    .sort((a, b) => a.statement.sequence - b.statement.sequence);
  const obsBySequence = new Map(obsLeaves.map((leaf) => [leaf.statement.sequence, leaf.statement]));

  if (grant.facts.includes('approval')) {
    const a = asObject(approvalLeaf.statement, 'fact_inconsistent', '批准事实');
    ensure(HEX64.test(a.fingerprint), 'fact_inconsistent', '批准指纹无效');
    ensure(a.decision === 'approve', 'fact_inconsistent', '范围票对应的方案未获批准');
    ensure(typeof a.by === 'string' && typeof a.author === 'string' && a.by !== a.author,
      'fact_inconsistent', '批准人须独立于方案作者');
    ensure(a.independent === true, 'fact_inconsistent', '批准独立性标记不实');
    ensure(Number.isSafeInteger(a.at) && Number.isSafeInteger(a.until) && a.until > a.at,
      'fact_inconsistent', '批准时间窗口无效');
    const manifest = asObject(a.manifest, 'fact_inconsistent', '批准清单');
    ensure(Number.isSafeInteger(manifest.minutes) && manifest.minutes > 0, 'fact_inconsistent', '批准时长无效');
    const ws = asObject(manifest.workingSet, 'fact_inconsistent', '工作集约束');
    for (const field of ['cores', 'memory', 'scratch']) {
      ensure(Number.isSafeInteger(ws[field]) && ws[field] > 0, 'fact_inconsistent', `工作集 ${field} 无效`);
      ensure(ws[field] <= grant.project.limit[field], 'fact_inconsistent',
        `实际工作集 ${field} 超过项目批准上限`);
    }
    ensure(manifest.minutes <= grant.project.maxMinutes, 'fact_inconsistent', '实验时长超过项目上限');
    ensure(Array.isArray(manifest.inputs), 'fact_inconsistent', '批准清单缺少输入');
    for (const input of manifest.inputs) {
      ensure(input.digest && input.digest.redacted === true && HEX64.test(input.digest.commitment),
        'fact_inconsistent', '不可外发输入摘要须以脱敏承诺呈现');
    }
    approval = {
      plan: a.plan, fingerprint: a.fingerprint, approved: true, by: a.by, author: a.author,
      independent: true, at: a.at, until: a.until, note: a.note,
    };
    checks.push('approval');
  }

  // ---- 实际画像 ----
  if (grant.facts.includes('profile')) {
    const p = asObject(byId.get('profile').statement, 'fact_inconsistent', '画像事实');
    ensure(HEX64.test(p.proof) && p.startProof === p.proof, 'fact_inconsistent',
      '启动画像证明与预约约束摘要不一致');
    ensure(p.started && p.started.by === p.operator, 'fact_inconsistent', '启动人须为预约运行人');
    ensure(Number.isSafeInteger(p.started.at) &&
      p.window.start <= p.started.at && p.started.at < p.window.end,
      'fact_inconsistent', '启动时点不在预约窗口内');
    const profileView = asObject(p.profile, 'fact_inconsistent', '现场画像');
    ensure(profileView.network === 'none' && profileView.privileges === 'restricted' &&
      profileView.scratch === 'ephemeral', 'fact_inconsistent', '画像隔离约束字段异常');
    ensure(HEX64.test(profileView.image) && p.host.images.includes(profileView.image),
      'fact_inconsistent', '画像镜像不在主机获准镜像清单内');
    for (const field of ['cores', 'memory', 'scratch']) {
      ensure(profileView.resources[field] <= grant.project.limit[field], 'fact_inconsistent',
        `画像资源 ${field} 超出项目上限`);
    }
    if (approval) {
      ensure(approval.plan === p.plan, 'fact_inconsistent', '批准与画像引用的方案不一致');
      ensure(approval.fingerprint !== p.proof, 'fact_inconsistent', '方案指纹与画像证明不应混淆');
      const m = byId.get('approval').statement.manifest;
      ensure(m.image === profileView.image, 'fact_inconsistent', '批准镜像与实际画像不一致');
      ensure(m.minutes * 60_000 === p.window.end - p.window.start, 'fact_inconsistent', '预约窗口与批准时长不一致');
      ensure(JSON.stringify(m.workingSet) === JSON.stringify(profileView.resources),
        'fact_inconsistent', '批准工作集与实际画像资源不一致');
      ensure(JSON.stringify([...m.outputs].sort()) === JSON.stringify([...profileView.output].sort()),
        'fact_inconsistent', '批准输出项与实际画像不一致');
      ensure(m.resultClass === profileView.resultClass, 'fact_inconsistent', '结果形式与批准不一致');
      ensure(m.inputs.length === profileView.inputs.length, 'fact_inconsistent', '批准输入与画像输入数量不一致');
      for (let i = 0; i < m.inputs.length; i += 1) {
        const left = m.inputs[i];
        const right = profileView.inputs[i];
        ensure(left.id === right.id && left.digest.commitment === right.digest.commitment,
          'fact_inconsistent', `输入 ${left.id} 的脱敏承诺在批准与画像间不一致`);
      }
      const controlled = m.inputs.some((input) => input.class === 'controlled');
      if (controlled) {
        ensure(grant.project.classification === 'controlled' &&
          p.host.classification === 'controlled' && p.host.erasable === true &&
          m.resultClass === 'sealed', 'fact_inconsistent', '受控输入未满足受控项目/可擦除主机/封存结果约束');
      }
    }
    profile = {
      run: p.run, proof: p.proof, startProof: p.startProof,
      proofMatch: p.startProof === p.proof,
      operator: p.operator,
      startedBy: p.started.by, startedAt: p.started.at,
      host: p.host.id, hostClassification: p.host.classification, erasable: p.host.erasable,
      stopRequested: p.stopRequested,
      redactedInputs: profileView.inputs.map((input) => ({
        id: input.id, class: input.class, readOnly: input.readOnly,
      })),
      constraintsFit: true,
    };
    checks.push('profile');
  }

  // ---- 观察连续性与裁决重算 ----
  if (grant.facts.includes('continuity')) {
    const c = asObject(byId.get('continuity').statement, 'fact_inconsistent', '连续性汇总');
    ensure(c.run === grant.run, 'fact_inconsistent', '连续性事实不属于指定工作区');
    ensure(Array.isArray(c.sequences) && c.sequences.length === obsLeaves.length,
      'fact_inconsistent', '观察叶子与连续性汇总数量不一致');
    ensure(JSON.stringify(c.sequences) === JSON.stringify([...c.sequences].sort((a, b) => a - b)),
      'fact_inconsistent', '观察序号未排序');
    const sequenceSet = new Set(c.sequences);
    ensure(sequenceSet.size === c.sequences.length, 'fact_inconsistent', '观察序号重复');
    for (let n = 1; n <= c.accepted; n += 1) {
      ensure(sequenceSet.has(n) && obsBySequence.has(n), 'fact_inconsistent', `已收录前缀缺少观察 ${n}`);
    }
    let previousAt = -Infinity;
    let exitCount = 0;
    const deviationSequences = [];
    for (const sequence of c.sequences) {
      const frame = obsBySequence.get(sequence);
      ensure(frame && frame.sequence === sequence, 'fact_inconsistent', `缺少观察 ${sequence} 的事实叶`);
      ensure(HEX64.test(frame.evidence), 'fact_inconsistent', `观察 ${sequence} 证据摘要无效`);
      ensure(Number.isSafeInteger(frame.at) && frame.at >= previousAt, 'observation_order',
        `观察 ${sequence} 的时点与序号顺序矛盾`);
      previousAt = frame.at;
      if (frame.event === 'exit') exitCount += 1;
      const verdict = asObject(frame.verdict, 'fact_inconsistent', `观察 ${sequence} 缺少裁决`);
      const reasons = new Set();
      const missing = [];
      const unexpected = [];
      if (profile && frame.profileCommitment !== profile.proof) reasons.add('profile_changed');
      if (frame.at >= c.end) reasons.add('overdue');
      if (profile && profile.stopRequested !== null &&
        frame.at >= profile.stopRequested && frame.event !== 'exit') reasons.add('work_after_stop');
      for (const artifact of frame.artifacts) {
        if (!c.output.includes(artifact.id)) unexpected.push(artifact.id);
      }
      if (unexpected.length) reasons.add('unexpected_output');
      if (frame.event === 'exit' && (!profile || profile.stopRequested === null ||
        frame.at < profile.stopRequested)) {
        for (const id of c.output) {
          if (!frame.artifacts.some((artifact) => artifact.id === id)) missing.push(id);
        }
        if (missing.length) reasons.add('missing_output');
      }
      ensure(JSON.stringify(sorted([...reasons])) === JSON.stringify(sorted(verdict.reasons ?? [])),
        'fact_inconsistent', `观察 ${sequence} 的差异裁决与 disclosed 事实重算不符`);
      ensure(JSON.stringify(sorted(unexpected)) === JSON.stringify(sorted(verdict.unexpected ?? [])),
        'fact_inconsistent', `观察 ${sequence} 的意外产物清单不符`);
      ensure(JSON.stringify(sorted(missing)) === JSON.stringify(sorted(verdict.missing ?? [])),
        'fact_inconsistent', `观察 ${sequence} 的缺失产物清单不符`);
      if ((verdict.reasons ?? []).length) deviationSequences.push(sequence);
    }
    ensure(exitCount === 1 && c.exitSequence === c.accepted,
      'exit_order', '退出观察必须是连续前缀的最后一条且唯一');
    const exitFrame = obsBySequence.get(c.exitSequence);
    ensure(exitFrame?.event === 'exit' && c.exitEvidence === exitFrame.evidence,
      'exit_evidence', '连续性汇总的退出证据与退出观察不一致');
    // 重算 1..highest 中已暂存区间的缺口，与台账 gaps 口径一致。
    const recomputedGaps = [];
    for (let next = c.accepted + 1; next <= c.highest; next += 1) {
      if (sequenceSet.has(next)) continue;
      const latest = recomputedGaps.at(-1);
      if (latest && latest.end === next - 1) latest.end = next;
      else recomputedGaps.push({ start: next, end: next });
    }
    ensure(JSON.stringify(recomputedGaps) === JSON.stringify(c.gaps),
      'continuity_gaps', '观察缺口声明与序号集合不符');
    continuity = {
      accepted: c.accepted, highest: c.highest, sequences: c.sequences, gaps: c.gaps,
      exitSequence: c.exitSequence, exitEvidence: c.exitEvidence,
      continuous: c.gaps.length === 0 && c.accepted === c.highest &&
        c.sequences.length === c.accepted,
      discrepancySequences: deviationSequences,
      exitActor: exitFrame.actor,
    };
    checks.push('continuity');
  }

  // ---- 差异处置 ----
  if (grant.facts.includes('cases')) {
    const k = asObject(byId.get('cases').statement, 'fact_inconsistent', '差异处置事实');
    ensure(k.run === grant.run, 'fact_inconsistent', '差异事实不属于指定工作区');
    ensure(k.deviationCount === k.deviations.length, 'fact_inconsistent', '差异计数不符');
    const declared = k.deviations.map((d) => d.sequence).sort((a, b) => a - b);
    if (continuity) {
      const recomputed = continuity.discrepancySequences;
      ensure(JSON.stringify(declared) === JSON.stringify(recomputed),
        'fact_inconsistent', '差异清单与观察裁决不一致');
      for (const deviation of k.deviations) {
        const frame = obsBySequence.get(deviation.sequence);
        ensure(frame && deviation.evidence === frame.evidence, 'fact_inconsistent',
          `差异 ${deviation.sequence} 的证据摘要与观察叶不一致`);
      }
    }
    for (const item of k.cases) {
      ensure(typeof item.id === 'string' && typeof item.owner === 'string', 'fact_inconsistent', '事项缺少编号或负责人');
      if (k.deviationCount > 0) ensure(item.closed, 'case_open', '存在差异但事项未完成处置');
      if (item.closed) {
        ensure(item.closed.by === item.owner, 'fact_inconsistent', '处置人须为开案复核人');
        if (continuity) ensure(item.closed.exit === continuity.exitEvidence,
          'case_exit', '处置引用的退出证据与真实退出不符');
        const evidence = sorted(item.closed.evidence ?? []);
        const expected = sorted(k.deviations.map((d) => d.evidence));
        ensure(JSON.stringify(evidence) === JSON.stringify(expected),
          'case_evidence', '处置留存的差异证据集合不完整或被替换');
      }
    }
    if (k.deviationCount === 0) ensure(k.cases.length === 0, 'fact_inconsistent', '无差异却登记了事项');
    cases = {
      count: k.cases.length,
      allClosed: k.cases.every((item) => item.closed),
      deviations: k.deviations.map((d) => ({ sequence: d.sequence, reasons: d.reasons })),
      dispositions: k.cases.map((item) => ({
        id: item.id, owner: item.owner, openedAt: item.openedAt, summary: item.summary,
        closed: Boolean(item.closed), note: item.closed?.note ?? null,
      })),
    };
    checks.push('cases');
  }

  // ---- 清理与结算结论 ----
  if (grant.facts.includes('cleanup')) {
    const u = asObject(byId.get('cleanup').statement, 'fact_inconsistent', '清理结论事实');
    ensure(u.run === grant.run, 'fact_inconsistent', '清理事实不属于指定工作区');
    const cu = asObject(u.cleanup, 'fact_inconsistent', '清理记录');
    const cl = asObject(u.closure, 'fact_inconsistent', '结算记录');
    ensure(cu.wipe === 'complete', 'wipe_incomplete', '清理未声明完整擦除');
    ensure(continuity && cu.exitEvidence === continuity.exitEvidence,
      'cleanup_exit', '清理引用的退出证据与连续观察的真实退出不一致');
    const exitFrame = continuity ? obsBySequence.get(continuity.exitSequence) : null;
    ensure(exitFrame && cu.by !== exitFrame.actor, 'cleanup_independence',
      '清理人不得是退出观察人');
    if (profile) ensure(cu.by !== profile.operator, 'cleanup_independence', '清理人不得是工作区运行人');
    ensure(Number.isSafeInteger(cu.observed) && Number.isSafeInteger(cu.received) &&
      exitFrame.at <= cu.observed && cu.observed <= cu.received,
      'cleanup_time', '清理时点不在退出之后与收录之前');
    ensure(cl.exitEvidence === cu.exitEvidence, 'closure_exit', '结算引用的退出证据与清理不一致');
    ensure(Number.isSafeInteger(cl.at) && cl.at >= cu.received, 'closure_time', '结算早于清理收录');
    ensure(['complete', 'held', 'stopped'].includes(cl.outcome), 'fact_inconsistent', '结算结论未知');
    const expectedOutcome = cases && cases.deviations.length > 0 ? 'held'
      : profile && profile.stopRequested !== null ? 'stopped' : 'complete';
    ensure(cl.outcome === expectedOutcome, 'closure_outcome',
      `结算结论 ${cl.outcome} 与获准事实推导的 ${expectedOutcome} 不符`);
    if (cl.outcome === 'held') ensure(cases?.allClosed, 'deviation_open', '差异未处置却结算为 held');
    if (profile) ensure(cl.by !== profile.operator, 'closure_independence', '结算人不得是运行人');
    cleanup = {
      by: cu.by, observed: cu.observed, received: cu.received, wipe: cu.wipe,
      exitMatches: cu.exitEvidence === continuity?.exitEvidence,
      cleanerIndependent: Boolean(exitFrame && cu.by !== exitFrame.actor &&
        (!profile || cu.by !== profile.operator)),
      closedBy: cl.by, closedAt: cl.at, outcome: cl.outcome,
      closureConsistent: cl.outcome === expectedOutcome,
      note: cu.note, closureNote: cl.note,
    };
    checks.push('cleanup');
  }

  return { approval, profile, continuity, cases, cleanup };
}
