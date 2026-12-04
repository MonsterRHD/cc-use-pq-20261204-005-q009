import { roster, at, proposal, reserve, observation, finish } from '../examples/data.mjs';
import { Ledger } from '../storage/ledger.mjs';
import { query } from '../report/queries.mjs';

export function setup(file = ':memory:', edit = null) {
  const ledger = new Ledger(file);
  const people = roster();
  edit?.(people);
  const submit = (request, actor, tick, input) => ledger.record({ request, actor, at: at(tick), input });
  const run = (request, actor, tick, input) => submit(request, actor, tick, input).result;
  run('initialize', 'auditor', 0, { kind: 'init', roster: people });
  function plan(code = 'experiment', tick = 1, options = {}, expiration = 100) {
    const record = run(code, 'designer', tick, proposal(options));
    run('approve-' + code, 'review', tick + 1, {
      kind: 'decide', plan: record.id, fingerprint: record.fingerprint,
      decision: 'approve', until: at(expiration), note: '批准',
    });
    return record;
  }
  const book = (key, tick, plan, host, start) => run(key, 'desk', tick, reserve(plan, host, start));
  const start = (ticket, tick, profile = ticket.profile) => run('start-' + ticket.id, 'desk', tick,
    { kind: 'start', run: ticket.id, profile });
  const watch = (ticket, n, observed, received = observed, extras = {}) => run('observe-' + ticket.id + '-' + n,
    'observer', received, observation(ticket, n, observed, extras));
  const exit = (ticket, n, observed, received = observed, items = undefined) => run('observe-' + ticket.id + '-' + n,
    'observer', received, finish(ticket, n, observed, items));
  function read(view, data, tick, actor = 'auditor') {
    return ledger.transaction(() => query(ledger.read(), actor, { view, input: data }, at(tick)));
  }
  function clear(ticket, tick, actor = 'keeper', extras = {}) {
    const trace = read('trace', { run: ticket.id }, tick);
    return run('clean-' + ticket.id, actor, tick, {
      kind: 'cleanup', run: ticket.id, evidence: trace.verifiedExit, observed: at(tick),
      wipe: 'complete', note: '检查已擦除', ...extras,
    });
  }
  const close = (ticket, tick) => run('close-' + ticket.id, 'review', tick, {
    kind: 'close', run: ticket.id, note: '核对并结算',
  });
  return { ledger, submit, run, plan, book, start, watch, exit, read, clear, close };
}
