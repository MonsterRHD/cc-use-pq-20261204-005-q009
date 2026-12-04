import { deviations, gaps, lastFrame } from '../observations/frames.mjs';
import { auditor } from '../policy/roster.mjs';
import { ensure, hash, own, time } from '../policy/values.mjs';
import { merkleProof, merkleRoot } from './merkle.mjs';
import { FACT_CATEGORIES, REVIEW_FORMAT } from './scope.mjs';

// 不可外发的输入摘要在材料中只保留按出具编号隔离的键控承诺，
// 原值仍只存在于隔离保管的原台账事件里（由台账覆盖树承诺其事件摘要）。
function redactInputs(inputs, issue) {
  return inputs.map((input) => ({
    id: input.id,
    class: input.class ?? null,
    readOnly: input.readOnly,
    digest: {
      redacted: true,
      commitment: hash({ v: 1, purpose: 'review-input-digest', issue, digest: input.digest }),
    },
  }));
}

function redactProfile(profile, issue) {
  return {
    version: profile.version,
    run: profile.run,
    plan: profile.plan,
    image: profile.image,
    host: profile.host,
    network: profile.network,
    privileges: profile.privileges,
    scratch: profile.scratch,
    resources: profile.resources,
    output: [...profile.output],
    resultClass: profile.resultClass,
    inputs: redactInputs(profile.inputs, issue),
  };
}

function findObservationEvent(events, runId, sequence) {
  return events.find((event) => {
    const input = event.input;
    if (!input || input.run !== runId) return false;
    if (input.kind === 'observe') return input.number === sequence;
    if (input.kind === 'observation-file') {
      return Array.isArray(input.items) && input.items.some((item) => item.number === sequence);
    }
    return false;
  }) ?? null;
}

function one(events, predicate, codeName, message) {
  const found = events.filter(predicate);
  ensure(found.length === 1, codeName, message);
  return found[0];
}

// 从已重放验证的台账状态与事件流中提取获准范围的事实，构造复核材料草稿。
// 不写入任何内容；出具承诺由 issuance 层经 Ledger.record 追加 review-issue 事件。
export function buildReviewBundle(ledger, params) {
  const { grant: grantId, issue, actor, at } = params;
  time(at);
  const replay = ledger.replay(Number.MAX_SAFE_INTEGER);
  ensure(replay.state, 'initialize', '资料库尚未登记');
  const state = replay.state;
  auditor(state, actor);

  const grant = own(state.reviewGrants, grantId);
  ensure(grant, 'grant_missing', '发放票不存在');
  ensure(!grant.revoked, 'grant_revoked', '发放票已撤回，不能凭旧票重新领取');
  if (grant.until !== null) ensure(Date.parse(at) <= grant.until, 'grant_expired', '发放票已过约定有效期');
  for (const category of grant.facts) ensure(FACT_CATEGORIES.includes(category), 'grant_facts', '范围含未知核查类别');

  const events = ledger.events();
  ensure(events.length === replay.position, 'ledger_position', '台账事件位置与重放结果不一致');
  ensure(events.at(-1)?.digest === replay.head, 'ledger_head', '台账链头与重放结果不一致');

  const run = own(state.runs, grant.run);
  ensure(run && run.project === grant.project, 'grant_scope', '发放票指向的工作区不存在或不属于指定项目');
  const plan = own(state.plans, run.plan);
  const projectEntry = state.roster.projects[grant.project];
  const hostEntry = state.roster.hosts[run.host];

  // 原台账全部事件位置→事件摘要的覆盖树：只暴露摘要与包含路径，不暴露任何事件内容。
  const indexLeaves = events.map((event) => hash({ position: event.position, digest: event.digest }));
  const ledgerRoot = merkleRoot(indexLeaves);

  const grantEvent = one(events,
    (e) => e.input?.kind === 'review-grant' && e.input.grant === grantId,
    'grant_source', '范围批准缺少台账事件');

  const defs = [];
  const add = (id, category, statement, sources) => {
    ensure(Array.isArray(sources) && sources.length > 0 && sources.every(Boolean),
      'fact_source', `事实 ${id} 缺少台账来源事件`);
    defs.push({ id, category, statement, sources });
  };

  // 0) 范围本身：独立批准的具名票及其约定边界。
  const scopeStatement = {
    ticket: grant.id,
    project: {
      id: projectEntry.id, title: projectEntry.title, classification: projectEntry.classification,
      limit: projectEntry.limit, maxMinutes: projectEntry.maxMinutes,
    },
    run: grant.run,
    party: grant.party,
    purpose: grant.purpose,
    facts: [...grant.facts],
    until: grant.until,
    note: grant.note,
    approvedBy: grant.by,
    approvedAt: grant.at,
  };
  add('scope', 'scope', scopeStatement, [grantEvent]);

  // 1) 批准：独立复核人对具体方案指纹的批准，以及获准的清单约束（输入摘要脱敏）。
  if (grant.facts.includes('approval')) {
    const proposeEvent = one(events, (e) => e.input?.kind === 'propose' && e.request === plan.id,
      'approval_source', '方案提出事件缺失');
    const decideEvent = one(events, (e) => e.input?.kind === 'decide' && e.input.plan === plan.id,
      'approval_source', '方案批准事件缺失');
    const decision = plan.decision;
    ensure(decision?.status === 'approve', 'approval_missing', '指定方案没有有效批准');
    add('approval', 'approval', {
      plan: plan.id,
      fingerprint: plan.fingerprint,
      decision: decision.status,
      by: decision.by,
      author: plan.author,
      at: decision.at,
      until: decision.until,
      note: decision.note,
      independent: decision.by !== plan.author,
      manifest: {
        title: plan.manifest.title,
        image: plan.manifest.image,
        workingSet: plan.manifest.workingSet,
        minutes: plan.manifest.minutes,
        resultClass: plan.manifest.resultClass,
        outputs: [...plan.manifest.outputs],
        inputs: redactInputs(plan.manifest.inputs, issue),
      },
    }, [proposeEvent, decideEvent]);
  }

  // 2) 实际画像：预约签发的约束摘要证明与启动时现场重新校验一致；敏感输入摘要脱敏。
  if (grant.facts.includes('profile')) {
    const reserveEvent = one(events, (e) => e.input?.kind === 'reserve' && e.request === run.id,
      'profile_source', '工作区预约事件缺失');
    const startEvent = one(events, (e) => e.input?.kind === 'start' && e.input.run === run.id,
      'profile_source', '工作区启动事件缺失');
    ensure(run.started, 'profile_missing', '工作区尚未按画像启动');
    add('profile', 'profile', {
      run: run.id,
      plan: run.plan,
      operator: run.operator,
      window: { start: run.start, end: run.end },
      proof: run.proof,
      startProof: startEvent.result?.proof ?? run.proof,
      started: { at: run.started.at, by: run.started.by },
      stopRequested: run.stopRequested,
      host: {
        id: hostEntry.id,
        classification: hostEntry.classification,
        erasable: hostEntry.erasable,
        images: [...hostEntry.images],
      },
      profile: redactProfile(run.profile, issue),
    }, [reserveEvent, startEvent]);
  }

  // 3) 观察连续性：每条观察一个事实叶，外加连续性汇总叶，缺号/抽条都会改变覆盖根。
  if (grant.facts.includes('continuity')) {
    const sequences = Object.keys(run.observations).map(Number).sort((a, b) => a - b);
    for (const sequence of sequences) {
      const frame = run.observations[sequence];
      const source = findObservationEvent(events, run.id, sequence);
      ensure(source, 'observation_source', `观察 ${sequence} 缺少台账事件`);
      add(`obs:${sequence}`, 'continuity', {
        sequence: frame.sequence,
        at: frame.at,
        actor: frame.actor,
        event: frame.event,
        profileCommitment: frame.profile,
        artifacts: frame.artifacts.map((artifact) => ({ ...artifact })),
        evidence: frame.evidence,
        acceptedAt: frame.acceptedAt,
        verdict: frame.verdict ?? null,
      }, [source]);
    }
    const exit = lastFrame(run);
    const exitSource = exit
      ? findObservationEvent(events, run.id, exit.sequence)
      : null;
    ensure(exitSource, 'continuity_exit', '缺少最后退出观察的台账来源');
    add('continuity', 'continuity', {
      run: run.id,
      accepted: run.accepted,
      highest: run.highest,
      gaps: gaps(run),
      sequences,
      exitSequence: exit?.event === 'exit' ? exit.sequence : null,
      exitEvidence: exit?.evidence ?? null,
      end: run.end,
      proof: run.proof,
      output: [...run.profile.output],
      stopRequested: run.stopRequested,
    }, [exitSource]);
  }

  // 4) 差异处置：已核差异、开案与独立 resolve 的处置记录。
  if (grant.facts.includes('cases')) {
    const found = deviations(run).map((frame) => ({
      sequence: frame.sequence,
      evidence: frame.evidence,
      reasons: frame.verdict.reasons,
      missing: frame.verdict.missing,
      unexpected: frame.verdict.unexpected,
    }));
    const caseRecords = run.case ? [own(state.cases, run.case)] : [];
    ensure(caseRecords.every((item) => item && item.run === run.id), 'case_ref', '差异事项回指不一致');
    const sources = [];
    if (run.case) {
      const openEvent = events.find((e) => e.input?.kind === 'open-case' && e.input.run === run.id);
      if (openEvent) sources.push(openEvent);
      const record = caseRecords[0];
      if (record?.closed) {
        const resolveEvent = events.find((e) => e.input?.kind === 'resolve-case' && e.input.case === record.id);
        if (resolveEvent) sources.push(resolveEvent);
      }
    }
    if (sources.length === 0) {
      sources.push(one(events, (e) => e.input?.kind === 'close' && e.input.run === run.id,
        'cases_source', '差异处置缺少台账来源事件'));
    }
    add('cases', 'cases', {
      run: run.id,
      deviationCount: found.length,
      deviations: found,
      cases: caseRecords.map((record) => ({
        id: record.id,
        owner: record.owner,
        openedAt: record.opened,
        summary: record.summary,
        evidence: [...record.evidence],
        closed: record.closed ? {
          by: record.owner,
          at: record.closed.at,
          note: record.closed.note,
          evidence: [...record.closed.evidence],
          exit: record.closed.exit,
          released: record.closed.released,
        } : null,
      })),
    }, sources);
  }

  // 5) 清理结论：清理人依据真实退出证据完整擦除，独立复核员最终结算。
  if (grant.facts.includes('cleanup')) {
    ensure(run.cleanup && run.closed, 'cleanup_missing', '工作区尚未完成清理与结算，不能出具清理结论');
    const cleanupEvent = one(events, (e) => e.input?.kind === 'cleanup' && e.input.run === run.id,
      'cleanup_source', '清理事件缺失');
    const closeEvent = one(events, (e) => e.input?.kind === 'close' && e.input.run === run.id,
      'cleanup_source', '结算事件缺失');
    add('cleanup', 'cleanup', {
      run: run.id,
      cleanup: {
        by: run.cleanup.by,
        observed: run.cleanup.at,
        received: run.cleanup.received,
        wipe: run.cleanup.decision,
        exitEvidence: run.cleanup.exit,
        note: run.cleanup.note,
      },
      closure: {
        at: run.closed.at,
        by: run.closed.by,
        outcome: run.closed.outcome,
        exitEvidence: run.closed.exit,
        note: run.closed.note,
      },
    }, [cleanupEvent, closeEvent]);
  }

  const leaves = defs.map((def, order) => ({
    id: def.id,
    category: def.category,
    order,
    statement: def.statement,
    sources: def.sources.map((event) => ({ position: event.position, digest: event.digest })),
  }));
  const factRoot = merkleRoot(leaves.map((leaf) => hash(leaf)));
  const ledgerProofs = {};
  for (const leaf of leaves) {
    ledgerProofs[leaf.id] = leaf.sources.map((source) => ({
      position: source.position,
      path: merkleProof(indexLeaves, source.position - 1),
    }));
  }

  const coverage = {
    algorithm: 'sha256-merkle-v1',
    factRoot,
    factCount: leaves.length,
    ledgerThrough: events.length,
    ledgerRoot,
  };
  const bundle = {
    schema: 1,
    kind: 'review-material',
    format: REVIEW_FORMAT,
    issue,
    actor,
    at,
    grant: scopeStatement,
    coverage,
    factLeaves: leaves,
    ledgerProofs,
    checkpoint: null,
    anchor: null,
  };
  const input = {
    kind: 'review-issue',
    grant: grantId,
    issue,
    factRoot,
    factCount: leaves.length,
    ledgerThrough: events.length,
    ledgerRoot,
  };
  return { bundle, input };
}
