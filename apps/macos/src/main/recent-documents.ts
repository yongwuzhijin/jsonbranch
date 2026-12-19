import { readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { writeFileAtomic } from './document-io'
import type { RecentDocument } from '../shared/macos-api'

type Record = { path: string; modifiedAt?: number; snapshots: { at: number; content: string }[] }
type State = { active: string | null; files: Record[] }

export class RecentDocuments {
  private state: State
  private filename: string
  constructor(directory: string) {
    this.filename = join(directory, 'recent-documents.json')
    try {
      this.state = validate(JSON.parse(readFileSync(this.filename, 'utf8')))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      this.state = { active: null, files: [] }
    }
  }

  get active(): string | null { return this.state.active }

  list(): RecentDocument[] {
    // Keep the stored access order for restore and cache eviction, but show
    // the most recently modified files first in the toolbar.
    return this.state.files.map(({ path, modifiedAt, snapshots }) => ({
      path, modifiedAt, versions: snapshots.map(({ at }) => at)
    })).sort((a, b) => (b.modifiedAt ?? Number.MIN_SAFE_INTEGER) - (a.modifiedAt ?? Number.MIN_SAFE_INTEGER))
  }

  has(path: string): boolean { return this.state.files.some((entry) => entry.path === path) }

  version(path: string, at: number): string | null {
    return this.state.files.find((entry) => entry.path === path)?.snapshots.find((snapshot) => snapshot.at === at)?.content ?? null
  }

  remember(path: string, content: string, modifiedAt: number): void {
    const previous = this.state.files.find((entry) => entry.path === path)?.snapshots ?? []
    const at = Math.max(Date.now(), (previous[0]?.at ?? 0) + 1)
    const snapshots = previous[0]?.content === content ? previous : [{ at, content }, ...previous].slice(0, 5)
    const files = [{ path, modifiedAt, snapshots }, ...this.state.files.filter((file) => file.path !== path)].slice(0, 15)
    // Bound the local recovery cache independently of the recent-path list.
    let budget = 40 * 1024 * 1024
    this.persist({ active: path, files: files.map((entry) => ({
      ...entry,
      snapshots: entry.snapshots.filter((snapshot) => {
        const bytes = Buffer.byteLength(JSON.stringify(snapshot.content))
        if (bytes > budget) return false
        budget -= bytes
        return true
      })
    })) })
  }

  private persist(state: State): void {
    writeFileAtomic(this.filename, Buffer.from(JSON.stringify(state)))
    this.state = state
  }
}

function validate(value: State): State {
  if (!value || !Array.isArray(value.files) ||
      !value.files.every((file) => file && typeof file.path === 'string' && isAbsolute(file.path) &&
        (file.modifiedAt === undefined || Number.isFinite(file.modifiedAt)) &&
        Array.isArray(file.snapshots) && file.snapshots.every((s) => s && Number.isSafeInteger(s.at) && typeof s.content === 'string')) ||
      (value.active !== null && !value.files.some((file) => file.path === value.active))) {
    throw new Error('无法读取最近打开的文件记录')
  }
  return value
}
