// Discovers Git repositories inside a local workspace folder, so opening a parent directory
// that holds multiple repos (like a multi-repo workspace) works without manual setup.
import { access, readdir } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'

const DEFAULT_MAX_DEPTH = 2
const DEFAULT_MAX_REPOS = 50

const SKIP_DIRS = new Set([
  'node_modules',
  'target',
  'dist',
  'build',
  'out',
  'vendor',
  '__pycache__',
  'venv',
  'bin',
  'obj'
])

export interface DiscoveredRepo {
  /** Absolute path to the repository directory. */
  path: string
  /** Display name: folder name for depth-1 repos, or slash-separated relative path when deeper. */
  name: string
  /** True when the repo was found in a subdirectory rather than at the workspace root itself. */
  nested: boolean
}

export interface DiscoverOptions {
  maxDepth?: number
  maxRepos?: number
}

/** Normalizes a filesystem path into a case-insensitive key without trailing slashes. */
export function normalizePathKey(path: string): string {
  const slashes = path.replace(/\\/g, '/')
  const trimmed = slashes.length > 1 && !/^[a-zA-Z]:\/$/.test(slashes) ? slashes.replace(/\/+$/, '') : slashes
  return trimmed.toLowerCase()
}

export function samePath(a: string, b: string): boolean {
  return normalizePathKey(a) === normalizePathKey(b)
}

/** True when `child` is strictly inside `parent` (not equal and not escaping via `..`). */
export function isPathInside(parent: string, child: string): boolean {
  const normParent = resolve(parent)
  const normChild = resolve(child)
  const rel = relative(normParent, normChild)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

/** True when `dir` directly contains a `.git` directory or file (regular repo, worktree or submodule). */
export async function hasGitMarker(dir: string): Promise<boolean> {
  try {
    await access(join(dir, '.git'))
    return true
  } catch {
    return false
  }
}

/** True when `dir` itself is a Git repository or sits inside one of its ancestor directories. */
export async function isGitRepoOrInside(dir: string): Promise<boolean> {
  let current = resolve(dir)
  for (;;) {
    if (await hasGitMarker(current)) return true
    const parent = dirname(current)
    if (parent === current) return false
    current = parent
  }
}

/**
 * Finds Git repositories under `rootDir` (up to `maxDepth` levels deep).
 * Once a directory contains `.git`, it is recorded and not descended into further.
 */
export async function discoverSubRepos(rootDir: string, opts: DiscoverOptions = {}): Promise<DiscoveredRepo[]> {
  const maxDepth = opts.maxDepth ?? DEFAULT_MAX_DEPTH
  const maxRepos = opts.maxRepos ?? DEFAULT_MAX_REPOS
  const root = resolve(rootDir)
  const found: DiscoveredRepo[] = []

  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > maxDepth || found.length >= maxRepos) return
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    const subdirs = entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && !SKIP_DIRS.has(entry.name))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))

    const nextDirs: string[] = []
    for (const entry of subdirs) {
      if (found.length >= maxRepos) break
      const child = join(dir, entry.name)
      if (await hasGitMarker(child)) {
        const rel = relative(root, child).replace(/\\/g, '/')
        found.push({ path: child, name: rel || basename(child), nested: true })
      } else if (depth < maxDepth) {
        nextDirs.push(child)
      }
    }

    for (const next of nextDirs) {
      if (found.length >= maxRepos) break
      await walk(next, depth + 1)
    }
  }

  await walk(root, 1)
  return found.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
}

/**
 * Discovers all Git repositories belonging to a workspace folder:
 * - If the workspace itself is (or is inside) a Git repository, returns it first plus any direct
 *   depth-1 nested repositories (such as submodules or nested clones).
 * - Otherwise scans subdirectories up to `maxDepth` (default 2) for Git repositories.
 */
export async function discoverWorkspaceRepos(workspaceDir: string, opts: DiscoverOptions = {}): Promise<DiscoveredRepo[]> {
  if (await isGitRepoOrInside(workspaceDir)) {
    const nested = await discoverSubRepos(workspaceDir, { ...opts, maxDepth: 1 })
    return [{ path: workspaceDir, name: basename(workspaceDir), nested: false }, ...nested]
  }
  return discoverSubRepos(workspaceDir, opts)
}

/**
 * Checks whether `targetPath` is a valid Git repository strictly inside one of the local workspaces.
 * Prevents the panel from pointing git at arbitrary folders outside Orca's workspaces.
 */
export async function findOwningWorkspace<T extends { path: string }>(
  workspaces: readonly T[],
  targetPath: string,
  maxDepth = DEFAULT_MAX_DEPTH
): Promise<{ workspace: T; path: string } | null> {
  const resolvedTarget = resolve(targetPath)
  for (const workspace of workspaces) {
    if (!isPathInside(workspace.path, resolvedTarget)) continue
    const rel = relative(resolve(workspace.path), resolvedTarget)
    const parts = rel.split(/[\\/]/).filter(Boolean)
    if (parts.length === 0 || parts.length > maxDepth) continue
    if (parts.some((part) => part.startsWith('.') || SKIP_DIRS.has(part))) continue
    if (await hasGitMarker(resolvedTarget)) {
      return { workspace, path: resolvedTarget }
    }
  }
  return null
}
