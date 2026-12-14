import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import WebSocket from 'ws'
import { createBridge } from './bridge.mjs'

function httpReq(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, headers }, (res) => {
      res.resume()
      res.on('end', () => resolve(res.statusCode))
    })
    req.on('error', reject)
    req.end()
  })
}

function wsStatus(url, headers = {}) {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, { headers })
    ws.once('open', () => { ws.close(); resolve(101) })
    ws.once('unexpected-response', (_req, res) => { res.resume(); resolve(res.statusCode) })
    ws.once('error', () => {})
  })
}

test('bridge client socket rejects browser Origin and non-loopback Host headers', async () => {
  const b = createBridge({ clientPort: 0, extPort: 0, token: 'ext-secret', quiet: true })
  await b.listen()
  const port = b.clientServer.address().port
  try {
    assert.equal(await httpReq(port, '/status'), 200)
    assert.equal(await httpReq(port, '/status', { Origin: 'https://evil.example' }), 403)
    assert.equal(await httpReq(port, '/reload', { Origin: 'http://127.0.0.1:8000' }), 403)
    assert.equal(await httpReq(port, '/status', { Host: 'evil.example' }), 403)
    assert.equal(await wsStatus(`ws://127.0.0.1:${port}/devtools/browser/relay`), 101)
    assert.equal(await wsStatus(`ws://127.0.0.1:${port}/devtools/browser/relay`, { Origin: 'https://evil.example' }), 403)
    assert.equal(await wsStatus(`ws://127.0.0.1:${port}/devtools/browser/relay`, { Host: 'evil.example' }), 403)
  } finally {
    b.close()
  }
})

test('bridge client socket enforces BRIDGE_CLIENT_TOKEN when configured', async () => {
  const b = createBridge({ clientPort: 0, extPort: 0, token: 'ext-secret', clientToken: 'cli-secret', quiet: true })
  await b.listen()
  const port = b.clientServer.address().port
  try {
    assert.equal(await httpReq(port, '/status'), 401)
    assert.equal(await httpReq(port, '/status', { Authorization: 'Bearer wrong' }), 401)
    assert.equal(await httpReq(port, '/status', { Authorization: 'Bearer cli-secret' }), 200)
    assert.equal(await wsStatus(`ws://127.0.0.1:${port}/devtools/browser/relay`), 401)
    assert.equal(await wsStatus(`ws://127.0.0.1:${port}/devtools/browser/relay?token=cli-secret`), 101)
    assert.equal(await wsStatus(`ws://127.0.0.1:${port}/devtools/browser/relay?token=cli-secret`, { Origin: 'https://evil.example' }), 403)
  } finally {
    b.close()
  }
})

test('bridge ignores null and non-object JSON messages without crashing', async () => {
  const b = createBridge({ clientPort: 0, extPort: 0, token: 'ext-secret', quiet: true })
  await b.listen()
  const cPort = b.clientServer.address().port
  const ePort = b.extServer.address().port
  const cli = new WebSocket(`ws://127.0.0.1:${cPort}/devtools/browser/relay`)
  const ext = new WebSocket(`ws://127.0.0.1:${ePort}/ext?token=ext-secret`)
  try {
    await Promise.all([
      new Promise((r) => cli.once('open', r)),
      new Promise((r) => ext.once('open', r)),
    ])
    ext.send('null')
    ext.send('123')
    ext.send('[]')
    cli.send('null')
    cli.send('"str"')
    // Close extension and send null from client (hits the !ext branch with m.id).
    ext.close()
    await new Promise((r) => ext.once('close', r))
    cli.send('null')
    assert.equal(await httpReq(cPort, '/status'), 200)
  } finally {
    cli.close()
    ext.close()
    b.close()
  }
})
