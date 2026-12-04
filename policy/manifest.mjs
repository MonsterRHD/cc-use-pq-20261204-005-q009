import { capacity } from './roster.mjs';
import { boolean, choose, code, digest, ensure, hash, list, number, shape, text } from './values.mjs';

const rejectedMounts = new Set(['devices', 'runtime', 'system']);

function source(raw) {
  shape(raw, ['id', 'digest', 'class', 'readOnly']);
  const id = code(raw.id, '输入卷');
  ensure(!rejectedMounts.has(id), 'reserved_volume', '输入卷代号保留给平台');
  const readOnly = boolean(raw.readOnly, '输入卷只读');
  ensure(readOnly, 'writable_source', '共享输入必须为只读');
  return {
    id, digest: digest(raw.digest), class: choose(raw.class, ['public', 'controlled'], '输入分级'), readOnly,
  };
}

export function manifest(raw) {
  shape(raw, ['project', 'title', 'image', 'workingSet', 'minutes', 'inputs', 'resultClass', 'outputs']);
  return {
    project: code(raw.project), title: text(raw.title, '问题名称', 160), image: digest(raw.image),
    workingSet: capacity(raw.workingSet),
    minutes: number(raw.minutes, 1, 720, '工作区时长'),
    inputs: list(raw.inputs, 0, 40, source, (x) => x.id).sort((a, b) => a.id.localeCompare(b.id, 'en')),
    resultClass: choose(raw.resultClass, ['sealed', 'summary'], '结果形式'),
    outputs: list(raw.outputs, 1, 30, code, (x) => x).sort(),
  };
}

export function operationalProfile(task, host, runId) {
  return {
    version: 1, run: runId, plan: task.id, image: task.manifest.image, host: host.id,
    network: 'none', privileges: 'restricted', scratch: 'ephemeral', resources: task.manifest.workingSet,
    inputs: task.manifest.inputs.map(({ id, digest }) => ({ id, digest, readOnly: true })),
    output: task.manifest.outputs, resultClass: task.manifest.resultClass,
  };
}

export function verifyProfile(actual, expected) {
  shape(actual, ['version', 'run', 'plan', 'image', 'host', 'network', 'privileges', 'scratch',
    'resources', 'inputs', 'output', 'resultClass']);
  ensure(hash(actual) === hash(expected), 'profile_mismatch', '现场约束与批准工作区方案不一致');
}
