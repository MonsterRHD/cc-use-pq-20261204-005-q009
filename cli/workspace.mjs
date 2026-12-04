#!/usr/bin/env node
import { resolve } from 'node:path';
import { Ledger } from '../storage/ledger.mjs';
import { input } from '../storage/files.mjs';
import { archiveSize } from '../storage/archive.mjs';
import { consistency } from '../report/invariants.mjs';
import { query } from '../report/queries.mjs';
import { ensure } from '../policy/values.mjs';

const help = `workspace DB init ACTOR AT REQUEST ROSTER.json
workspace DB submit ACTOR AT REQUEST OPERATION.json
workspace DB query ACTOR AT QUERY.json
workspace DB as-known ACTOR AT POSITION QUERY.json
workspace DB audit ACTOR
workspace DB rebuild ACTOR
workspace DB log ACTOR AFTER LIMIT
workspace DB verify-state ACTOR
workspace DB archive ACTOR POSITION
workspace DB restore ACTOR ARCHIVE.json CHECKPOINT.json

外地复核材料发放见独立命令：node cli/review.mjs --help
（review-grant / review-revoke 仍经本命令 submit 办理）`;

function arity(args, length) {
  ensure(args.length === length, 'arguments', '命令参数数量不正确');
}

function numeric(raw) {
  ensure(/^\d{1,16}$/.test(raw ?? ''), 'arguments', '应为整数');
  return Number(raw);
}

function dispatch(ledger, command, actor, args) {
  switch (command) {
    case 'init':
    case 'submit': {
      arity(args, 3);
      const [at, request, path] = args;
      const raw = input(path);
      ensure(command === 'init' || raw?.kind !== 'init', 'dedicated_init', '仅 init 能登记名册');
      return ledger.record({ actor, at, request, input: command === 'init' ? { kind: 'init', roster: raw } : raw });
    }
    case 'query': {
      arity(args, 2);
      const [at, path] = args;
      const raw = input(path);
      return ledger.transaction(() => query(ledger.read(), actor, raw, at));
    }
    case 'as-known': {
      arity(args, 3);
      const [at, position, path] = args;
      const prior = ledger.history(numeric(position), actor);
      return { through: prior.position, head: prior.head, data: query(prior.state, actor, input(path), at) };
    }
    case 'verify-state':
      arity(args, 0);
      return ledger.transaction(() => {
        const state = ledger.read();
        ensure(state, 'initialize', '资料库尚未登记');
        const tail = ledger.tail();
        return consistency(state, actor, { head: tail.digest });
      });
    case 'archive':
      arity(args, 1);
      return ledger.export(actor, numeric(args[0]));
    case 'restore':
      arity(args, 2);
      return ledger.restore(actor, input(args[0], archiveSize), input(args[1]));
    case 'audit':
    case 'rebuild':
      arity(args, 0);
      return ledger.audit(actor, command === 'rebuild');
    case 'log':
      arity(args, 2);
      return ledger.page(actor, numeric(args[0]), numeric(args[1]));
    default:
      ensure(false, 'arguments', '未知命令，可用 --help');
  }
}

function main([file, command, actor, ...args]) {
  if (!file || file === '--help') {
    console.log(help);
    return;
  }
  ensure(command && actor, 'arguments', '需要命令及操作人');
  process.umask(0o077);
  const ledger = new Ledger(resolve(file));
  try {
    const output = dispatch(ledger, command, actor, args);
    console.log(JSON.stringify(output));
    if (['projection_mismatch', 'inconsistent'].includes(output.status)) process.exitCode = 2;
  } finally {
    ledger.close();
  }
}

try {
  main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(JSON.stringify({ code: error.code ?? 'failed', message: error.message }) + '\n');
  process.exitCode = 1;
}
