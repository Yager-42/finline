import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  formatRemoteSlug,
  git,
  parseDiffTree,
  parseRefList,
  parseRemotes,
  parseScmChanges,
  parseStatus,
  readCommits,
  readFileDiff,
  readRefList,
  readRemotes,
  readScmChanges,
  readStashes,
  readUntrackedOfStash,
  readWorktreeChanges,
  redactRemoteUrl,
  stashAt
} from './git.ts'

const Z = '0000000000000000000000000000000000000000'
const raw = (status: string) => `:100644 100644 ${Z} ${Z} ${status}`

test('pairs raw records with numstat, including renames and binaries', () => {
  const out = [
    raw('A'), 'added.txt',
    raw('M'), 'bin.dat',
    raw('R087'), 'old.txt', 'new.txt',
    '1\t0\tadded.txt',
    '-\t-\tbin.dat',
    '1\t0\t', 'old.txt', 'new.txt',
    ''
  ].join('\0')
  assert.deepEqual(parseDiffTree(out), [
    { status: 'A', path: 'added.txt', added: 1, deleted: 0 },
    { status: 'M', path: 'bin.dat', added: null, deleted: null },
    { status: 'R', from: 'old.txt', path: 'new.txt', added: 1, deleted: 0 }
  ])
})

test('keeps paths with tabs and spaces whole', () => {
  const out = [raw('D'), 'dir with space/a\tb.txt', '0\t3\tdir with space/a\tb.txt', ''].join('\0')
  assert.deepEqual(parseDiffTree(out), [{ status: 'D', path: 'dir with space/a\tb.txt', added: 0, deleted: 3 }])
})

test('an empty diff has no files', () => {
  assert.deepEqual(parseDiffTree(''), [])
})

test('status counts staged, unstaged, untracked and conflicted paths', () => {
  const Z = '0000000000000000000000000000000000000000'
  const out = [
    '# branch.oid abc', '# branch.head feat', '# branch.upstream origin/feat', '# branch.ab +2 -3',
    `1 M. N... 100644 100644 100644 ${Z} ${Z} staged.txt`,
    `1 .M N... 100644 100644 100644 ${Z} ${Z} unstaged.txt`,
    `1 MM N... 100644 100644 100644 ${Z} ${Z} both.txt`,
    `2 R. N... 100644 100644 100644 ${Z} ${Z} R100 new.txt`, 'old.txt',
    `u UU N... 100644 100644 100644 100644 ${Z} ${Z} ${Z} conflict.txt`,
    '? untracked.txt',
    ''
  ].join('\0')
  assert.deepEqual(parseStatus(out), {
    branch: 'feat', head: 'abc', upstream: 'origin/feat', ahead: 2, behind: 3,
    staged: 3, unstaged: 2, untracked: 1, conflicts: 1
  })
  const detached = parseStatus(['# branch.oid abc', '# branch.head (detached)', ''].join('\0'))
  assert.equal(detached.branch, null)
  assert.equal(detached.upstream, null)
})

test('worktree changes list staged, unstaged and untracked files against HEAD', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'finline-wt-'))
  try {
    const run = (...args: string[]) => git(dir, args)
    await run('init', '-q')
    await run('config', 'user.email', 'test@example.com')
    await run('config', 'user.name', 'Test')
    await writeFile(join(dir, 'kept.txt'), 'a\nb\n')
    await writeFile(join(dir, 'gone.txt'), 'x\n')
    await writeFile(join(dir, '.gitignore'), 'ignored.txt\n')
    await run('add', '.')
    await run('commit', '-q', '-m', 'init')
    await writeFile(join(dir, 'kept.txt'), 'a\nb\nc\n') // unstaged edit
    await writeFile(join(dir, 'staged.txt'), 'one\n')
    await run('add', 'staged.txt')
    await rm(join(dir, 'gone.txt'))
    await mkdir(join(dir, 'sub'))
    await writeFile(join(dir, 'sub', 'new.txt'), '1\n2\n3') // untracked, no final newline
    await writeFile(join(dir, 'ignored.txt'), 'nope\n')

    const changes = await readWorktreeChanges(join(dir, 'sub'), 100) // from a subfolder too
    const byPath = Object.fromEntries(changes.files.map((f) => [f.path, f]))
    assert.deepEqual(Object.keys(byPath).sort(), ['gone.txt', 'kept.txt', 'staged.txt', 'sub/new.txt'])
    assert.deepEqual(byPath['kept.txt'], { status: 'M', path: 'kept.txt', added: 1, deleted: 0 })
    assert.deepEqual(byPath['staged.txt'], { status: 'A', path: 'staged.txt', added: 1, deleted: 0 })
    assert.deepEqual(byPath['gone.txt'], { status: 'D', path: 'gone.txt', added: 0, deleted: 1 })
    assert.deepEqual(byPath['sub/new.txt'], { status: 'A', path: 'sub/new.txt', added: 3, deleted: 0, untracked: true })
    assert.match(changes.head, /^[0-9a-f]{40}$/)
    assert.equal(changes.filesTruncated, false)

    const capped = await readWorktreeChanges(dir, 2)
    assert.equal(capped.files.length, 2)
    assert.equal(capped.filesTruncated, true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('stashes are listed apart from the graph, with their base and untracked files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'finline-stash-'))
  try {
    const run = (...args: string[]) => git(dir, args)
    await run('init', '-q', '-b', 'main')
    await run('config', 'user.email', 'test@example.com')
    await run('config', 'user.name', 'Test')
    await writeFile(join(dir, 'a.txt'), 'a\n')
    await run('add', '.')
    await run('commit', '-q', '-m', 'init')
    const head = (await run('rev-parse', 'HEAD')).trim()
    assert.deepEqual(await readStashes(dir, 10), [])

    await writeFile(join(dir, 'a.txt'), 'a\nb\n')
    await run('stash', 'push', '-q')
    await writeFile(join(dir, 'a.txt'), 'a\nc\n')
    await writeFile(join(dir, 'new.txt'), 'n\n')
    await run('stash', 'push', '-q', '--include-untracked', '-m', 'with: a colon')

    const stashes = await readStashes(dir, 10)
    assert.deepEqual(
      stashes.map((s) => [s.index, s.message, s.branch, s.base, Boolean(s.untracked)]),
      [
        [0, 'with: a colon', 'main', head, true],
        [1, 'WIP on main', 'main', head, false]
      ]
    )
    assert.equal(await stashAt(dir, 1), stashes[1].hash)
    assert.equal(await stashAt(dir, 2), null)
    assert.deepEqual(await readUntrackedOfStash(dir, stashes[0].untracked!), [
      { status: 'A', path: 'new.txt', added: 1, deleted: 0, untracked: true }
    ])
    // The graph has the real commit only: no stash, no helper commits.
    assert.deepEqual((await readCommits(dir, { skip: 0, limit: 10, remotes: [] })).map((c) => c.hash), [head])
    assert.equal((await readStashes(dir, 1)).length, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('parseRefList splits branches from tags and caps the tags', () => {
  const out = ['refs/heads/main\0/repo', 'refs/tags/v2\0', 'refs/heads/feat/x\0', 'refs/tags/v1\0', ''].join('\n')
  assert.deepEqual(parseRefList(out, 10), {
    branches: [
      { name: 'main', worktree: '/repo' },
      { name: 'feat/x', worktree: null }
    ],
    tags: ['v2', 'v1'],
    tagsTruncated: false
  })
  assert.deepEqual(parseRefList(out, 1).tags, ['v2'])
  assert.equal(parseRefList(out, 1).tagsTruncated, true)
  // Without %(worktreepath) (git before 2.23) a line is the ref name alone.
  assert.deepEqual(parseRefList('refs/heads/main\n', 10).branches, [{ name: 'main', worktree: null }])
})

test('readRefList reads local branches with their worktree, and tags', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'finline-refs-'))
  try {
    const run = (...args: string[]) => git(dir, args)
    await run('init', '-q', '-b', 'main')
    await run('config', 'user.email', 'test@example.com')
    await run('config', 'user.name', 'Test')
    await writeFile(join(dir, 'a.txt'), 'a\n')
    await run('add', '.')
    await run('commit', '-q', '-m', 'init')
    await run('branch', 'feat/x')
    await run('tag', 'v1.0')
    await run('update-ref', 'refs/remotes/origin/main', 'HEAD') // remote branches stay out

    const refs = await readRefList(dir, 100)
    assert.deepEqual(refs.branches.map((b) => b.name).sort(), ['feat/x', 'main'])
    assert.ok(refs.branches.find((b) => b.name === 'main')?.worktree)
    assert.equal(refs.branches.find((b) => b.name === 'feat/x')?.worktree, null)
    assert.deepEqual(refs.tags, ['v1.0'])

    await run('switch', '-q', '--detach', 'refs/tags/v1.0') // what checkoutTag runs
    assert.equal((await run('rev-parse', '--abbrev-ref', 'HEAD')).trim(), 'HEAD')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('parseRemotes extracts origin/upstream slugs and redacts credentials', () => {
  assert.equal(redactRemoteUrl('https://user:secret@github.com/Yager-42/Lithe-core-rust.git'), 'https://github.com/Yager-42/Lithe-core-rust.git')
  assert.equal(formatRemoteSlug('https://github.com/Yager-42/Lithe-core-rust.git'), 'Yager-42/Lithe-core-rust')
  assert.equal(formatRemoteSlug('git@github.com:Lithe-IDEA/Lithe-core-rust.git'), 'Lithe-IDEA/Lithe-core-rust')
  assert.equal(formatRemoteSlug('ssh://git@gitlab.com/team/sub/repo.git'), 'gitlab.com/team/sub/repo')

  const out = [
    'upstream\thttps://github.com/Lithe-IDEA/Lithe-core-rust.git (fetch)',
    'upstream\thttps://github.com/Lithe-IDEA/Lithe-core-rust.git (push)',
    'fork\tgit@github.com:someone/fork.git (fetch)',
    'fork\tgit@github.com:someone/fork.git (push)',
    'origin\thttps://token@github.com/Yager-42/Lithe-core-rust.git (fetch)',
    'origin\thttps://token@github.com/Yager-42/Lithe-core-rust.git (push)'
  ].join('\n')
  assert.deepEqual(parseRemotes(out), [
    {
      name: 'origin',
      fetchUrl: 'https://github.com/Yager-42/Lithe-core-rust.git',
      pushUrl: 'https://github.com/Yager-42/Lithe-core-rust.git',
      slug: 'Yager-42/Lithe-core-rust'
    },
    {
      name: 'upstream',
      fetchUrl: 'https://github.com/Lithe-IDEA/Lithe-core-rust.git',
      pushUrl: 'https://github.com/Lithe-IDEA/Lithe-core-rust.git',
      slug: 'Lithe-IDEA/Lithe-core-rust'
    },
    {
      name: 'fork',
      fetchUrl: 'git@github.com:someone/fork.git',
      pushUrl: 'git@github.com:someone/fork.git',
      slug: 'someone/fork'
    }
  ])
})

test('parseScmChanges separates staged, unstaged, untracked and conflicted files', () => {
  const out = [
    '# branch.head main',
    '1 MM N... 100644 100644 100644 111 222 src/both changed.ts',
    '1 A. N... 000000 100644 100644 000 333 src/added.ts',
    '2 R. N... 100644 100644 100644 111 222 R100 src/new name.ts',
    'src/old name.ts',
    'u UU N... 100644 100644 100644 100644 111 222 333 src/conflict.ts',
    '? notes/new file.txt',
    ''
  ].join('\0')
  assert.deepEqual(parseScmChanges(out), {
    staged: [
      { status: 'A', path: 'src/added.ts' },
      { status: 'M', path: 'src/both changed.ts' },
      { status: 'R', path: 'src/new name.ts', from: 'src/old name.ts' }
    ],
    unstaged: [
      { status: 'A', path: 'notes/new file.txt', untracked: true },
      { status: 'M', path: 'src/both changed.ts' }
    ],
    conflicts: [{ status: 'U', path: 'src/conflict.ts' }],
    truncated: false
  })
})

test('readScmChanges, readRemotes and readFileDiff work on a real repository', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'finline-scm-'))
  try {
    const run = (...args: string[]) => git(dir, args)
    await run('init', '-q', '-b', 'main')
    await run('config', 'user.email', 'test@example.com')
    await run('config', 'user.name', 'Test')
    await run('remote', 'add', 'origin', 'https://github.com/Yager-42/demo.git')
    await run('remote', 'add', 'upstream', 'https://github.com/official/demo.git')
    await writeFile(join(dir, 'tracked.txt'), 'line 1\nline 2\n')
    await run('add', '.')
    await run('commit', '-q', '-m', 'init')
    const head = (await run('rev-parse', 'HEAD')).trim()

    // Stage one edit, leave another unstaged, add an untracked text file and a binary file.
    await writeFile(join(dir, 'tracked.txt'), 'line 1\nstaged line\n')
    await run('add', 'tracked.txt')
    await writeFile(join(dir, 'tracked.txt'), 'line 1\nstaged line\nunstaged line\n')
    await writeFile(join(dir, 'fresh.txt'), 'hello\nworld\n')
    await writeFile(join(dir, 'bin.dat'), Buffer.from([0, 1, 2, 3]))

    const remotes = await readRemotes(dir)
    assert.deepEqual(
      remotes.map((r) => [r.name, r.slug]),
      [
        ['origin', 'Yager-42/demo'],
        ['upstream', 'official/demo']
      ]
    )

    const scm = await readScmChanges(dir, 100)
    assert.deepEqual(scm.staged, [{ status: 'M', path: 'tracked.txt' }])
    assert.deepEqual(scm.unstaged, [
      { status: 'A', path: 'bin.dat', untracked: true },
      { status: 'A', path: 'fresh.txt', untracked: true },
      { status: 'M', path: 'tracked.txt' }
    ])

    const stagedDiff = await readFileDiff(dir, { kind: 'staged', path: 'tracked.txt' })
    assert.equal(stagedDiff.binary, false)
    assert.match(stagedDiff.patch, /\+staged line/)

    const unstagedDiff = await readFileDiff(dir, { kind: 'unstaged', path: 'tracked.txt' })
    assert.match(unstagedDiff.patch, /\+unstaged line/)

    const worktreeDiff = await readFileDiff(dir, { kind: 'worktree', path: 'tracked.txt' })
    assert.match(worktreeDiff.patch, /\+staged line/)
    assert.match(worktreeDiff.patch, /\+unstaged line/)

    const untrackedDiff = await readFileDiff(dir, { kind: 'unstaged', path: 'fresh.txt', untracked: true })
    assert.match(untrackedDiff.patch, /@@ -0,0 \+1,2 @@/)
    assert.match(untrackedDiff.patch, /\+hello/)

    const binDiff = await readFileDiff(dir, { kind: 'unstaged', path: 'bin.dat', untracked: true })
    assert.equal(binDiff.binary, true)

    const rootCommitDiff = await readFileDiff(dir, { kind: 'commit', hash: head, parent: null, path: 'tracked.txt' })
    assert.match(rootCommitDiff.patch, /\+line 1/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
