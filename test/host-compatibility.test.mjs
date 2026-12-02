import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

for (const release of ['rc1', 'rc3']) {
  const installed = existsSync(new URL('../.audit/runtime-fixture/' + release + '/node_modules/@deepseek-ai/dsh-tools/lib/index.js', import.meta.url))
  test('official DSH ' + release + ' service lifecycle and route contract', { skip: installed ? false : 'Install exact official fixture dependencies; see TEST_REPORT.md', timeout: 30000 }, () => {
    const run = spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/host-compatibility.mjs', import.meta.url)), release], { encoding: 'utf8', timeout: 25000 })
    assert.ifError(run.error)
    assert.equal(run.status, 0, run.stderr + run.stdout)
    const result = JSON.parse(run.stdout.trim().split('\n').at(-1))
    assert.deepEqual(result.errors, [])
    assert.equal(result.checks.length, 14)
    for (const check of result.checks) assert.equal(check.pass, true, check.name + ': ' + JSON.stringify(check.evidence))
  })
}
