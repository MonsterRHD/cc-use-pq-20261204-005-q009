import { planOf } from '../admission/plans.mjs';
import { runOf } from '../admission/runs.mjs';
import { caseOf } from '../observations/cleanup.mjs';
import { lastFrame } from '../observations/frames.mjs';
import { member } from '../policy/roster.mjs';
import { number, own, shape } from '../policy/values.mjs';

function action(kind, at, actor, context) {
  return { kind, at, actor, ...context };
}

function coreTimeline(state, run) {
  const task = planOf(state, run.plan);
  const events = [
    action('proposal', task.proposed, task.author, { proof: task.fingerprint }),
    action('approval', task.decision.at, task.decision.by, { until: task.decision.until, proof: task.fingerprint }),
    action('reservation', run.created, run.operator, { proof: run.proof, host: run.host }),
  ];
  if (run.started) events.push(action('start', run.started.at, run.started.by, { proof: run.proof }));
  if (run.cancelled) events.push(action('cancel', run.cancelled.at, null, { reason: run.cancelled.reason }));
  if (run.stopRequested !== null) {
    events.push(action('stop_requested', run.stopRequested, null, { plan: run.plan }));
  }
  if (run.cleanup) {
    events.push(action('cleanup', run.cleanup.received, run.cleanup.by, {
      observed: run.cleanup.at, exit: run.cleanup.exit,
    }));
  }
  if (run.case) {
    const record = caseOf(state, run.case);
    events.push(action('case_open', record.opened, record.owner, { id: record.id, evidence: record.evidence }));
    if (record.closed) events.push(action('case_closed', record.closed.at, record.owner, {
      id: record.id, evidence: record.closed.evidence, released: record.closed.released,
    }));
  }
  if (run.closed) events.push(action('closed', run.closed.at, run.closed.by,
    { outcome: run.closed.outcome, exit: run.closed.exit }));
  const result = own(state.results, run.id);
  if (result) {
    events.push(action('result_reviewed', result.at, result.by, { manifest: result.manifest, result: result.decision }));
    if (result.withdrawal) events.push(action('result_withdrawn', result.withdrawal.at, result.withdrawal.actor, {}));
  }
  return events.sort((a, b) => a.at - b.at);
}

export function trace(state, actor, raw) {
  shape(raw, ['run'], ['observations']);
  const run = runOf(state, raw.run);
  member(state, actor, 'auditor', run.project);
  const limit = number(raw.observations ?? 20, 0, 100, '观察数');
  const observations = Object.values(run.observations).sort((a, b) => a.sequence - b.sequence);
  const sample = observations.slice(0, limit).map((row) => ({
    sequence: row.sequence, received: row.acceptedAt, at: row.at, evidence: row.evidence,
    verdict: row.verdict, actor: row.actor, event: row.event,
  }));
  const exit = lastFrame(run);
  return {
    run: run.id, timeline: coreTimeline(state, run), observations: sample,
    omitted: observations.length - sample.length,
    verifiedExit: exit?.event === 'exit' ? exit.evidence : null,
  };
}
