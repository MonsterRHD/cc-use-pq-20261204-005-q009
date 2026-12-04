import { hostOf, member } from '../policy/roster.mjs';
import { code, digest, ensure, own, shape, text } from '../policy/values.mjs';
import { runOf } from './runs.mjs';

function fullHostCustodian(state, actor, host) {
  for (const project of Object.keys(state.roster.projects)) member(state, actor, 'custodian', project, host);
}

export function restrictHost(state, actor, raw, now) {
  shape(raw, ['kind', 'host', 'reason']);
  const host = hostOf(state, raw.host);
  fullHostCustodian(state, actor, host.id);
  ensure(!own(state.frozenHosts, host.id), 'host_already_restricted', '主机已限制');
  const active = [];
  const cancelled = [];
  for (const run of Object.values(state.runs)) {
    if (run.host !== host.id || run.closed || run.cancelled) continue;
    if (run.started) {
      run.stopRequested ??= now;
      active.push(run.id);
    } else if (run.end > now) {
      run.cancelled = { at: now, reason: 'host_restricted' };
      cancelled.push(run.id);
    }
  }
  state.frozenHosts[host.id] = { at: now, by: actor, reason: text(raw.reason, '限制原因'), active };
  return { host: host.id, status: 'restricted', active, cancelled };
}

export function clearHost(state, actor, raw, now) {
  shape(raw, ['kind', 'host', 'proof', 'note']);
  const host = hostOf(state, raw.host);
  fullHostCustodian(state, actor, host.id);
  const frozen = own(state.frozenHosts, host.id);
  ensure(frozen && actor !== frozen.by, 'host_clearance', '需要独立现场人员解除限制');
  shape(raw.proof, ['report', 'runs']);
  const report = digest(raw.proof.report);
  ensure(!own(state.clearanceReports, report), 'clearance_reused', '该维护回执已使用');
  ensure(Array.isArray(raw.proof.runs) && raw.proof.runs.length === frozen.active.length,
    'clearance_runs', '需要全部原工作区的清理结算');
  const seen = new Set();
  for (const id of raw.proof.runs) {
    code(id, '工作区');
    ensure(!seen.has(id) && frozen.active.includes(id), 'clearance_runs', '清理范围与原限制不符');
    const run = runOf(state, id);
    ensure(run.closed?.at >= frozen.at, 'host_still_occupied', '主机仍有未完成清理的工作区');
    seen.add(id);
  }
  state.clearanceReports[report] = { host: host.id, at: now, note: text(raw.note, '解除依据'), frozen };
  delete state.frozenHosts[host.id];
  return { host: host.id, status: 'available', report };
}
