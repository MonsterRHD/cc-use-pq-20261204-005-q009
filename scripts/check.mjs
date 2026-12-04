import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

for (const root of ['cli', 'policy', 'admission', 'observations', 'storage', 'report', 'review', 'examples', 'test']) {
  for (const name of readdirSync(root)) {
    if (!name.endsWith('.mjs')) continue;
    const result = spawnSync(process.execPath, ['--check', root + '/' + name], { stdio: 'inherit' });
    if (result.status !== 0) process.exit(result.status ?? 1);
  }
}
