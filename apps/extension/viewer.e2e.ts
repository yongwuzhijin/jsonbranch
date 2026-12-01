import { chromium, expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const dist = path.resolve('apps/extension/dist')

test('full tab formats pasted JSON without content scripts', async ({}, testInfo) => {
  test.setTimeout(100_000)
  const manifest = JSON.parse(readFileSync(path.join(dist, 'manifest.json'), 'utf8')) as {
    content_scripts?: unknown
    permissions: string[]
    content_security_policy: { extension_pages: string }
  }
  expect(manifest.content_scripts).toBeUndefined()
  expect(manifest.permissions).toEqual(['storage'])
  expect(manifest.host_permissions).toBeUndefined()
  expect(manifest.content_security_policy.extension_pages).toBe(
    "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'; worker-src 'self'"
  )

  // Branded Chrome 157 ignores --load-extension. Chrome for Testing, which Playwright
  // installs as Chromium, still loads the unpacked directory.
  const context = await chromium.launchPersistentContext('', {
    executablePath: chromium.executablePath(),
    headless: true,
    viewport: { width: 1280, height: 800 },
    ignoreDefaultArgs: ['--disable-extensions', '--disable-component-extensions-with-background-pages'],
    args: [
      `--disable-extensions-except=${dist}`,
      `--load-extension=${dist}`,
      '--headless=new',
      '--lang=zh-CN',
      '--accept-lang=zh-CN'
    ]
  })

  const external: string[] = []
  try {
    const ownWorker = async (worker: { evaluate<T>(pageFunction: () => T): Promise<T> }): Promise<boolean> => {
      const name = await worker.evaluate(() => chrome.runtime.getManifest().name).catch(() => '')
      return name === '枝序'
    }
    let background = undefined as Awaited<ReturnType<typeof context.waitForEvent<'serviceworker'>>> | undefined
    // A worker may already be registered while its extension API is still
    // initializing. Recheck existing workers instead of waiting only for a
    // new serviceworker event, which will not fire again for that worker.
    await expect.poll(async () => {
      for (const worker of context.serviceWorkers()) {
        if (await ownWorker(worker)) {
          background = worker
          return true
        }
      }
      return false
    }, { timeout: 15_000, intervals: [100, 250, 500] }).toBe(true)
    if (!background) {
      throw new Error(`JSONBranch service worker did not start: ${context.serviceWorkers().map((worker) => worker.url()).join(', ')}`)
    }
    expect(background).toBeTruthy()
    expect(background.url()).toContain('chrome-extension://')
    const extensionId = new URL(background.url()).host
    const page = await context.newPage()
    await page.clock.install()
    page.on('request', (request) => {
      const url = request.url()
      if (url.startsWith('chrome-extension://') || url.startsWith('data:') || url === 'about:blank') {
        return
      }
      external.push(url)
    })
    await page.goto(`chrome-extension://${extensionId}/viewer.html`)
    expect(page.url()).toContain('chrome-extension://')
    const formatButton = page.getByRole('button', { name: /^(格式化|Format)$/ })
    await expect(formatButton).toBeVisible()
    await expect(formatButton).not.toHaveAttribute('title')
    // Monaco mounts asynchronously and changes the pane layout; wait before
    // hovering so the target cannot move away while its tooltip timer runs.
    await expect(page.locator('.view-lines')).toBeVisible()
    const expandAll = page.getByRole('button', { name: /^(全部展开|Expand all)$/ })
    await expandAll.hover()
    await expect(page.getByRole('tooltip')).toHaveText('全部展开')
    const chinese = (await formatButton.getAttribute('aria-label')) === '格式化'
    const label = chinese
      ? { format: '格式化', copyPath: '复制路径', delete: '删除', undo: '撤销' }
      : { format: 'Format', copyPath: 'Copy path', delete: 'Delete', undo: 'Undo' }
    await page.locator('.view-lines').click()
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.insertText('{"name":"Beta"}')
    await expect(page.getByTestId('json-tree-row-name')).toBeVisible()
    await page.getByRole('button', { name: label.format }).click()
    await page.clock.fastForward(30_000)
    await expect
      .poll(async () =>
        background.evaluate(async () => {
          const data = await chrome.storage.local.get('document')
          return (data.document as { input?: string } | undefined)?.input ?? ''
        }),
        { timeout: 35_000 }
      )
      .toBe('{\n  "name": "Beta"\n}')
    await page.reload()
    await expect(page.locator('.view-lines')).toContainText('"Beta"')
    await page.getByRole('searchbox').fill('beta')
    await expect(page.getByTestId('json-search-count')).toContainText('1')
    await page.getByRole('button', { name: label.copyPath, exact: true }).click()
    await page.getByTestId('json-tree-row-name').click()
    await page.getByRole('button', { name: label.delete, exact: true }).click()
    await expect(page.locator('.view-lines')).toContainText('{}')
    await expect(page.locator('.view-lines')).not.toContainText('Beta')
    await page.getByRole('button', { name: label.undo, exact: true }).click()
    await expect(page.locator('.view-lines')).toContainText('"Beta"')
    const increase = page.getByRole('button', { name: /^(增大字号，当前 13|Increase font size, current 13)$/ })
    await increase.click()
    await expect(page.getByRole('button', { name: /^(增大字号，当前 14|Increase font size, current 14)$/ })).toBeVisible()
    await page.reload()
    await expect(page.getByRole('button', { name: /^(增大字号，当前 14|Increase font size, current 14)$/ })).toBeVisible()
    await expect
      .poll(async () =>
        background.evaluate(async () => {
          const data = await chrome.storage.local.get('editorFontSize')
          return data.editorFontSize
        })
      )
      .toBe(14)
    await expect(page.locator('.json-history-card')).toHaveCount(0)
    await page.getByRole('button', { name: /^(保存当前快照|Save snapshot)$/ }).click()
    await expect(page.locator('.json-history-card')).toHaveCount(1)
    await page.getByRole('button', { name: /^(添加转义|Escape)$/ }).click()
    await expect(page.locator('.json-history-card')).toHaveCount(1)
    await page.getByRole('button', { name: /^(去除转义|Unescape)$/ }).click()
    await expect(page.locator('.json-history-card')).toHaveCount(1)
    await page.getByRole('button', { name: /^(新建 JSON|New JSON)$/ }).click()
    await expect(page.locator('.json-history-card')).toHaveCount(2)
    await page.locator('.view-lines').click()
    await page.keyboard.insertText('{"newDocument":true}')
    await expect(page.getByTestId('json-tree-row-newDocument')).toBeVisible()
    await page.clock.fastForward(30_000)
    await expect.poll(() => background.evaluate(async () => {
      const data = await chrome.storage.local.get('jsonHistory')
      return (data.jsonHistory as { text: string }[])[0]?.text
    })).toBe('{"newDocument":true}')
    await page.reload()
    await expect(page.locator('.json-history-card')).toHaveCount(2)
    await expect(page.getByTestId('json-tree-row-newDocument')).toBeVisible()
    await page.screenshot({
      path: testInfo.outputPath('jsonbranch-extension-formatted.png'),
      fullPage: true
    })
    expect(external).toEqual([])
  } finally {
    await context.close()
  }
})
