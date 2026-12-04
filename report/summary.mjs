import { deviations, gaps, lastFrame } from '../observations/frames.mjs';
import { member, projectOf } from '../policy/roster.mjs';
import { compare, number, shape } from '../policy/values.mjs';

function account(run, at) {
  const pending = !run.started && !run.cancelled && run.end > at;
  const billing = { minutes: 0, occupancyMinutes: 0 };
  if (!run.started) return { ...billing, pending, expired: !run.cancelled && !pending };
  const exit = lastFrame(run);
  const workUntil = exit?.event === 'exit' ? exit.at : at;
  billing.minutes = Math.ceil(Math.max(0, workUntil - run.started.at) / 60_000);
  billing.occupancyMinutes = Math.ceil(Math.max(0, (run.closed?.at ?? at) - run.started.at) / 60_000);
  return {
    ...billing, pending: false, expired: false, missing: gaps(run).length > 0,
    cancelled: Boolean(run.cancelled), overdue: !run.cleanup && at >= run.end,
    dispute: deviations(run).length > 0, open: run.closed === null,
  };
}

export function utilization(state, actor, raw, at) {
  shape(raw, ['project'], ['limit']);
  const project = projectOf(state, raw.project);
  member(state, actor, 'auditor', project.id);
  const limit = number(raw.limit ?? 20, 0, 100, '展开上限');
  const runs = Object.values(state.runs).filter((row) => row.project === project.id);
  const totals = { runs: runs.length, active: 0, queued: 0, expired: 0, cancelled: 0,
    uncertain: 0, overdue: 0, discrepancies: 0, workMinutes: 0, occupancyMinutes: 0 };
  const exceptions = [];
  for (const run of runs) {
    const record = account(run, at);
    totals.active += Number(Boolean(record.open));
    totals.queued += Number(record.pending);
    totals.expired += Number(record.expired);
    totals.cancelled += Number(Boolean(run.cancelled));
    totals.uncertain += Number(Boolean(record.missing));
    totals.discrepancies += Number(Boolean(record.dispute));
    totals.overdue += Number(Boolean(record.overdue));
    totals.workMinutes += record.minutes;
    totals.occupancyMinutes += record.occupancyMinutes;
    if (record.missing || record.dispute || record.overdue) {
      exceptions.push({ id: run.id, minutes: record.minutes, occupancyMinutes: record.occupancyMinutes,
        gaps: gaps(run), discrepancy: Boolean(record.dispute), overdue: Boolean(record.overdue) });
    }
  }
  exceptions.sort((a, b) => compare(a.id, b.id));
  return { project: project.id, totals, items: exceptions.slice(0, limit), omitted: Math.max(0, exceptions.length - limit) };
}

export function cleanupQueue(state, actor, raw, at) {
  shape(raw, ['project'], ['limit']);
  const project = projectOf(state, raw.project);
  member(state, actor, 'auditor', project.id);
  const limit = number(raw.limit ?? 40, 1, 100, '页长');
  const rows = [];
  for (const run of Object.values(state.runs)) {
    if (run.project !== project.id || !run.started || run.closed) continue;
    const last = lastFrame(run);
    const blocked = run.cleanup ? 'requires_close' : last?.event === 'exit' ? 'requires_cleanup' :
      gaps(run).length ? 'requires_observations' : 'requires_exit';
    rows.push({
      id: run.id, host: run.host, blocked, overdue: run.end <= at,
      resources: run.resources, requestedStop: run.stopRequested,
      evidence: last?.event === 'exit' ? last.evidence : null,
    });
  }
  rows.sort((a, b) => Number(b.overdue) - Number(a.overdue) || compare(a.id, b.id));
  const totals = {};
  for (const row of rows) totals[row.blocked] = (totals[row.blocked] ?? 0) + 1;
  return { project: project.id, totals, items: rows.slice(0, limit), omitted: Math.max(0, rows.length - limit) };
}
