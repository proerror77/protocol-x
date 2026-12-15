// Rebuild the Hong Kong line independently of the Workshop package.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build as eta } from '../traffic/build.mjs';
import { build as review } from '../traffic/review-build.mjs';
import { build as context } from '../traffic/context-build.mjs';
import { build as reconcile } from '../traffic/reconcile-build.mjs';
import { checkHongKong } from './check.mjs';
import { tocOntologyDocument } from './src/ontology.mjs';

// Hashes of the three installation files read back from the HK 3.1.4 host.
const hashes = {
  'implementation.mjs': '197ee7ea51359cbdcb0fe067b68dc3aeef169d51c0f6311d94a7eddfa5b3a57e',
  'toc-ontology.package.json': '29eb10de1b640b6f56d8d5a74c227f89faee5172e65fabbf6eff94571d8158a4',
  'manifest.json': '7070220316e7728e237edfe9f341e70217d97417f640edb7f4aeb3d546e26b2c',
};

export async function build(output) {
  checkHongKong(tocOntologyDocument);
  const root = await mkdtemp(join(tmpdir(), 'toc-hk-'));
  try {
    // The shared 3.0-era builder resolves paths relative to itself and writes
    // alongside the input. Give it a private working tree, never the live one.
    for (const dir of ['src', 'scripts']) await mkdir(join(root, dir));
    for (const file of ['src/ontology.mjs', 'implementation.mjs', 'scripts/build-package.mjs', 'scripts/lint-ontology.mjs']) {
      const prefix = file.startsWith('scripts/') ? '../' : './';
      await copyFile(new URL(prefix + file, import.meta.url), join(root, file));
    }
    execFileSync(process.execPath, [join(root, 'scripts/build-package.mjs')]);
    let source = root;
    for (const [index, step] of [eta, review, context, reconcile].entries()) {
      const next = join(root, '3.1.' + (index + 1));
      await step(source, next);
      source = next;
    }
    const files = new Map();
    for (const [name, hash] of Object.entries(hashes)) {
      const data = await readFile(join(source, name));
      assert.equal(createHash('sha256').update(data).digest('hex'), hash, name);
      files.set(name, data);
    }
    await mkdir(output, {mode: 0o700});
    for (const [name, data] of files) await writeFile(join(output, name), data, {flag: 'wx', mode: 0o600});
    return hashes;
  } finally {
    await rm(root, {recursive: true, force: true});
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  assert.equal(process.argv.length, 3, 'Usage: node foundry/hk/build.mjs <new-directory>');
  console.log(await build(resolve(process.argv[2])));
}
