import { propose, decide, stopPlan } from '../admission/plans.mjs';
import { cancelRun, reserve, startRun } from '../admission/runs.mjs';
import { clearHost, restrictHost } from '../admission/hosts.mjs';
import { closeRun, cleanup, openCase, resolveCase } from '../observations/cleanup.mjs';
import { observationFile } from '../observations/intake.mjs';
import { observe } from '../observations/frames.mjs';
import { reviewResult, withdrawResult } from '../observations/results.mjs';
import { releaseInput, stopInput } from '../policy/inputs.mjs';
import { auditor, register } from '../policy/roster.mjs';
import { grantReview, issueReview, revokeReview } from '../review/scope.mjs';
import { code, ensure, own, shape, time } from '../policy/values.mjs';

const flows = {
  propose: (s, c, raw) => propose(s, c.request, c.actor, raw, c.now),
  reserve: (s, c, raw) => reserve(s, c.request, c.actor, raw, c.now),
  'open-case': (s, c, raw) => openCase(s, c.request, c.actor, raw, c.now),
  'review-result': (s, c, raw) => reviewResult(s, c.request, c.actor, raw, c.now),
  ...Object.fromEntries(Object.entries({
    decide, 'stop-plan': stopPlan, start: startRun, cancel: cancelRun, observe, 'observation-file': observationFile, cleanup, close: closeRun,
    'restrict-host': restrictHost, 'clear-host': clearHost, 'resolve-case': resolveCase,
    'stop-input': stopInput, 'release-input': releaseInput, 'withdraw-result': withdrawResult,
    'review-grant': grantReview, 'review-revoke': revokeReview, 'review-issue': issueReview,
  }).map(([kind, handler]) => [kind, (s, c, raw) => handler(s, c.actor, raw, c.now)])),
};

export function transition(state, { actor, request, at, input }) {
  const now = time(at);
  code(request, '请求代号');
  code(actor, '人员代号');
  if (!state) {
    shape(input, ['kind', 'roster']);
    ensure(input.kind === 'init', 'initialize', '先经全站审计员登记名册');
    const roster = register(input.roster);
    const initial = { roster, now, plans: {}, runs: {}, cases: {}, frozenHosts: {},
      clearanceReports: {}, inputStops: {}, restorations: {}, results: {},
      reviewGrants: {}, reviewIssues: {} };
    auditor(initial, actor);
    return { state: initial, result: { status: 'initialized', site: roster.site } };
  }
  ensure(now >= state.now, 'time_order', '登记时间不得倒退');
  ensure(input && typeof input === 'object' && !Array.isArray(input), 'operation', '操作须为对象');
  const apply = own(flows, input.kind);
  ensure(apply, 'operation', '未知办理操作');
  const result = apply(state, { actor, request, now }, input);
  state.now = now;
  return { state, result };
}
