import { calendar } from '../admission/calendar.mjs';
import { trace } from './trace.mjs';
import { cleanupQueue, utilization } from './summary.mjs';
import { checkCapacity, occupancy } from '../admission/capacity.mjs';
import { planOf, usablePlan } from '../admission/plans.mjs';
import { compatible, runOf } from '../admission/runs.mjs';
import { caseOf } from '../observations/cleanup.mjs';
import { deviations, gaps, lastFrame } from '../observations/frames.mjs';
import { resultView } from '../observations/results.mjs';
import { inputReport } from '../policy/inputs.mjs';
import { hostOf, member, projectOf } from '../policy/roster.mjs';
import { code, compare, ensure, minute, number, own, shape, time } from '../policy/values.mjs';

function status(run, at) {
  if (run.closed) return run.closed.outcome;
  if (run.cancelled) return 'cancelled';
  if (!run.started) return run.end <= at ? 'expired' : 'reserved';
  if (run.cleanup) return 'awaiting_close';
  if (lastFrame(run)?.event === 'exit') return 'awaiting_cleanup';
  if (run.stopRequested !== null) return 'stop_requested';
  if (run.end <= at) return 'overdue';
  return 'running';
}

function display(run, at) {
  return {
    id: run.id, plan: run.plan, project: run.project, host: run.host, start: run.start, end: run.end,
    status: status(run, at), through: run.accepted, highest: run.highest, missing: gaps(run),
    exceptions: deviations(run).length, case: run.case,
    stopped: run.stopRequested, cleared: run.cleanup?.received ?? null,
  };
}

function page(rows, raw) {
  const limit = number(raw.limit ?? 40, 1, 100, '页长');
  const after = raw.after === undefined ? '' : code(raw.after, '游标');
  const filtered = rows.filter((row) => row.id > after).sort((a, b) => compare(a.id, b.id));
  const items = filtered.slice(0, limit);
  return { items, next: filtered.length > limit ? items.at(-1).id : null };
}

function plan(state, actor, raw, at) {
  shape(raw, ['plan']);
  const item = planOf(state, raw.plan);
  member(state, actor, 'auditor', item.manifest.project);
  const runs = Object.values(state.runs).filter((run) => run.plan === item.id);
  const counts = {};
  for (const run of runs) {
    const name = status(run, at);
    counts[name] = (counts[name] ?? 0) + 1;
  }
  return { ...item, status: item.stop ? 'stopped' : !item.decision ? 'proposed' :
    item.decision.status === 'approve' && item.decision.until <= at ? 'expired' : item.decision.status,
    runs: counts };
}

function run(state, actor, raw, at) {
  shape(raw, ['run']);
  const record = runOf(state, raw.run);
  member(state, actor, 'auditor', record.project);
  return { ...display(record, at), operator: record.operator, proof: record.proof,
    cleanup: record.cleanup, closed: record.closed ? { at: record.closed.at, by: record.closed.by,
      outcome: record.closed.outcome, exit: record.closed.exit } : null };
}

function runs(state, actor, raw, at) {
  shape(raw, ['project'], ['host', 'status', 'limit', 'after']);
  const project = projectOf(state, raw.project);
  member(state, actor, 'auditor', project.id);
  const host = raw.host === undefined ? null : hostOf(state, raw.host).id;
  const selected = Object.values(state.runs).filter((item) =>
    item.project === project.id && (!host || item.host === host)).map((item) => display(item, at));
  const counts = {};
  for (const item of selected) counts[item.status] = (counts[item.status] ?? 0) + 1;
  const matches = raw.status === undefined ? selected : selected.filter((item) => item.status === raw.status);
  return { project: project.id, counts, ...page(matches, raw) };
}

function observations(state, actor, raw) {
  shape(raw, ['run'], ['after', 'limit', 'deviationsOnly']);
  const record = runOf(state, raw.run);
  member(state, actor, 'auditor', record.project);
  const after = number(raw.after ?? 0, 0, 4096, '序号游标');
  const limit = number(raw.limit ?? 50, 1, 150, '页长');
  ensure(raw.deviationsOnly === undefined || typeof raw.deviationsOnly === 'boolean',
    'boolean', 'deviationsOnly 须为布尔值');
  const found = Object.values(record.observations).filter((item) =>
    item.sequence > after && (!raw.deviationsOnly || item.verdict?.reasons.length))
    .sort((a, b) => a.sequence - b.sequence);
  const items = found.slice(0, limit).map((item) => ({
    sequence: item.sequence, evidence: item.evidence, at: item.at, acceptedAt: item.acceptedAt,
    actor: item.actor, event: item.event, verdict: item.verdict, artifacts: item.artifacts.length,
  }));
  return {
    run: record.id, applied: record.accepted, missing: gaps(record), items,
    next: found.length > limit ? items.at(-1).sequence : null,
  };
}

function caseDetail(state, actor, raw) {
  shape(raw, ['case']);
  const item = caseOf(state, raw.case);
  member(state, actor, 'auditor', item.project);
  return item;
}

function host(state, actor, raw, at) {
  shape(raw, ['host']);
  const item = hostOf(state, raw.host);
  for (const project of Object.keys(state.roster.projects)) member(state, actor, 'auditor', project);
  const restricted = own(state.frozenHosts, item.id) ?? null;
  return { host: item.id, restricted, capacity: item.capacity, ...occupancy(state, item.id, at) };
}

function preview(state, actor, raw, at) {
  shape(raw, ['plan', 'host', 'start']);
  const task = planOf(state, raw.plan);
  const target = hostOf(state, raw.host);
  member(state, actor, 'operator', task.manifest.project, target.id);
  const from = time(raw.start);
  const until = from + task.manifest.minutes * minute;
  ensure(from >= at && usablePlan(task, from, until), 'reservation_window', '该时间段不在批准范围');
  compatible(state, task, target);
  const result = checkCapacity(state, task, target, from, until, at);
  const { peak, ...visibleHost } = result.host;
  return { plan: task.id, host: target.id, from, until, capacity: { host: visibleHost, project: result.project } };
}

const queries = { plan, run, runs, host, observations, case: caseDetail,
  'input-impact': inputReport, utilization, trace, calendar, "cleanup-queue": cleanupQueue, 'result': resultView, preview };

export function query(state, actor, raw, atText) {
  ensure(state, 'initialize', '资料库尚未登记');
  shape(raw, ['view', 'input']);
  const at = time(atText);
  ensure(at >= state.now, 'view_time', '早期结果须关联历史位置');
  const handler = own(queries, raw.view);
  ensure(handler, 'unknown_view', '未知查询视图');
  return handler(state, actor, raw.input, at);
}
