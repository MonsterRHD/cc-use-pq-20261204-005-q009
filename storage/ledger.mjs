import { DatabaseSync } from 'node:sqlite';
import { auditor } from '../policy/roster.mjs';
import { canonical, code, ensure, hash, number, time } from '../policy/values.mjs';
import { transition } from './operations.mjs';

import { archiveLength, genesis, packArchive, verifyArchive } from './archive.mjs';
const schema = `
  CREATE TABLE IF NOT EXISTS events (
    position INTEGER PRIMARY KEY,
    request TEXT NOT NULL UNIQUE,
    actor TEXT NOT NULL,
    at TEXT NOT NULL,
    time INTEGER NOT NULL,
    input TEXT NOT NULL CHECK(json_valid(input)),
    result TEXT NOT NULL CHECK(json_valid(result)),
    parent TEXT NOT NULL,
    digest TEXT NOT NULL UNIQUE
  ) STRICT;
  CREATE INDEX IF NOT EXISTS events_time ON events(time, position);
  CREATE TABLE IF NOT EXISTS projection (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    position INTEGER NOT NULL REFERENCES events(position),
    head TEXT NOT NULL,
    state TEXT NOT NULL CHECK(json_valid(state)),
    digest TEXT NOT NULL
  ) STRICT;
`;

export function rowValue(row) {
  const value = {
    position: row.position, request: row.request, actor: row.actor, at: row.at,
    input: JSON.parse(row.input), result: JSON.parse(row.result), parent: row.parent,
  };
  ensure(hash(value) === row.digest && time(value.at) === row.time,
    'ledger_digest', '流水内容与摘要不符，位置 ' + row.position);
  return value;
}

export class Ledger {
  constructor(file) {
    this.db = new DatabaseSync(file);
    try {
      this.db.exec('PRAGMA busy_timeout=4000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
      this.db.exec(schema);
    } catch (error) {
      this.close();
      throw error;
    }
  }

  close() {
    this.db.close();
  }

  transaction(operation, write = false) {
    this.db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    try {
      const result = operation();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  tail() {
    return this.db.prepare('SELECT * FROM events ORDER BY position DESC LIMIT 1').get();
  }

  projection() {
    return this.db.prepare('SELECT * FROM projection WHERE singleton=1').get();
  }

  read() {
    const projection = this.projection();
    const tail = this.tail();
    if (!projection && !tail) return null;
    ensure(projection && tail && projection.position === tail.position && projection.head === tail.digest,
      'projection_head', '业务状态与日志位置不同');
    rowValue(tail);
    const state = JSON.parse(projection.state);
    ensure(hash(state) === projection.digest && state.now === tail.time,
      'projection_digest', '保存的状态无法验证');
    return state;
  }

  writeProjection(position, head, state) {
    this.db.prepare(`
      INSERT INTO projection VALUES(1,?,?,?,?)
      ON CONFLICT(singleton) DO UPDATE SET position=excluded.position, head=excluded.head,
        state=excluded.state, digest=excluded.digest
    `).run(position, head, canonical(state), hash(state));
  }

  record(command) {
    const { request, actor, at, input } = command;
    code(request);
    code(actor);
    time(at);
    const data = canonical(input);
    return this.transaction(() => {
      const state = this.read();
      const former = this.db.prepare('SELECT * FROM events WHERE request=?').get(request);
      if (former) {
        const verified = rowValue(former);
        ensure(verified.actor === actor && canonical(verified.input) === data,
          'request_conflict', '请求号被别的经办人或内容使用');
        return { position: former.position, head: former.digest, duplicate: true, result: verified.result };
      }
      const tail = this.tail();
      const position = (tail?.position ?? 0) + 1;
      const parent = tail?.digest ?? genesis;
      const next = transition(state, command);
      const event = { position, request, actor, at, input, result: next.result, parent };
      const head = hash(event);
      this.insert(event, head);
      this.writeProjection(position, head, next.state);
      return { position, head, duplicate: false, result: next.result };
    }, true);
  }

  insert(event, head) {
    this.db.prepare('INSERT INTO events VALUES(?,?,?,?,?,?,?,?,?)')
      .run(event.position, event.request, event.actor, event.at, time(event.at),
        canonical(event.input), canonical(event.result), event.parent, head);
  }

  replay(cutoff) {
    let state = null;
    let head = genesis;
    let position = 0;
    for (const row of this.db.prepare('SELECT * FROM events WHERE position<=? ORDER BY position').iterate(cutoff)) {
      const value = rowValue(row);
      ensure(value.position === position + 1 && value.parent === head, 'ledger_parent', '流水顺序或链头不一致');
      const outcome = transition(state, value);
      ensure(canonical(outcome.result) === row.result, 'ledger_result', '历史业务结论不一致');
      state = outcome.state;
      position = value.position;
      head = row.digest;
    }
    return { position, state, head };
  }

  history(position, actor) {
    number(position, 1, Number.MAX_SAFE_INTEGER, '历史位置');
    return this.transaction(() => {
      const past = this.replay(position);
      ensure(past.position === position, 'history_missing', '该位置尚未登记');
      auditor(past.state, actor);
      return past;
    });
  }

  audit(actor, rebuild = false) {
    return this.transaction(() => {
      const replay = this.replay(Number.MAX_SAFE_INTEGER);
      ensure(replay.state, 'initialize', '资料库尚未登记');
      auditor(replay.state, actor);
      const projection = this.projection();
      const matches = projection?.position === replay.position && projection.head === replay.head &&
        projection.state === canonical(replay.state) && projection.digest === hash(replay.state);
      if (rebuild && !matches) this.writeProjection(replay.position, replay.head, replay.state);
      return { through: replay.position, head: replay.head,
        status: matches ? 'verified' : rebuild ? 'rebuilt' : 'projection_mismatch' };
    }, rebuild);
  }

  export(actor, position) {
    number(position, 1, archiveLength, '归档位置');
    return this.transaction(() => {
      const replay = this.replay(position);
      ensure(replay.position === position, 'history_missing', '归档位置尚未登记');
      auditor(replay.state, actor);
      const rows = this.db.prepare('SELECT * FROM events WHERE position<=? ORDER BY position').all(position);
      return packArchive(rows.map((row) => ({ ...rowValue(row), digest: row.digest })));
    });
  }

  restore(actor, raw, checkpoint) {
    return this.transaction(() => {
      ensure(!this.tail() && !this.projection(), 'restore_nonempty', '仅能恢复空资料库');
      const verified = verifyArchive(raw, checkpoint);
      auditor(verified.state, actor);
      for (const entry of verified.events) this.insert(entry, entry.digest);
      this.writeProjection(verified.position, verified.head, verified.state);
      return { status: 'restored', through: verified.position, head: verified.head };
    }, true);
  }

  // 返回带 digest 的完整事件值（digest 由 rowValue 校验），供复核材料锚点使用。
  event(position) {
    number(position, 1, Number.MAX_SAFE_INTEGER, '事件位置');
    const row = this.db.prepare('SELECT * FROM events WHERE position=?').get(position);
    ensure(row, 'history_missing', '该位置尚未登记');
    return { ...rowValue(row), digest: row.digest };
  }

  // 按位置返回全部已校验事件，供复核覆盖树与来源定位。
  events() {
    return this.db.prepare('SELECT * FROM events ORDER BY position').all()
      .map((row) => ({ ...rowValue(row), digest: row.digest }));
  }

  page(actor, after, limit) {
    number(after, 0, Number.MAX_SAFE_INTEGER, '游标');
    number(limit, 1, 150, '页长');
    return this.transaction(() => {
      const state = this.read();
      ensure(state, 'initialize', '资料库尚未登记');
      auditor(state, actor);
      const rows = this.db.prepare('SELECT * FROM events WHERE position>? ORDER BY position LIMIT ?')
        .all(after, limit + 1);
      const items = rows.slice(0, limit).map((row) => {
        const data = rowValue(row);
        return { position: data.position, request: data.request, actor: data.actor, at: data.at,
          kind: data.input.kind, head: row.digest };
      });
      return { items, next: rows.length > limit ? items.at(-1).position : null };
    });
  }
}
