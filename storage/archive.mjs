import { canonical, code, digest, ensure, hash, list, number, shape, time } from '../policy/values.mjs';
import { transition } from './operations.mjs';

export const genesis = '0'.repeat(64);
export const archiveSize = 8 * 1024 * 1024;
export const archiveLength = 1000;

function parseEntry(raw) {
  shape(raw, ['position', 'request', 'actor', 'at', 'input', 'result', 'parent', 'digest']);
  number(raw.position, 1, archiveLength, '记录位置');
  code(raw.request);
  code(raw.actor);
  time(raw.at);
  digest(raw.parent);
  const { digest: expected, ...fields } = raw;
  ensure(hash(fields) === digest(expected), 'archive_digest', '检查点归档材料摘要不符');
  return raw;
}

export function verifyArchive(raw, external) {
  shape(raw, ['schema', 'events']);
  shape(external, ['position', 'head']);
  ensure(raw.schema === 1, 'archive_schema', '不支持的归档版本');
  const position = number(external.position, 1, archiveLength, '可信位置');
  const expected = digest(external.head);
  const events = list(raw.events, position, position, parseEntry, (entry) => entry.request);
  let parent = genesis;
  let state = null;
  for (const [index, event] of events.entries()) {
    ensure(event.position === index + 1 && event.parent === parent,
      'archive_chain', '归档位置或链不连续');
    const next = transition(state, event);
    ensure(canonical(next.result) === canonical(event.result),
      'archive_result', '记录中的业务结果不可重放');
    parent = event.digest;
    state = next.state;
  }
  ensure(parent === expected, 'archive_head', '归档与独立保存的检查点不同');
  return { position, head: parent, events, state };
}

export function packArchive(events) {
  ensure(events.length >= 1 && events.length <= archiveLength, 'archive_bound', '归档记录数超限');
  const bundle = { schema: 1, events };
  ensure(Buffer.byteLength(canonical(bundle)) + 1 <= archiveSize,
    'archive_bound', '归档字节数超限，请选较早位置');
  return bundle;
}
