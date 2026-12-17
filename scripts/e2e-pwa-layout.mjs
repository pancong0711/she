#!/usr/bin/env node
/**
 * Browser-based PWA layout smoke test.
 *
 * Starts the built SPA on a loopback server, drives headless Chrome over CDP,
 * and checks every hash route at desktop/tablet/mobile widths for:
 * - page-level horizontal overflow;
 * - visible elements escaping the viewport outside intentional scroll regions;
 * - clipped text without ellipsis;
 * - blank page headings;
 * - uncaught renderer exceptions.
 *
 * By default it serves deterministic mock API data with long IDs/text. Set
 * SHE_PWA_MOCK_API=0 to disable. Set SHE_PWA_SCREENSHOT_DIR to also capture
 * key-route screenshots for visual review/baseline updates.
 *
 * Set SHE_CHROME_BIN to a Chrome/Chromium binary. If no browser is available,
 * the script exits with status=skipped by default; set SHE_REQUIRE_PWA_LAYOUT=1
 * (as CI does) to fail instead.
 */
import { spawn } from 'node:child_process'
import { createServer as createNetServer } from 'node:net'
import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join, resolve } from 'node:path'
import { mockPwaApiResponse } from './pwa-layout-mock-api.mjs'

const ROOT = resolve(import.meta.dirname, '..')
const DIST = resolve(process.env.SHE_PWA_DIST?.trim() || join(ROOT, 'apps/pwa/dist'))
const MOCK_API = process.env.SHE_PWA_MOCK_API !== '0'
const SCREENSHOT_DIR = process.env.SHE_PWA_SCREENSHOT_DIR?.trim()
const SCREENSHOT_ROUTES = new Set(['dashboard', 'topics', 'tasks/task-1', 'teams', 'sandboxes', 'gateway'])
const ROUTES = [
  'dashboard', 'chat', 'topics', 'tasks', 'tasks/task-1', 'events', 'history', 'teams', 'backups', 'approvals', 'grants',
  'execution-grants', 'results', 'agents', 'schedules', 'workspaces', 'sandboxes',
  'model-access', 'setup', 'packages', 'gateway', 'migrate', 'settings', 'help',
]
const SIZES = [[1440, 900], [1024, 768], [768, 1024], [390, 844], [320, 700]]
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
}

function findChrome() {
  const candidates = [
    process.env.SHE_CHROME_BIN?.trim(),
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean)
  return candidates.find(path => existsSync(path))
}

async function freePort() {
  const server = createNetServer()
  await new Promise((resolvePromise, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolvePromise)
  })
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  await new Promise(resolvePromise => server.close(resolvePromise))
  return port
}

async function waitJson(url, attempts = 120) {
  let last
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetch(url)
      if (response.ok) return await response.json()
    } catch (error) {
      last = error
    }
    await new Promise(resolvePromise => setTimeout(resolvePromise, 100))
  }
  throw last ?? new Error(`timed out waiting for ${url}`)
}

async function serveDist(port) {
  const server = createServer(async (request, response) => {
    const requestUrl = new URL(request.url ?? '/', 'http://127.0.0.1')
    const pathname = requestUrl.pathname
    if (MOCK_API) {
      const mocked = mockPwaApiResponse(pathname)
      if (mocked !== undefined) {
        const text = JSON.stringify(mocked.body)
        response.writeHead(mocked.status, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'content-length': String(Buffer.byteLength(text)),
        })
        response.end(text)
        return
      }
    }
    let file = join(DIST, decodeURIComponent(pathname))
    try {
      if ((await stat(file)).isDirectory()) file = join(file, 'index.html')
    } catch { /* SPA fallback below */ }
    try {
      const data = await readFile(file)
      response.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' })
      response.end(data)
    } catch {
      try {
        const data = await readFile(join(DIST, 'index.html'))
        response.writeHead(200, { 'content-type': MIME['.html'] })
        response.end(data)
      } catch {
        response.writeHead(404)
        response.end('PWA dist is not built')
      }
    }
  })
  await new Promise((resolvePromise, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolvePromise)
  })
  return server
}

const chromePath = findChrome()
if (chromePath === undefined) {
  const required = process.env.SHE_REQUIRE_PWA_LAYOUT === '1'
  process.stdout.write(JSON.stringify({
    ok: !required,
    status: 'skipped',
    required,
    reason: 'no Chrome/Chromium binary; set SHE_CHROME_BIN',
  }) + '\n')
  process.exit(required ? 1 : 0)
}
try {
  await stat(join(DIST, 'index.html'))
} catch {
  process.stderr.write(`PWA dist is missing: ${DIST}; run pnpm pwa:build first\n`)
  process.exit(1)
}

const appPort = await freePort()
const debugPort = await freePort()
const server = await serveDist(appPort)
const userDataDir = await mkdtemp(join(tmpdir(), 'she-pwa-layout-'))
if (SCREENSHOT_DIR !== undefined && SCREENSHOT_DIR !== '') await mkdir(SCREENSHOT_DIR, { recursive: true })
const chrome = spawn(chromePath, [
  '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
  `--remote-debugging-port=${String(debugPort)}`, `--user-data-dir=${userDataDir}`, 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] })
chrome.stderr.on('data', () => {})

try {
  await waitJson(`http://127.0.0.1:${String(debugPort)}/json/version`)
  const failures = []
  let checks = 0
  let websocketId = 0
  for (const [width, height] of SIZES) {
    const tab = await (await fetch(`http://127.0.0.1:${String(debugPort)}/json/new?about:blank`, { method: 'PUT' })).json()
    const websocket = new WebSocket(tab.webSocketDebuggerUrl)
    await new Promise((resolvePromise, reject) => {
      websocket.addEventListener('open', resolvePromise, { once: true })
      websocket.addEventListener('error', reject, { once: true })
    })
    const pending = new Map()
    websocket.addEventListener('message', event => {
      const message = JSON.parse(String(event.data))
      if (message.method === 'Runtime.exceptionThrown') {
        const detail = message.params?.exceptionDetails
        exceptions.push({
          text: detail?.exception?.description ?? detail?.text ?? 'runtime exception',
          url: detail?.url ?? '',
        })
      }
      if (message.id === undefined || !pending.has(message.id)) return
      const entry = pending.get(message.id)
      pending.delete(message.id)
      if (message.error !== undefined) entry.reject(new Error(JSON.stringify(message.error)))
      else entry.resolve(message.result)
    })
    const send = (method, params = {}) => new Promise((resolvePromise, reject) => {
      const id = ++websocketId
      pending.set(id, { resolve: resolvePromise, reject })
      websocket.send(JSON.stringify({ id, method, params }))
    })
    await send('Page.enable')
    await send('Runtime.enable')
    const exceptions = []
    await send('Emulation.setDeviceMetricsOverride', {
      width, height, deviceScaleFactor: 1, mobile: false, screenWidth: width, screenHeight: height,
    })
    for (const route of ROUTES) {
      checks += 1
      exceptions.length = 0
      await send('Page.navigate', { url: `http://127.0.0.1:${String(appPort)}/#/${route}` })
      await new Promise(resolvePromise => setTimeout(resolvePromise, 700))
      const evaluated = await send('Runtime.evaluate', {
        returnByValue: true,
        expression: `(() => {
          const viewportWidth = innerWidth;
          const visible = element => {
            const rect = element.getBoundingClientRect();
            const style = getComputedStyle(element);
            return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
          };
          const insideScroller = element => {
            let parent = element.parentElement;
            while (parent && parent !== document.body) {
              const overflowX = getComputedStyle(parent).overflowX;
              if (overflowX === 'auto' || overflowX === 'scroll') return true;
              parent = parent.parentElement;
            }
            return false;
          };
          const offenders = [];
          const clipped = [];
          for (const element of document.querySelectorAll('body *')) {
            if (!visible(element)) continue;
            const rect = element.getBoundingClientRect();
            const style = getComputedStyle(element);
            if (!insideScroller(element) && (rect.right > viewportWidth + 1 || rect.left < -1)) {
              offenders.push({
                tag: element.tagName,
                className: String(element.className ?? '').slice(0, 100),
                text: (element.textContent ?? '').trim().slice(0, 80),
                left: Math.round(rect.left), right: Math.round(rect.right), width: Math.round(rect.width),
              });
            }
            // Form controls intentionally scroll their internal text value.
            const formControl = ['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName);
            if (!formControl
              && ['hidden', 'clip'].includes(style.overflowX)
              && style.textOverflow !== 'ellipsis'
              && element.clientWidth > 0
              && element.scrollWidth > element.clientWidth + 2) {
              clipped.push({
                tag: element.tagName,
                className: String(element.className ?? '').slice(0, 100),
                text: (element.textContent ?? '').trim().slice(0, 80),
                scrollWidth: element.scrollWidth, clientWidth: element.clientWidth,
              });
            }
          }
          const main = document.querySelector('main');
          const heading = (document.querySelector('h1')?.textContent ?? '').trim();
          return {
            viewportWidth,
            heading,
            documentScrollWidth: document.documentElement.scrollWidth,
            bodyScrollWidth: document.body.scrollWidth,
            templateBraceCount: (document.body.innerText.match(/\{\{/g) ?? []).length,
            mainRight: Math.round(main?.getBoundingClientRect().right ?? 0),
            offenderCount: offenders.length,
            offenders: offenders.slice(0, 8),
            clippedCount: clipped.length,
            clipped: clipped.slice(0, 8),
          };
        })()`,
      })
      const value = evaluated.result.value
      const problems = []
      if (value.heading === '') problems.push('blank heading')
      if (value.documentScrollWidth > value.viewportWidth + 1) problems.push(`document width ${String(value.documentScrollWidth)} > ${String(value.viewportWidth)}`)
      if (value.bodyScrollWidth > value.viewportWidth + 1) problems.push(`body width ${String(value.bodyScrollWidth)} > ${String(value.viewportWidth)}`)
      if (value.mainRight > value.viewportWidth + 1) problems.push(`main right ${String(value.mainRight)} > ${String(value.viewportWidth)}`)
      if (value.templateBraceCount > 0) problems.push(`${String(value.templateBraceCount)} literal template brace(s)`)
      if (value.offenderCount > 0) problems.push(`${String(value.offenderCount)} viewport offender(s)`)
      if (value.clippedCount > 0) problems.push(`${String(value.clippedCount)} clipped element(s)`)
      if (exceptions.length > 0) problems.push(`${String(exceptions.length)} runtime exception(s)`)
      if (problems.length > 0) failures.push({ size: `${String(width)}x${String(height)}`, route, problems, exceptions: [...exceptions], ...value })
      if (SCREENSHOT_DIR !== undefined && SCREENSHOT_DIR !== '' && SCREENSHOT_ROUTES.has(route)) {
        const screenshot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true })
        const safeRoute = route.replace(/[^a-zA-Z0-9_-]+/g, '-')
        await writeFile(join(SCREENSHOT_DIR, `${String(width)}x${String(height)}-${safeRoute}.png`), Buffer.from(screenshot.data, 'base64'))
      }
    }
    websocket.close()
    await fetch(`http://127.0.0.1:${String(debugPort)}/json/close/${tab.id}`).catch(() => undefined)
  }
  const result = {
    ok: failures.length === 0,
    status: failures.length === 0 ? 'ok' : 'failed',
    browser: chromePath,
    mockApi: MOCK_API,
    screenshotDir: SCREENSHOT_DIR ?? null,
    checks,
    failures,
  }
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  if (failures.length > 0) process.exitCode = 1
} finally {
  chrome.kill('SIGTERM')
  await new Promise(resolvePromise => server.close(resolvePromise))
  await rm(userDataDir, { recursive: true, force: true }).catch(() => undefined)
}
