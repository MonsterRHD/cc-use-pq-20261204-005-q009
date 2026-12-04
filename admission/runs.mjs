import { requireInputAccess } from '../policy/inputs.mjs';
import { operationalProfile, verifyProfile } from '../policy/manifest.mjs';
import { hostOf, member } from '../policy/roster.mjs';
import { code, ensure, hash, hour, minute, own, shape, text, time } from '../policy/values.mjs';
import { checkCapacity, requireCapacity } from './capacity.mjs';
import { planOf, usablePlan } from './plans.mjs';

export function runOf(state, raw) {
  const record = own(state.runs, code(raw, '凭据'));
  ensure(record, 'run_missing', '未知工作区凭据');
  return record;
}

export function compatible(state, task, host) {
  requireInputAccess(state, task);
  const data = task.manifest;
  ensure(host.images.includes(data.image) && !own(state.frozenHosts, host.id),
    'host_policy', '主机已限制或未登记批准镜像');
  const controlled = data.inputs.some((input) => input.class === 'controlled');
  ensure(!controlled || (host.classification === 'controlled' && host.erasable),
    'host_isolation', '此主机无法处理受控输入');
}

export function reserve(state, id, actor, raw, now) {
  shape(raw, ['kind', 'plan', 'host', 'start']);
  const task = planOf(state, raw.plan);
  const host = hostOf(state, raw.host);
  member(state, actor, 'operator', task.manifest.project, host.id);
  compatible(state, task, host);
  const start = time(raw.start);
  const end = start + task.manifest.minutes * minute;
  ensure(start >= now && start <= now + 24 * hour && usablePlan(task, start, end),
    'reservation_window', '预约超出当前批准范围');
  requireCapacity(checkCapacity(state, task, host, start, end, now));
  const profile = operationalProfile(task, host, id);
  const record = {
    id, plan: task.id, project: task.manifest.project, host: host.id, operator: actor,
    start, end, resources: task.manifest.workingSet, profile, proof: hash(profile),
    created: now, started: null, observations: {}, accepted: 0, highest: 0,
    stopRequested: null, cancelled: null, cleanup: null, closed: null, case: null,
  };
  state.runs[id] = record;
  return { id, start, end, profile, proof: record.proof };
}

export function startRun(state, actor, raw, now) {
  shape(raw, ['kind', 'run', 'profile']);
  const record = runOf(state, raw.run);
  member(state, actor, 'operator', record.project, record.host);
  ensure(actor === record.operator && !record.started && !record.cancelled && now >= record.start && now < record.end,
    'start_unavailable', '凭据非本人、已用或未在有效窗口');
  const task = planOf(state, record.plan);
  const host = hostOf(state, record.host);
  ensure(usablePlan(task, now, record.end), 'approval_ended', '批准已停止');
  compatible(state, task, host);
  verifyProfile(raw.profile, record.profile);
  requireCapacity(checkCapacity(state, task, host, now, record.end, now, record.id));
  record.started = { at: now, by: actor };
  return { id: record.id, status: 'running', proof: record.proof };
}

export function cancelRun(state, actor, raw, now) {
  shape(raw, ['kind', 'run', 'note']);
  const run = runOf(state, raw.run);
  member(state, actor, 'operator', run.project, run.host);
  ensure(actor === run.operator && !run.started && !run.cancelled, 'cancellation', '只能取消本人未启动预约');
  run.cancelled = { at: now, reason: text(raw.note, '取消理由') };
  return { id: run.id, status: 'cancelled' };
}
