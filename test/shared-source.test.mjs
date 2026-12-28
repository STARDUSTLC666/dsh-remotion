import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { differences, digest, readManifest } from '../scripts/lib/shared-source.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const name = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).name
const peer = join(root, '..', name === 'dsh-hyperframes' ? 'dsh-remotion' : 'dsh-hyperframes')
const manifest = readManifest(root)
const hint = 'Review the shared changes, then run dsh-hyperframes/scripts/sync-skill-bundle.mjs'

test('vendored skills and media sources match the local manifest even in a standalone checkout', () => {
  assert.deepEqual(differences(root, manifest), [], hint)
})

test('vendored skills and media sources stay in sync', {
  skip: !existsSync(join(peer, 'package.json')) && 'Standalone checkout: sibling development source is unavailable',
}, () => {
  assert.deepEqual(readManifest(peer), manifest, hint)
  assert.deepEqual(differences(peer, manifest), [], hint)
})

test('shared source verification tolerates CRLF and reports both changed and missing files', t => {
  const dir = mkdtempSync(join(tmpdir(), 'media-source-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'same'), 'one\r\ntwo\r\n')
  writeFileSync(join(dir, 'changed'), 'two')
  assert.deepEqual(differences(dir, { same: digest('one\ntwo\n'), changed: digest('one'), absent: digest('') }),
    ['changed: changed', 'missing: absent'])
})
