import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  discoverSubRepos,
  discoverWorkspaceRepos,
  findOwningWorkspace,
  isGitRepoOrInside,
  isPathInside,
  samePath
} from './repos.ts'

async function withTempDir(fn: (root: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'finline-repos-'))
  try {
    await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('samePath and isPathInside handle slashes, case and boundaries', () => {
  assert.equal(samePath('E:\\lithe\\Lithe-IDEA\\', 'e:/lithe/lithe-idea'), true)
  assert.equal(isPathInside('E:\\lithe', 'E:\\lithe\\Lithe-core-rust'), true)
  assert.equal(isPathInside('E:\\lithe', 'E:\\lithe'), false)
  assert.equal(isPathInside('E:\\lithe', 'E:\\lithe-other\\repo'), false)
})

test('isGitRepoOrInside detects .git dirs, .git files and ancestor repos', async () => {
  await withTempDir(async (root) => {
    const repo = join(root, 'repo')
    const sub = join(repo, 'packages', 'app')
    const worktree = join(root, 'wt')
    const plain = join(root, 'plain')
    await mkdir(join(repo, '.git'), { recursive: true })
    await mkdir(sub, { recursive: true })
    await mkdir(worktree, { recursive: true })
    await writeFile(join(worktree, '.git'), 'gitdir: ../repo/.git/worktrees/wt\n')
    await mkdir(plain, { recursive: true })

    assert.equal(await isGitRepoOrInside(repo), true)
    assert.equal(await isGitRepoOrInside(sub), true)
    assert.equal(await isGitRepoOrInside(worktree), true)
    assert.equal(await isGitRepoOrInside(plain), false)
  })
})

test('discoverSubRepos finds depth-1 and depth-2 repos and skips vendor/hidden folders', async () => {
  await withTempDir(async (root) => {
    await mkdir(join(root, 'beta', '.git'), { recursive: true })
    // A nested repo inside an already-found repo should not be descended into.
    await mkdir(join(root, 'beta', 'inner', '.git'), { recursive: true })
    await mkdir(join(root, 'alpha'), { recursive: true })
    await writeFile(join(root, 'alpha', '.git'), 'gitdir: /somewhere\n')
    await mkdir(join(root, 'group', 'gamma', '.git'), { recursive: true })
    await mkdir(join(root, 'a', 'b', 'too-deep', '.git'), { recursive: true })
    await mkdir(join(root, 'node_modules', 'pkg', '.git'), { recursive: true })
    await mkdir(join(root, '.hidden', 'secret', '.git'), { recursive: true })
    await mkdir(join(root, 'empty-folder'), { recursive: true })

    const repos = await discoverSubRepos(root)
    assert.deepEqual(
      repos.map((r) => ({ name: r.name, nested: r.nested })),
      [
        { name: 'alpha', nested: true },
        { name: 'beta', nested: true },
        { name: 'group/gamma', nested: true }
      ]
    )
  })
})

test('discoverWorkspaceRepos returns self first when workspace is a repo, else sub-repos', async () => {
  await withTempDir(async (root) => {
    const multi = join(root, 'multi')
    await mkdir(join(multi, 'Lithe-IDEA', '.git'), { recursive: true })
    await mkdir(join(multi, 'Lithe-core-rust', '.git'), { recursive: true })
    const fromMulti = await discoverWorkspaceRepos(multi)
    assert.deepEqual(
      fromMulti.map((r) => ({ name: r.name, nested: r.nested })),
      [
        { name: 'Lithe-core-rust', nested: true },
        { name: 'Lithe-IDEA', nested: true }
      ]
    )

    const single = join(root, 'single')
    await mkdir(join(single, '.git'), { recursive: true })
    await mkdir(join(single, 'submodule', '.git'), { recursive: true })
    const fromSingle = await discoverWorkspaceRepos(single)
    assert.deepEqual(
      fromSingle.map((r) => ({ name: r.name, nested: r.nested })),
      [
        { name: 'single', nested: false },
        { name: 'submodule', nested: true }
      ]
    )
  })
})

test('findOwningWorkspace only allows valid nested git repos within local workspaces', async () => {
  await withTempDir(async (root) => {
    const ws = join(root, 'ws')
    const outside = join(root, 'outside')
    const valid = join(ws, 'repo-a')
    const notGit = join(ws, 'plain')
    const hidden = join(ws, '.secret')
    const tooDeep = join(ws, 'a', 'b', 'c')
    await mkdir(join(valid, '.git'), { recursive: true })
    await mkdir(notGit, { recursive: true })
    await mkdir(join(hidden, '.git'), { recursive: true })
    await mkdir(join(tooDeep, '.git'), { recursive: true })
    await mkdir(join(outside, '.git'), { recursive: true })

    const workspaces = [{ id: 'w1', path: ws }]
    const ok = await findOwningWorkspace(workspaces, valid)
    assert.equal(ok?.workspace.id, 'w1')
    assert.equal(samePath(ok?.path ?? '', valid), true)

    assert.equal(await findOwningWorkspace(workspaces, notGit), null)
    assert.equal(await findOwningWorkspace(workspaces, hidden), null)
    assert.equal(await findOwningWorkspace(workspaces, tooDeep), null)
    assert.equal(await findOwningWorkspace(workspaces, outside), null)
    assert.equal(await findOwningWorkspace(workspaces, join(ws, '..', 'outside')), null)
  })
})
