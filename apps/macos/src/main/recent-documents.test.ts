import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { RecentDocuments } from './recent-documents'

const directories: string[] = []
function scratch(): string {
  const directory = mkdtempSync(join(tmpdir(), 'jsonbranch-recent-'))
  directories.push(directory)
  return directory
}
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }) })

it('persists recent order, last path and distinct raw-text versions across instances', () => {
  const directory = scratch()
  const first = new RecentDocuments(directory)
  expect(first.active).toBeNull()
  const a = join(directory, 'a.json')
  const b = join(directory, 'b.json')
  const original = '{"id":9007199254740993}\r\n'
  first.remember(a, original, 10)
  first.remember(b, '{}', 20)
  first.remember(a, '{"edited":true}', 30)
  first.remember(a, '{"edited":true}', 30)
  const second = new RecentDocuments(directory)
  expect(second.active).toBe(a)
  expect(second.list().map((entry) => entry.path)).toEqual([a, b])
  const versions = second.list()[0]!.versions
  expect(versions).toHaveLength(2)
  expect(second.version(a, versions[1]!)).toBe(original)
  expect(second.has(join(directory, 'unknown.json'))).toBe(false)
})

it('never replaces an unreadable session with empty history', () => {
  const directory = scratch()
  const cache = join(directory, 'recent-documents.json')
  writeFileSync(cache, 'broken')
  expect(() => new RecentDocuments(directory)).toThrow()
  expect(readFileSync(cache, 'utf8')).toBe('broken')
})

it('sorts by last known disk modification time without changing the restore path', () => {
  const directory = scratch()
  const a = join(directory, 'older-but-reopened.json')
  const b = join(directory, 'newer.json')
  const legacy = join(directory, 'legacy.json')
  writeFileSync(join(directory, 'recent-documents.json'), JSON.stringify({
    active: legacy, files: [{ path: legacy, snapshots: [{ at: 1000, content: '{}' }] }]
  }))
  const cache = new RecentDocuments(directory)
  cache.remember(a, '{}', 100)
  cache.remember(b, '{}', 200)
  cache.remember(a, '{}', 100)
  const restarted = new RecentDocuments(directory)
  expect(restarted.active).toBe(a)
  expect(restarted.list().map(({ path, modifiedAt }) => [path, modifiedAt])).toEqual([
    [b, 200], [a, 100], [legacy, undefined]
  ])
  expect(restarted.version(legacy, 1000)).toBe('{}')

  restarted.remember(a, '{"saved":true}', 300)
  expect(restarted.list()[0]).toMatchObject({ path: a, modifiedAt: 300 })
})
