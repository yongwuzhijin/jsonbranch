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
  first.remember(a, original)
  first.remember(b, '{}')
  first.remember(a, '{"edited":true}')
  first.remember(a, '{"edited":true}')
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
