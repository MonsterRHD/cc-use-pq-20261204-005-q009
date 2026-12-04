import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { ensure, Rejected } from '../policy/values.mjs';

const defaultLimit = 2 * 1024 * 1024;

function collect(fd, max) {
  const chunks = [];
  let bytes = 0;
  while (bytes <= max) {
    const next = Buffer.allocUnsafe(Math.min(32 * 1024, max + 1 - bytes));
    const read = readSync(fd, next, 0, next.length, null);
    if (!read) break;
    chunks.push(next.subarray(0, read));
    bytes += read;
  }
  ensure(bytes <= max, 'input_size', '输入超过大小限制');
  return Buffer.concat(chunks, bytes);
}

function parse(buffer) {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer));
  } catch {
    throw new Rejected('json_input', '需要有效 UTF-8 JSON');
  }
}

export function input(name, limit = defaultLimit) {
  ensure(name, 'input', '请给出 JSON 文件或 -');
  if (name === '-') return parse(collect(0, limit));
  const before = lstatSync(name);
  ensure(before.isFile() && before.nlink === 1 && before.size <= limit, 'input_file', '不是有界单链接普通文件');
  const fd = openSync(name, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const current = fstatSync(fd);
    ensure(current.isFile() && current.ino === before.ino && current.dev === before.dev && current.nlink === 1,
      'input_file', '打开时输入文件已替换');
    const body = collect(fd, limit);
    const after = fstatSync(fd);
    ensure(body.length === current.size && current.size === after.size &&
      current.ctimeMs === after.ctimeMs && current.mtimeMs === after.mtimeMs,
    'input_changed', '输入文件在读取期间变化');
    return parse(body);
  } finally {
    closeSync(fd);
  }
}
