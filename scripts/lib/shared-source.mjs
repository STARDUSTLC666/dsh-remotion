// Development only. The manifest keys define the files vendored by Remotion.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export const manifestPath = 'scripts/shared-source.json'

export function readManifest(root) {
  const manifest = JSON.parse(readFileSync(join(root, manifestPath), 'utf8'))
  if (!Object.hasOwn(manifest, 'scripts/lib/shared-source.mjs')) throw new Error('Incomplete shared source manifest')
  for (const path of Object.keys(manifest)) {
    if (!/^(?:scripts|src|templates|test)\/(?:[\w-]+\/)*[\w-]+(?:\.[\w-]+)*$/.test(path) || path === manifestPath) {
      throw new Error('Invalid shared path: ' + path)
    }
  }
  return manifest
}

export function digest(text) {
  return createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex')
}

export function differences(root, expected) {
  const changes = []
  for (const [file, hash] of Object.entries(expected)) {
    try {
      if (digest(readFileSync(join(root, file), 'utf8')) !== hash) changes.push('changed: ' + file)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      changes.push('missing: ' + file)
    }
  }
  return changes
}
