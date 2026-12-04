import { runOf } from '../admission/runs.mjs';
import { member } from '../policy/roster.mjs';
import { code, digest, ensure, hash, hour, list, number, own, shape, time } from '../policy/values.mjs';

function objectEvidence(raw) {
  shape(raw, ['id', 'digest', 'bytes']);
  return { id: code(raw.id), digest: digest(raw.digest), bytes: number(raw.bytes, 0, 2 ** 32, '结果大小') };
}

function parse(raw) {
  shape(raw, ['kind', 'run', 'number', 'observed', 'profile', 'event', 'artifacts']);
  const event = raw.event;
  ensure(['snapshot', 'exit'].includes(event), 'event', '未知观察');
  const artifacts = list(raw.artifacts, 0, 30, objectEvidence, (x) => x.id)
    .sort((a, b) => a.id.localeCompare(b.id, 'en'));
  ensure(event === 'exit' || !artifacts.length, 'premature_artifact', '工作中状态不能附结果');
  return {
    sequence: number(raw.number, 1, 4096, '观察序号'), at: time(raw.observed),
    profile: digest(raw.profile), event, artifacts,
  };
}

function verdict(run, frame) {
  const reasons = [];
  if (frame.profile !== run.proof) reasons.push('profile_changed');
  if (frame.at >= run.end) reasons.push('overdue');
  if (run.stopRequested !== null && frame.at >= run.stopRequested && frame.event !== 'exit') reasons.push('work_after_stop');
  const missing = [];
  const unexpected = frame.artifacts.filter(({ id }) => !run.profile.output.includes(id)).map(({ id }) => id);
  if (unexpected.length) reasons.push('unexpected_output');
  if (frame.event === 'exit' && (run.stopRequested === null || frame.at < run.stopRequested)) {
    for (const id of run.profile.output) {
      if (!frame.artifacts.some((artifact) => artifact.id === id)) missing.push(id);
    }
    if (missing.length) reasons.push('missing_output');
  }
  return { reasons, missing, unexpected };
}

function checkOrder(run, frame) {
  for (const other of Object.values(run.observations)) {
    const earlier = other.sequence < frame.sequence;
    ensure(earlier ? other.at <= frame.at : frame.at <= other.at,
      'observation_order', '观察时点与序号不一致');
    ensure(earlier ? other.event !== 'exit' : frame.event !== 'exit',
      'exit_order', '终止观察必须是最后一条');
  }
}

function incorporate(run, now) {
  const added = [];
  for (let frame; (frame = own(run.observations, run.accepted + 1));) {
    frame.verdict = verdict(run, frame);
    frame.acceptedAt = now;
    run.accepted += 1;
    added.push({ sequence: frame.sequence, ...frame.verdict });
  }
  return added;
}

export function observe(state, actor, raw, now) {
  const frame = parse(raw);
  const run = runOf(state, raw.run);
  member(state, actor, 'observer', run.project, run.host);
  ensure(actor !== run.operator, 'independent_observer', '运行人不能为自己提交观察证据');
  ensure(run.started, 'not_started', '工作区尚未启用');
  const existing = own(run.observations, frame.sequence);
  const evidence = hash({ ...frame, actor });
  if (existing) {
    ensure(existing.evidence === evidence, 'observation_conflict', '同序号对应其他材料或来源');
    return { run: run.id, status: 'duplicate', through: run.accepted, added: [] };
  }
  ensure(!run.closed && !run.cleanup && frame.at >= run.started.at && now >= frame.at && now - frame.at <= 24 * hour,
    'observation_window', '观察超出可收录窗口或会话已清理');
  ensure(frame.sequence <= run.accepted + 128, 'observation_gap', '接收窗口超出 128 个序号');
  checkOrder(run, frame);
  run.observations[frame.sequence] = { ...frame, actor, evidence, acceptedAt: null, verdict: null };
  run.highest = Math.max(run.highest, frame.sequence);
  const added = incorporate(run, now);
  return { run: run.id, status: added.length ? 'applied' : 'pending', through: run.accepted, added };
}

export function gaps(run) {
  const ranges = [];
  for (let next = run.accepted + 1; next <= run.highest; next += 1) {
    if (own(run.observations, next)) continue;
    const latest = ranges.at(-1);
    if (latest && latest.end === next - 1) latest.end = next;
    else ranges.push({ start: next, end: next });
  }
  return ranges;
}

export function lastFrame(run) {
  return own(run.observations, run.accepted) ?? null;
}

export function deviations(run) {
  return Object.values(run.observations).filter((frame) => frame.verdict?.reasons.length);
}
