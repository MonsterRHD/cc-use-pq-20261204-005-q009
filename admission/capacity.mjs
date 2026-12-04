import { ensure } from '../policy/values.mjs';

export const dimensions = ['cores', 'memory', 'scratch'];
const zero = () => ({ cores: 0, memory: 0, scratch: 0 });

export function within(wanted, maximum) {
  return dimensions.every((field) => wanted[field] <= maximum[field]);
}

function occupied(run, at) {
  if (run.closed) return null;
  if (run.started) return { from: run.started.at, until: Infinity };
  return run.end <= at || run.cancelled ? null : { from: run.start, until: run.end };
}

function change(total, resource, sign) {
  for (const field of dimensions) total[field] += sign * resource[field];
}

export function capacityAt(state, bounds, select, maximum, requested, time) {
  const events = [];
  const relevant = Object.values(state.runs).filter(select);
  for (const run of relevant) {
    const period = occupied(run, time);
    if (!period) continue;
    const from = Math.max(bounds.from, period.from);
    const until = Math.min(bounds.until, period.until);
    if (from >= until) continue;
    events.push({ at: from, direction: 1, resource: run.resources });
    events.push({ at: until, direction: -1, resource: run.resources });
  }
  const total = zero();
  const high = zero();
  let first = null;
  events.sort((a, b) => a.at - b.at || a.direction - b.direction);
  for (const event of events) {
    change(total, event.resource, event.direction);
    if (event.direction < 0) continue;
    for (const field of dimensions) high[field] = Math.max(high[field], total[field]);
    if (!first && dimensions.some((field) => requested[field] + total[field] > maximum[field])) {
      first = { at: event.at, fields: dimensions.filter((field) => requested[field] + total[field] > maximum[field]) };
    }
  }
  if (!first && !within(requested, maximum)) {
    first = { at: bounds.from, fields: dimensions.filter((field) => requested[field] > maximum[field]) };
  }
  return { available: !first, first, peak: high };
}

export function checkCapacity(state, task, host, from, until, time, except = null) {
  const bounds = { from, until };
  const project = state.roster.projects[task.manifest.project];
  const other = (run) => run.id !== except;
  return {
    host: capacityAt(state, bounds, (run) => other(run) && run.host === host.id, host.capacity,
      task.manifest.workingSet, time),
    project: capacityAt(state, bounds, (run) => other(run) && run.project === project.id, project.limit,
      task.manifest.workingSet, time),
  };
}

export function requireCapacity(result) {
  ensure(result.host.available, 'host_capacity', '主机在该时间段的隔离容量不足');
  ensure(result.project.available, 'project_capacity', '项目在该时间段的总容量不足');
}

export function occupancy(state, host, at) {
  const rows = [];
  const totals = zero();
  for (const run of Object.values(state.runs)) {
    if (run.host !== host || run.closed || run.cancelled) continue;
    if (run.started) {
      change(totals, run.resources, 1);
      rows.push({ id: run.id, project: run.project, status: run.end <= at ? 'overdue' : 'occupied', end: run.end });
    } else if (at < run.end) {
      rows.push({ id: run.id, project: run.project, status: 'reserved', start: run.start, end: run.end });
    }
  }
  return { totals, rows };
}
