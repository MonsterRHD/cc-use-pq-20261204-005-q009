import { boolean, choose, code, digest, ensure, index, list, number, own, shape, text } from './values.mjs';

export const roles = ['author', 'reviewer', 'operator', 'observer', 'custodian', 'auditor'];
export const classes = ['public', 'controlled'];

export function capacity(raw) {
  shape(raw, ['cores', 'memory', 'scratch']);
  return {
    cores: number(raw.cores, 1, 512, '核数'),
    memory: number(raw.memory, 64, 1_048_576, '内存 MiB'),
    scratch: number(raw.scratch, 64, 8_388_608, '临时空间 MiB'),
  };
}

function project(raw) {
  shape(raw, ['id', 'title', 'classification', 'limit', 'maxMinutes']);
  return {
    id: code(raw.id), title: text(raw.title, '项目'),
    classification: choose(raw.classification, classes, '数据级别'),
    limit: capacity(raw.limit), maxMinutes: number(raw.maxMinutes, 1, 720, '单次时长'),
  };
}

function host(raw) {
  shape(raw, ['id', 'classification', 'capacity', 'erasable', 'images']);
  return {
    id: code(raw.id), classification: choose(raw.classification, classes, '主机可用级别'),
    capacity: capacity(raw.capacity), erasable: boolean(raw.erasable, '擦除证据能力'),
    images: list(raw.images, 1, 40, digest, (x) => x).sort(),
  };
}

function person(raw) {
  shape(raw, ['id', 'roles', 'projects', 'hosts']);
  return {
    id: code(raw.id), roles: list(raw.roles, 1, roles.length, (x) => choose(x, roles, '角色'), (x) => x),
    projects: list(raw.projects, 1, 60, code, (x) => x).sort(),
    hosts: list(raw.hosts, 0, 60, code, (x) => x).sort(),
  };
}

export function register(raw) {
  shape(raw, ['site', 'projects', 'hosts', 'people']);
  const projects = index(list(raw.projects, 1, 60, project, (row) => row.id));
  const hosts = index(list(raw.hosts, 1, 60, host, (row) => row.id));
  const people = index(list(raw.people, 1, 300, person, (row) => row.id));
  for (const p of Object.values(people)) {
    ensure(p.projects.every((id) => own(projects, id)) && p.hosts.every((id) => own(hosts, id)),
      'unknown_scope', '名册人员引用未知项目或主机');
    ensure(!p.roles.some((role) => ['observer', 'operator', 'custodian'].includes(role)) || p.hosts.length,
      'host_scope', '现场职责需要明确主机范围');
  }
  for (const id of Object.keys(projects)) {
    const candidates = Object.values(people).filter((who) => who.projects.includes(id));
    for (const role of roles) {
      ensure(candidates.some((who) => who.roles.includes(role)), 'uncovered_project', '项目缺少职责 ' + role);
    }
    ensure(candidates.some((who) => who.roles.includes('author') && candidates.some((reviewer) =>
      reviewer.id !== who.id && reviewer.roles.includes('reviewer'))),
    'no_independent_review', '项目缺少独立审批人员');
  }
  return { site: code(raw.site), projects, hosts, people };
}

export function member(state, actor, role, project, host = null) {
  const who = own(state.roster.people, code(actor, '角色代号'));
  ensure(who && who.roles.includes(role) && who.projects.includes(project) &&
    (!host || who.hosts.includes(host)), 'scope', '身份不具备此事项的项目或主机职责');
  return who;
}

export function projectOf(state, id) {
  const entry = own(state.roster.projects, code(id, '项目'));
  ensure(entry, 'project_missing', '未知项目');
  return entry;
}

export function hostOf(state, id) {
  const entry = own(state.roster.hosts, code(id, '主机'));
  ensure(entry, 'host_missing', '未知主机');
  return entry;
}

export function auditor(state, actor) {
  const who = own(state.roster.people, code(actor));
  ensure(who?.roles.includes('auditor') &&
    Object.keys(state.roster.projects).every((id) => who.projects.includes(id)),
  'audit_scope', '此操作需要全站审计资格');
}
