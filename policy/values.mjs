import { createHash } from 'node:crypto';

export class Rejected extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function ensure(ok, code, message) {
  if (!ok) throw new Rejected(code, message);
}

export function shape(raw, fields, extra = []) {
  ensure(raw && typeof raw === 'object' && Object.getPrototypeOf(raw) === Object.prototype,
    'object', '需要 JSON 对象');
  const allowed = new Set([...fields, ...extra]);
  for (const field of fields) ensure(Object.hasOwn(raw, field), 'field_required', '缺少字段 ' + field);
  for (const field of Object.keys(raw)) ensure(allowed.has(field), 'unexpected_field', '未知字段 ' + field);
}

export function code(raw, label = '编号') {
  ensure(typeof raw === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(raw), 'identifier', label + ' 格式无效');
  return raw;
}

export function text(raw, label, max = 300) {
  ensure(typeof raw === 'string' && raw.length && raw.length <= max && raw.trim() === raw &&
    !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(raw), 'text', label + ' 格式无效');
  return raw;
}

export function number(raw, low, high, label) {
  ensure(Number.isSafeInteger(raw) && raw >= low && raw <= high, 'number', label + ' 超出范围');
  return raw;
}

export function choose(raw, options, label) {
  ensure(options.includes(raw), 'choice', label + ' 不受支持');
  return raw;
}

export function boolean(raw, label) {
  ensure(typeof raw === 'boolean', 'boolean', label + ' 须为布尔值');
  return raw;
}

export function list(raw, min, max, decode, key = null) {
  ensure(Array.isArray(raw) && raw.length >= min && raw.length <= max, 'array', '列表数量超限');
  const values = raw.map((item) => decode(item));
  if (key) ensure(new Set(values.map(key)).size === values.length, 'duplicate', '列表含重复项');
  return values;
}

export function time(raw) {
  ensure(typeof raw === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(raw),
    'timestamp', '时间须为 UTC 毫秒 ISO 格式');
  const result = Date.parse(raw);
  ensure(Number.isFinite(result) && new Date(result).toISOString() === raw, 'timestamp', '时间无效');
  return result;
}

export const iso = (value) => new Date(value).toISOString();
export const minute = 60_000;
export const hour = 60 * minute;
export const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
export const index = (items) => Object.fromEntries(items.map((x) => [x.id, x]));
export const own = (table, id) => Object.hasOwn(table, id) ? table[id] : undefined;

export function digest(raw) {
  ensure(typeof raw === 'string' && /^[a-f0-9]{64}$/.test(raw), 'digest', '需要小写 SHA-256');
  return raw;
}

function ordered(raw) {
  if (Array.isArray(raw)) return raw.map(ordered);
  if (raw && typeof raw === 'object' && Object.getPrototypeOf(raw) === Object.prototype) {
    return Object.fromEntries(Object.keys(raw).sort(compare).map((key) => [key, ordered(raw[key])]));
  }
  ensure(raw === null || typeof raw === 'string' || typeof raw === 'boolean' || Number.isSafeInteger(raw),
    'json_value', '仅支持普通 JSON 值和安全整数');
  return raw;
}

export const canonical = (raw) => JSON.stringify(ordered(raw));
export const hash = (raw) => createHash('sha256').update(canonical(raw)).digest('hex');
