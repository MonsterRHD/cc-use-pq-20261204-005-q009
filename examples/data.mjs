import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const at = (tick) => new Date(Date.UTC(2026, 11, 4, 1, tick)).toISOString();
export const image = 'a'.repeat(64);
export const source = 'b'.repeat(64);
export const artifact = { id: 'summary', digest: 'c'.repeat(64), bytes: 160 };
export const resources = { cores: 2, memory: 512, scratch: 1024 };
const both = ['studio', 'classroom'];
const hosts = ['small', 'large', 'public'];

export function roster() {
  const capacity = { cores: 4, memory: 4096, scratch: 8192 };
  return {
    site: 'regional-lab',
    projects: [
      { id: 'studio', title: '研究室', classification: 'controlled', limit: { ...capacity, cores: 6 }, maxMinutes: 60 },
      { id: 'classroom', title: '实训室', classification: 'public', limit: capacity, maxMinutes: 30 },
    ],
    hosts: [
      { id: 'small', classification: 'controlled', erasable: true, capacity: resources, images: [image] },
      { id: 'large', classification: 'controlled', erasable: true, capacity, images: [image] },
      { id: 'public', classification: 'public', erasable: false, capacity, images: [image] },
    ],
    people: [
      { id: 'designer', roles: ['author', 'reviewer'], projects: both, hosts: [] },
      { id: 'teacher', roles: ['author'], projects: ['classroom'], hosts: [] },
      { id: 'review', roles: ['reviewer'], projects: both, hosts: [] },
      { id: 'review-next', roles: ['reviewer'], projects: both, hosts: [] },
      { id: 'desk', roles: ['operator', 'observer'], projects: both, hosts },
      { id: 'observer', roles: ['observer'], projects: both, hosts },
      { id: 'keeper', roles: ['custodian'], projects: both, hosts },
      { id: 'keeper-next', roles: ['custodian'], projects: both, hosts },
      { id: 'auditor', roles: ['auditor'], projects: both, hosts: [] },
      { id: 'class-audit', roles: ['auditor'], projects: ['classroom'], hosts: [] },
    ],
  };
}

export function proposal(options = {}) {
  return { kind: 'propose', manifest: {
    project: 'studio', title: '在合成样本里比较两份信息组织方式', image, workingSet: resources,
    minutes: 15, inputs: [{ id: 'local', digest: source, class: 'public', readOnly: true }],
    resultClass: 'summary', outputs: ['summary'], ...options,
  } };
}

export function reserve(plan, host, start) {
  return { kind: 'reserve', plan, host, start: at(start) };
}

export function observation(run, sequence, minute, options = {}) {
  return {
    kind: 'observe', run: run.id, number: sequence, observed: at(minute),
    profile: run.proof, event: 'snapshot', artifacts: [], ...options,
  };
}

export function finish(run, sequence, minute, items = [artifact]) {
  return observation(run, sequence, minute, { event: 'exit', artifacts: items });
}

export function withFolder(callback) {
  const root = mkdtempSync(join(tmpdir(), 'workspace-admission-'));
  try {
    return callback(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
