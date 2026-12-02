import test from 'node:test'
import assert from 'node:assert/strict'
import { cleanMediaLog } from '../lib/media-log.js'

const canary = 'CANARY_secret-123'
for (const [label, input, expected] of [
  ['bare token', 'token=' + canary, 'token=[redacted]'],
  ['password', 'password: ' + canary, 'password: [redacted]'],
  ['Bearer authorization', 'Authorization: Bearer ' + canary, 'Authorization: [redacted]'],
  ['Bearer value', 'Request failed: Bearer ' + canary, 'Request failed: Bearer [redacted]'],
  ['JSON token', '{"token":"' + canary + '","status":"failed"}', '{"token":"[redacted]","status":"failed"}'],
  ['JSON authorization', '{"Authorization": "Bearer ' + canary + '"}', '{"Authorization": "[redacted]"}'],
  ['single-quoted password', "password='" + canary + " with spaces'", "password='[redacted]'"],
  ['API key', 'api_key=' + canary, 'api_key=[redacted]'],
  ['camel-case API key', '{"apiKey": "' + canary + '"}', '{"apiKey": "[redacted]"}'],
  ['hyphenated API key', 'X-Api-Key: ' + canary, 'X-Api-Key: [redacted]'],
  ['query key', 'https://example.test/asset?key=' + canary + '&quality=80', 'https://example.test/asset?key=[redacted]&quality=80'],
  ['query token', 'https://example.test/asset?access_token=' + canary + '&next=1', 'https://example.test/asset?access_token=[redacted]&next=1'],
  ['query API key', 'https://example.test/asset?API_KEY=' + canary + '#result', 'https://example.test/asset?API_KEY=[redacted]#result'],
  ['URL credentials', 'https://user:' + canary + '@registry.example/pkg', 'https://[redacted]@registry.example/pkg'],
]) {
  test('log redacts ' + label + ' without leaking the canary', () => {
    const output = cleanMediaLog(input)
    assert.equal(output, expected)
    assert.equal(output.includes(canary), false)
  })
}

test('log retains non-sensitive diagnostics and removes ANSI color sequences', () => {
  assert.equal(cleanMediaLog('\x1b[31mError: fetch failed\x1b[0m (HTTP 503)'), 'Error: fetch failed (HTTP 503)')
  assert.equal(cleanMediaLog('tokenizer ready; key frame 12; filename=sample.mp4'), 'tokenizer ready; key frame 12; filename=sample.mp4')
  assert.equal(cleanMediaLog(''), '')
})

test('log bounds each sanitized line to 1600 characters', () => {
  const output = cleanMediaLog('x'.repeat(1595) + ' token=' + canary)
  assert.equal(output.length, 1600)
  assert.equal(output.includes(canary), false)
})
