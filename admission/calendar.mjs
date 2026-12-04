import { checkCapacity } from './capacity.mjs';
import { planOf, usablePlan } from './plans.mjs';
import { compatible } from './runs.mjs';
import { hostOf, member } from '../policy/roster.mjs';
import { compare, ensure, hour, list, minute, number, Rejected, shape, time } from '../policy/values.mjs';

function candidateTimes(state, project, host, earliest, latest) {
  const boundaries = new Set([earliest]);
  for (const run of Object.values(state.runs)) {
    if ((run.project === project || run.host === host) && !run.started && !run.closed && !run.cancelled &&
      run.end >= earliest && run.end <= latest) boundaries.add(run.end);
  }
  return [...boundaries].sort((a, b) => a - b);
}

function options(state, task, host, earliest, latest, now) {
  try {
    compatible(state, task, host);
  } catch (error) {
    if (error instanceof Rejected) return { host: host.id, status: error.code };
    throw error;
  }
  const duration = task.manifest.minutes * minute;
  for (const from of candidateTimes(state, task.manifest.project, host.id, earliest, latest)) {
    const until = from + duration;
    if (until > latest || !usablePlan(task, from, until)) break;
    const result = checkCapacity(state, task, host, from, until, now);
    if (result.host.available && result.project.available) {
      return { host: host.id, status: 'candidate', from, until };
    }
  }
  return { host: host.id, status: 'no_window' };
}

export function calendar(state, actor, raw, now) {
  shape(raw, ['plan', 'hosts', 'earliest', 'latest'], ['limit']);
  const task = planOf(state, raw.plan);
  const targets = list(raw.hosts, 1, 20, (id) => hostOf(state, id), (host) => host.id);
  const earliest = time(raw.earliest);
  const latest = time(raw.latest);
  ensure(earliest >= now && latest > earliest && latest <= now + 24 * hour,
    'calendar_window', '请指定当前起 24 小时内的窗口');
  ensure(task.decision?.status === 'approve' && !task.stop, 'plan_not_approved', '方案尚无有效审批');
  for (const host of targets) member(state, actor, 'operator', task.manifest.project, host.id);
  const evaluated = targets.map((host) => options(state, task, host, earliest, latest, now));
  const candidates = evaluated.filter((row) => row.status === 'candidate')
    .sort((a, b) => a.from - b.from || compare(a.host, b.host));
  const limit = number(raw.limit ?? 10, 1, 20, '候选上限');
  return {
    plan: task.id, candidates: candidates.slice(0, limit), omitted: Math.max(0, candidates.length - limit),
    unavailable: evaluated.filter((row) => row.status !== 'candidate'),
  };
}
