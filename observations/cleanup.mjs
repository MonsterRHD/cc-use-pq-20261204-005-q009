import { runOf } from '../admission/runs.mjs';
import { member } from '../policy/roster.mjs';
import { code, digest, ensure, own, shape, text, time } from '../policy/values.mjs';
import { deviations, lastFrame } from './frames.mjs';

function coherentEnd(run) {
  const last = lastFrame(run);
  ensure(run.started && run.accepted === run.highest && last?.event === 'exit',
    'incomplete_exit', '先补齐实际退出观察及先前的序号');
  return last;
}

export function cleanup(state, actor, raw, now) {
  shape(raw, ['kind', 'run', 'evidence', 'observed', 'wipe', 'note']);
  const run = runOf(state, raw.run);
  member(state, actor, 'custodian', run.project, run.host);
  ensure(actor !== run.operator && !run.cleanup && !run.closed,
    'cleanup_actor', '需由另一现场保管人确认，且尚未清理');
  const exit = coherentEnd(run);
  ensure(exit.actor !== actor, 'cleanup_independence', '退出观察与清理须由不同人员核证');
  const observed = time(raw.observed);
  ensure(observed >= exit.at && observed <= now, 'cleanup_time', '清理时间须在退出后及收录前');
  ensure(digest(raw.evidence) === exit.evidence, 'cleanup_exit', '退出证据已变更或不匹配');
  ensure(raw.wipe === 'complete', 'wipe_incomplete', '仅完整擦除工作区才能恢复容量');
  run.cleanup = { by: actor, at: observed, received: now, decision: raw.wipe,
    exit: exit.evidence, note: text(raw.note, '清理说明') };
  return { run: run.id, status: 'cleaned', exit: exit.evidence };
}

export function closeRun(state, actor, raw, now) {
  shape(raw, ['kind', 'run', 'note']);
  const run = runOf(state, raw.run);
  member(state, actor, 'reviewer', run.project);
  ensure(actor !== run.operator && run.cleanup && !run.closed,
    'close_unavailable', '未清理或已关闭');
  const deviation = deviations(run);
  const incident = run.case ? own(state.cases, run.case) : null;
  ensure(!deviation.length || incident?.closed, 'deviation_open', '有差异须先明确处置');
  const exit = coherentEnd(run);
  run.closed = {
    at: now, by: actor, note: text(raw.note, '结算依据'), exit: exit.evidence,
    outcome: deviation.length ? 'held' : run.stopRequested !== null ? 'stopped' : 'complete',
    artifacts: deviation.length || run.stopRequested !== null ? [] : exit.artifacts,
  };
  return { run: run.id, status: run.closed.outcome, artifacts: run.closed.artifacts };
}

export function openCase(state, id, actor, raw, now) {
  shape(raw, ['kind', 'run', 'summary']);
  const run = runOf(state, raw.run);
  member(state, actor, 'reviewer', run.project);
  const facts = deviations(run);
  ensure(facts.length && !run.case && !run.closed, 'case_unavailable', '没有待处理的已核差异');
  run.case = id;
  state.cases[id] = { id, run: run.id, project: run.project, owner: actor, opened: now,
    summary: text(raw.summary, '差异说明'), evidence: facts.map((frame) => frame.evidence), closed: null };
  return { id, run: run.id, facts: facts.length };
}

export function caseOf(state, id) {
  const record = own(state.cases, code(id, '事项编号'));
  ensure(record, 'case_missing', '未登记差异事项');
  return record;
}

export function resolveCase(state, actor, raw, now) {
  shape(raw, ['kind', 'case', 'evidence', 'note']);
  const entry = caseOf(state, raw.case);
  const run = runOf(state, entry.run);
  member(state, actor, 'reviewer', run.project);
  ensure(entry.owner === actor && !entry.closed && run.cleanup,
    'case_authority', '仅指定复核人员可在清理后登记处置');
  const exit = coherentEnd(run);
  ensure(exit.evidence === digest(raw.evidence), 'case_exit', '处置不能引用其他工作区');
  entry.closed = { at: now, note: text(raw.note, '处置理由'),
    evidence: deviations(run).map((frame) => frame.evidence),
    released: false, exit: exit.evidence };
  return { id: entry.id, disposition: 'retain_for_audit', evidence: entry.closed.evidence };
}
