import { member, projectOf } from './roster.mjs';
import { digest, ensure, own, shape, text } from './values.mjs';

export function inputBlock(state, run) {
  return run.profile.inputs.find((input) => own(state.inputStops, run.project + '/' + input.digest)) ?? null;
}

export function requireInputAccess(state, task) {
  ensure(!task.manifest.inputs.some((input) => own(state.inputStops, task.manifest.project + '/' + input.digest)),
    'input_suspended', '本项目的批准输入目前停用');
}

export function stopInput(state, actor, raw, now) {
  shape(raw, ['kind', 'project', 'digest', 'reason']);
  const project = projectOf(state, raw.project);
  member(state, actor, 'reviewer', project.id);
  const id = digest(raw.digest);
  const key = project.id + '/' + id;
  ensure(!own(state.inputStops, key), 'input_suspended', '此输入已经停用');
  const result = { project: project.id, digest: id, actor, at: now, reason: text(raw.reason, '停用原因') };
  state.inputStops[key] = result;
  const cancelled = [];
  const draining = [];
  for (const run of Object.values(state.runs)) {
    if (run.project !== project.id || run.cancelled || run.closed || !inputBlock(state, run)) continue;
    if (run.started) {
      run.stopRequested ??= now;
      draining.push(run.id);
    } else if (run.end > now) {
      run.cancelled = { at: now, reason: 'input_suspended' };
      cancelled.push(run.id);
    }
  }
  return { ...result, cancelled, draining };
}

export function releaseInput(state, actor, raw, now) {
  shape(raw, ['kind', 'project', 'digest', 'proof', 'reason']);
  const project = projectOf(state, raw.project);
  member(state, actor, 'reviewer', project.id);
  const id = digest(raw.digest);
  const key = project.id + '/' + id;
  const former = own(state.inputStops, key);
  ensure(former && former.actor !== actor, 'input_clearance', '输入恢复需要独立复核人');
  const proof = digest(raw.proof);
  ensure(!own(state.restorations, proof), 'proof_exists', '该验收摘要已使用');
  const busy = Object.values(state.runs).some((run) => run.project === project.id && run.started &&
    !run.closed && run.profile.inputs.some((input) => input.digest === id));
  ensure(!busy, 'input_still_running', '仍有未完成清理的用料工作区');
  state.restorations[proof] = { ...former, restoredAt: now, restoredBy: actor, note: text(raw.reason, '恢复理由') };
  delete state.inputStops[key];
  return { project: project.id, digest: id, status: 'available', proof };
}

export function inputReport(state, actor, raw) {
  shape(raw, ['project', 'digest']);
  const project = projectOf(state, raw.project);
  member(state, actor, 'auditor', project.id);
  const id = digest(raw.digest);
  const current = own(state.inputStops, project.id + '/' + id) ?? null;
  const restored = Object.entries(state.restorations).filter(([, info]) =>
    info.project === project.id && info.digest === id).map(([proof, value]) => ({ proof, ...value }));
  const runs = Object.values(state.runs).filter((record) => record.project === project.id &&
    record.profile.inputs.some((input) => input.digest === id)).map((record) => ({
    id: record.id, stopRequested: record.stopRequested, outcome: record.closed?.outcome ?? null,
    cancelled: record.cancelled?.reason ?? null,
  }));
  return { project: project.id, digest: id, current, restored, runs };
}
