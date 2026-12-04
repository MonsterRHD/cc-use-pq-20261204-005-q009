import { runOf } from '../admission/runs.mjs';
import { canonical, ensure, list, number, shape } from '../policy/values.mjs';
import { observe } from './frames.mjs';

function item(raw) {
  shape(raw, ['number', 'observed', 'profile', 'event', 'artifacts']);
  number(raw.number, 1, 4096, '观察序号');
  return raw;
}

export function observationFile(state, actor, raw, now) {
  shape(raw, ['kind', 'run', 'items']);
  const run = runOf(state, raw.run);
  const input = list(raw.items, 1, 100, item);
  const bySequence = new Map();
  for (const row of input) {
    const former = bySequence.get(row.number);
    ensure(!former || canonical(former) === canonical(row), 'file_conflict', '同一材料文件包含不同的同序号证据');
    if (!former) bySequence.set(row.number, row);
  }
  const items = [...bySequence.values()].sort((a, b) => a.number - b.number);
  const records = [];
  const applied = [];
  for (const row of items) {
    const result = observe(state, actor, { kind: 'observe', run: run.id, ...row }, now);
    records.push({ sequence: row.number, status: result.status });
    applied.push(...result.added);
  }
  return { run: run.id, accepted: run.accepted, input: input.length, unique: items.length, records, applied };
}
