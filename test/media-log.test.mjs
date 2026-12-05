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
  ['URL token without a password', 'git clone https://' + canary + '@github.com/owner/repo.git', 'git clone https://[redacted]@github.com/owner/repo.git'],
  ['URL username with an empty password', 'https://' + canary + ':@registry.example/pkg', 'https://[redacted]@registry.example/pkg'],
  ['git+https dependency token', 'git+https://' + canary + '@github.com/owner/repo.git', 'git+https://[redacted]@github.com/owner/repo.git'],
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


for (const [label, input, expected] of [
 ['JSON token', '{"token":"'+canary+'s'.repeat(5000), '{"token":"[redacted]"'],
 ['escaped quoted password', 'password="'+canary+'s'.repeat(5000)+String.fromCharCode(92), 'password="[redacted]"'],
 ['single-quoted password', "password='"+canary+'s'.repeat(5000), "password='[redacted]'"],
 ['URL credentials', 'https://user:'+canary+'s'.repeat(5000), 'https://[redacted]@'],
]) {
 test('truncated secret prefix redacts '+label, () => {
  const output=cleanMediaLog(input.slice(0,4096),true)
  assert.equal(output.includes(canary),false)
  assert.ok(output.startsWith(expected))
  assert.match(output,/截断/)
  assert.ok(output.length<=1600)
 })
}
for (const cutoff of [100,1590,1600,2000,4095,4096]) {
 test('truncated URL username is redacted before its colon at '+cutoff+' characters',()=>{
  const raw='https://'+canary+'u'.repeat(5000)+':p@registry.example.test/pkg'
  const output=cleanMediaLog(raw.slice(0,cutoff),true)
  assert.equal(output.includes(canary),false)
  assert.ok(output.startsWith('https://[redacted]@'))
  assert.match(output,/截断/)
  assert.ok(output.length<=1600)
 })
}
for (const line of [
  'git clone https://' + canary + '@github.com/owner/repo.git',
  'npm error git+https://' + canary + '@github.com/owner/repo.git',
  'GET https://' + canary + ':@registry.example.test/pkg',
]) {
  test('no prefix of a token-only URL shows the token: ' + line.split(canary)[0], () => {
    const pieces = Array.from({ length: canary.length - 3 }, (_, i) => canary.slice(i, i + 4))
    const leaks = output => pieces.some(piece => output.includes(piece))
    assert.equal(leaks(cleanMediaLog(line)), false)
    for (let cut = 0; cut <= line.length; cut++) {
      const output = cleanMediaLog(line.slice(0, cut), true)
      assert.equal(leaks(output), false, 'cut at ' + cut + ': ' + output)
    }
  })
}
test('URLs without userinfo keep their host, including an @ in the query', () => {
  for (const url of ['https://registry.npmjs.org/pkg', 'http://localhost:8080', 'https://example.test/a?email=user@example.test', 'https://example.test?email=user@example.test']) {
    assert.equal(cleanMediaLog(url), url)
  }
})
test('display clamp marks a shortened diagnostic without altering ordinary host ports', () => {
 assert.match(cleanMediaLog('x'.repeat(2000)),/截断/)
 assert.equal(cleanMediaLog('x'.repeat(2000)).length,1600)
 assert.equal(cleanMediaLog('http://localhost:8080'),'http://localhost:8080')
 assert.equal(cleanMediaLog('http://localhost:8080/path',true),'http://localhost:8080/path … [日志已截断]')
})

test('log bounds each sanitized line to 1600 characters', () => {
  const output = cleanMediaLog('x'.repeat(1595) + ' token=' + canary)
  assert.equal(output.length, 1600)
  assert.equal(output.includes(canary), false)
})
