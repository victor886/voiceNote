#!/usr/bin/env node
const { spawn } = require('child_process')
const path = require('path')

const root = path.resolve(__dirname, '..')
const electron = path.join(root, 'node_modules/.bin/electron')
const main = path.join(root, 'dist/main/main.js')
const child = spawn(electron, [main], {
  cwd: root,
  env: { ...process.env, NODE_ENV: 'production', VOICENOTE_E2E: '1' },
  stdio: ['ignore', 'pipe', 'pipe']
})
let output = ''
const collect = (buf) => { output += buf.toString('utf8') }
child.stdout.on('data', collect)
child.stderr.on('data', collect)

let exited = false
let expectedShutdown = false
child.on('exit', (code, signal) => {
  if (expectedShutdown) return
  exited = true
  console.log(output.trim())
  console.error(`[electron-start] exited early: code=${code} signal=${signal}`)
  process.exit(1)
})

setTimeout(() => {
  if (!exited) {
    expectedShutdown = true
    child.kill()
    const fatalPatterns = ['App threw an error during load', 'ERR_REQUIRE_ESM', 'Cannot find module']
    const fatal = fatalPatterns.find((pattern) => output.includes(pattern))
    console.log(output.trim())
    if (fatal) {
      console.error(`[electron-start] FAIL fatal log: ${fatal}`)
      process.exit(1)
    }
    if (!output.includes('[e2e] main-window-text') || !output.includes('voiceNote')) {
      console.error('[electron-start] FAIL: renderer text was not captured')
      process.exit(1)
    }
    const layoutLine = output.split(/\r?\n/).find((line) => line.includes('[e2e] main-window-layout')) || ''
    const layoutJson = layoutLine.match(/\{.*\}/)?.[0]
    if (layoutJson) {
      const layout = JSON.parse(layoutJson)
      if (layout.docScrollHeight > layout.innerHeight + 2 || layout.bodyScrollHeight > layout.innerHeight + 2) {
        console.error(`[electron-start] FAIL: settings page scrolls vertically: ${layoutJson}`)
        process.exit(1)
      }
    }
    console.log('[electron-start] PASS: app stayed alive for 8s, renderer loaded, no vertical page scroll')
    process.exit(0)
  }
}, 8000)
