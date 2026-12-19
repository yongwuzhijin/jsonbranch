import assert from 'node:assert/strict'
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron } from '@playwright/test'

const executablePath = process.argv[2]
assert(executablePath, 'Pass the packaged JSONBranch executable path')
const root = await mkdtemp(join(tmpdir(), 'jsonbranch-smoke-'))
let app
try {
  const files = ['选择.json', '拖入.json', '菜单.json'].map(name => join(root, name))
  await Promise.all(files.map((file, i) => writeFile(file, JSON.stringify({ fixture: i, payload: i === 1 ? 'Z'.repeat(1_700_000) : '' }))))
  for (const [i, file] of files.entries()) {
    // First opened file is newest on disk; last opened is oldest.
    const time = 1_700_000_000 + (files.length - i) * 60
    await utimes(file, time, time)
  }
  app = await electron.launch({ executablePath, args: ['--user-data-dir=' + join(root, 'profile')], timeout: 30_000 })
  const page = await app.firstWindow()
  const open = page.getByRole('button', { name: /^(打开|Open)$/ })
  await open.waitFor()

  // A real click on the packaged renderer must issue a Chromium file chooser.
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), open.click()])
  await picker.setFiles(files[0])
  await page.locator('.mac-filename').filter({ hasText: '选择.json' }).waitFor()
  console.log('PASS packaged toolbar -> file chooser -> disk JSON')

  // Use a real disk-backed File (not a synthetic new File without a path).
  await page.evaluate(() => {
    const input = document.createElement('input')
    input.id = 'smoke-upload'
    input.type = 'file'
    document.body.append(input)
  })
  await page.locator('#smoke-upload').setInputFiles(files[1])
  await page.evaluate(() => {
    const transfer = new DataTransfer()
    const input = document.querySelector('#smoke-upload')
    const editor = document.querySelector('.json-workbench')
    transfer.items.add(input.files[0])
    for (const type of ['dragover', 'drop']) {
      editor.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }))
    }
    input.remove()
  })
  await page.locator('.mac-filename').filter({ hasText: '拖入.json' }).waitFor()
  console.log('PASS packaged file drop -> preload disk path -> 1.7 MB JSON')

  // Verify the native menu requests an owner-attached open dialog without
  // automating the OS sheet itself.
  await app.evaluate(({ Menu, dialog }, file) => {
    dialog.showOpenDialog = async (owner) => {
      if (!owner || typeof owner.getTitle !== 'function') throw new Error('Missing dialog owner')
      return { canceled: false, filePaths: [file] }
    }
    const menu = Menu.getApplicationMenu()
    const openItem = menu.items.find(item => item.label === '文件')?.submenu?.items[0]
    if (!openItem) throw new Error('Native Open menu item is missing')
    openItem.click()
  }, files[2])
  await page.locator('.mac-filename').filter({ hasText: '菜单.json' }).waitFor()
  console.log('PASS native menu -> owner-attached dialog request -> disk JSON')
  const recent = page.getByRole('button', { name: /^(最近文件|Recent Files)$/ })
  const popup = page.getByRole('region', { name: /^(最近文件|Recent Files)$/ })
  assert.equal(await recent.locator('svg').count(), 1)
  assert.equal((await recent.textContent()).trim(), '')
  const workbench = page.locator('.json-workbench')
  const before = await workbench.boundingBox()
  await recent.click()
  await popup.waitFor()
  assert.deepEqual(await workbench.boundingBox(), before, 'popup must not move or resize the editor')
  assert.deepEqual(await popup.locator('.mac-recent-name').allTextContents(), ['选择.json', '拖入.json', '菜单.json'])
  await page.keyboard.press('Escape')
  await popup.waitFor({ state: 'hidden' })
  await recent.click()
  await popup.getByRole('button', { name: /选择.json/ }).click()
  await popup.waitFor({ state: 'hidden' })
  await page.locator('.mac-filename').filter({ hasText: '选择.json' }).waitFor()
  console.log('PASS recent files icon -> floating, modification-sorted list -> reopen')
} finally {
  if (app) await app.close()
  await rm(root, { recursive: true, force: true })
}
