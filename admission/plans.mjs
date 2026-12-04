import { manifest } from '../policy/manifest.mjs';
import { member, projectOf } from '../policy/roster.mjs';
import { code, digest, ensure, hash, hour, own, shape, text, time } from '../policy/values.mjs';
import { within } from './capacity.mjs';

export function planOf(state, raw) {
  const plan = own(state.plans, code(raw, '方案'));
  ensure(plan, 'plan_missing', '未知方案');
  return plan;
}

export function propose(state, id, actor, raw, now) {
  shape(raw, ['kind', 'manifest']);
  const details = manifest(raw.manifest);
  const project = projectOf(state, details.project);
  member(state, actor, 'author', project.id);
  ensure(details.minutes <= project.maxMinutes && within(details.workingSet, project.limit),
    'plan_budget', '方案超过项目资源或时限');
  const controlled = details.inputs.some((input) => input.class === 'controlled');
  ensure(!controlled || (project.classification === 'controlled' && details.resultClass === 'sealed'),
    'input_class', '受控输入需要获准项目及封存结果');
  const fingerprint = hash(details);
  state.plans[id] = { id, manifest: details, fingerprint, author: actor, proposed: now, decision: null, stop: null };
  return { id, fingerprint, status: 'proposed' };
}

export function decide(state, actor, raw, now) {
  shape(raw, ['kind', 'plan', 'fingerprint', 'decision', 'until', 'note']);
  const record = planOf(state, raw.plan);
  member(state, actor, 'reviewer', record.manifest.project);
  ensure(actor !== record.author, 'self_review', '审批须由独立人办理');
  ensure(!record.decision && !record.stop, 'plan_decided', '方案已办理决定');
  ensure(digest(raw.fingerprint) === record.fingerprint, 'plan_digest', '方案摘要不同');
  ensure(['approve', 'return'].includes(raw.decision), 'decision', '不支持的审批决定');
  const until = raw.until === null ? null : time(raw.until);
  ensure(raw.decision === 'approve' ? until > now && until <= now + 48 * hour : until === null,
    'approval_period', '批准时间须限定在 48 小时内');
  record.decision = { by: actor, status: raw.decision, at: now, until, note: text(raw.note, '审批意见') };
  return { id: record.id, status: record.decision.status, until };
}

export function usablePlan(record, from, until) {
  return !record.stop && record.decision?.status === 'approve' &&
    record.decision.at <= from && until <= record.decision.until;
}

export function stopPlan(state, actor, raw, now) {
  shape(raw, ['kind', 'plan', 'note']);
  const record = planOf(state, raw.plan);
  member(state, actor, 'reviewer', record.manifest.project);
  ensure(record.decision?.status === 'approve' && !record.stop,
    'plan_not_stoppable', '只能停止已批准方案');
  record.stop = { actor, at: now, note: text(raw.note, '停止原因') };
  const stopped = [];
  const waiting = [];
  for (const run of Object.values(state.runs)) {
    if (run.plan !== record.id || run.closed || run.cancelled) continue;
    if (run.started) {
      run.stopRequested = now;
      waiting.push(run.id);
    } else if (run.end > now) {
      run.cancelled = { at: now, reason: 'plan_stopped' };
      stopped.push(run.id);
    }
  }
  return { plan: record.id, stopped, waiting };
}
