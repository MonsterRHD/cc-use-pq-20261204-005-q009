#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Ledger } from '../storage/ledger.mjs';
import { input } from '../storage/files.mjs';
import { ensure } from '../policy/values.mjs';
import { issueMaterial } from '../review/issuance.mjs';
import { verifyReviewBundle } from '../review/verify.mjs';

const help = `复核材料发放与离线核验

  node cli/review.mjs pack DB ACTOR AT GRANT ISSUE BUNDLE.json [CHECKPOINT.json]
    由全站审计员从原台账出具指定发放票(GRANT)的脱敏复核包；
    追加 review-issue 锚点事件，写出材料包与另行保管的检查点 {position,head}。

  node cli/review.mjs verify BUNDLE.json CHECKPOINT.json
    外地复核人离线核验：检查点锚点、事实覆盖根、台账包含证明与五项结论；
    不访问数据库，发放撤回不影响已交付证据的验证。

流程：项目独立复核人先经 workspace submit 办理 review-grant（独立范围批准），
需要撤回时办理 review-revoke；之后由审计员执行 pack。`;

function writeJson(path, value) {
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
}

function main(argv) {
  const [command, ...args] = argv;
  if (!command || command === '--help' || command === '-h') {
    console.log(help);
    return;
  }
  process.umask(0o077);
  if (command === 'pack') {
    ensure(args.length >= 6 && args.length <= 7, 'arguments',
      '用法：review pack DB ACTOR AT GRANT ISSUE BUNDLE.json [CHECKPOINT.json]');
    const [db, actor, at, grant, issue, bundlePath, checkpointPath] = args;
    const ledger = new Ledger(resolve(db));
    try {
      const { bundle, checkpoint } = issueMaterial(ledger, { actor, at, grant, issue });
      writeJson(bundlePath, bundle);
      if (checkpointPath) writeJson(checkpointPath, checkpoint);
      console.log(JSON.stringify({
        status: 'issued',
        bundle: bundlePath,
        checkpointFile: checkpointPath ?? null,
        position: checkpoint.position,
        head: checkpoint.head,
        issue,
        grant,
        factCount: bundle.coverage.factCount,
      }));
    } finally {
      ledger.close();
    }
    return;
  }
  if (command === 'verify') {
    ensure(args.length === 2, 'arguments', '用法：review verify BUNDLE.json CHECKPOINT.json');
    const [bundlePath, checkpointPath] = args;
    const bundle = input(bundlePath, 32 * 1024 * 1024);
    const checkpoint = input(checkpointPath, 64 * 1024);
    const report = verifyReviewBundle(bundle, checkpoint);
    console.log(JSON.stringify(report));
    return;
  }
  ensure(false, 'arguments', '未知 review 命令，可用 --help 查看用法');
}

try {
  main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(JSON.stringify({
    verified: false,
    code: error.code ?? 'failed',
    message: error.message,
  }) + '\n');
  process.exitCode = 1;
}
