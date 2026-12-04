import { runOf } from '../admission/runs.mjs';
import { planOf } from '../admission/plans.mjs';
import { inputBlock } from '../policy/inputs.mjs';
import { member } from '../policy/roster.mjs';
import { code, digest, ensure, hash, hour, own, shape, text, time } from '../policy/values.mjs';

function controlled(run) {
  return run.profile.resultClass === 'sealed';
}

export function resultStatus(state, run, disposition, at) {
  if (!run.closed) return 'awaiting_close';
  if (run.closed.outcome !== 'complete') return 'audit_only';
  const formerlySuspended = Object.values(state.restorations).some((stop) => stop.project === run.project &&
    stop.at >= run.closed.at && run.profile.inputs.some((input) => input.digest === stop.digest));
  if (planOf(state, run.plan).stop || inputBlock(state, run) || formerlySuspended) return 'source_stopped';
  if (!disposition) return controlled(run) ? 'sealed' : 'awaiting_review';
  if (disposition.withdrawal) return 'withdrawn';
  if (at >= disposition.until) return 'expired';
  return disposition.decision === 'allow' ? 'available' : 'held';
}

export function reviewResult(state, id, actor, raw, now) {
  shape(raw, ['kind', 'run', 'manifest', 'decision', 'until', 'reason']);
  const run = runOf(state, raw.run);
  member(state, actor, 'reviewer', run.project);
  const task = planOf(state, run.plan);
  ensure(actor !== task.author && actor !== run.operator, 'result_independence', '结果发布须由独立人员复核');
  ensure(resultStatus(state, run, own(state.results, run.id), now) === 'awaiting_review',
    'result_unavailable', '仅已结算的非封存结果可复核公开');
  ensure(hash(run.closed.artifacts) === digest(raw.manifest),
    'result_manifest', '摘要未绑定已结算结果');
  ensure(['allow', 'hold'].includes(raw.decision), 'result_decision', '未知决议');
  const until = time(raw.until);
  ensure(until > now && until <= now + 24 * hour, 'result_window', '结果可查看窗口不得超过 24 小时');
  const record = {
    id, run: run.id, project: run.project, at: now, by: actor, decision: raw.decision,
    manifest: raw.manifest, until, reason: text(raw.reason, '复核意见'), withdrawal: null,
  };
  state.results[run.id] = record;
  return { id, run: run.id, status: resultStatus(state, run, record, now) };
}

export function withdrawResult(state, actor, raw, now) {
  shape(raw, ['kind', 'run', 'reason']);
  const run = runOf(state, raw.run);
  member(state, actor, 'reviewer', run.project);
  const record = own(state.results, run.id);
  ensure(record && record.decision === 'allow' && !record.withdrawal,
    'result_unavailable', '未找到可撤回的结果');
  record.withdrawal = { actor, at: now, reason: text(raw.reason, '撤回原因') };
  return { id: record.id, status: 'withdrawn' };
}

export function resultView(state, actor, raw, at) {
  shape(raw, ['run']);
  const run = runOf(state, raw.run);
  const record = own(state.results, run.id) ?? null;
  const who = own(state.roster.people, code(actor));
  const audit = who?.roles.includes('auditor');
  member(state, actor, audit ? 'auditor' : 'author', run.project);
  const status = resultStatus(state, run, record, at);
  const items = status === 'available' ? run.closed.artifacts : [];
  return { run: run.id, status, items, ...(audit ? { review: record } : {}) };
}
