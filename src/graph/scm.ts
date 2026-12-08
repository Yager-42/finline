// Remotes info strip and VS Code-style Source Control section (Changes / Staged Changes + Commit).
import type { DetailsLoad, RemoteInfo, RepoInfo, RepoStatus, ScmChanges, ScmFile, ScmLoad } from '../types.ts'
import { copy, guarded, isBusy, onBusyChange, perform } from './actions.ts'
import type { DiffOpenRequest } from './diff-view.ts'
import { diffKey } from './diff-view.ts'
import { el, icon, ICONS } from './dom.ts'
import { orca } from './frame.ts'
import { openMenu, toast, tooltip, type MenuEntry } from './overlay.ts'

// ---- Remotes bar -----------------------------------------------------------------------------

/** Turns a remote URL into an https:// web URL when possible (for "Open in browser"). */
function remoteWebUrl(rawUrl: string): string | null {
  const url = rawUrl.trim()
  if (/^https?:\/\//i.test(url)) return url.replace(/\.git$/i, '')
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(.+)$/.exec(url)
  if (scp && !/^[a-zA-Z]:[\\/]/.test(url) && !url.includes('://')) {
    return `https://${scp[1]}/${scp[2].replace(/^\/+/, '').replace(/\.git$/i, '')}`
  }
  const ssh = /^ssh:\/\/(?:[^@/\s]+@)?([^:/\s]+)(?::\d+)?\/(.+)$/i.exec(url)
  if (ssh) return `https://${ssh[1]}/${ssh[2].replace(/\.git$/i, '')}`
  return null
}

/** Displays configured remotes (`origin`, `upstream`, ...) cleanly as lightweight inline metadata. */
export function renderRemotes(node: HTMLElement, repo: RepoInfo | null, status: RepoStatus | null): void {
  if (!repo) {
    node.hidden = true
    node.replaceChildren()
    return
  }
  const remotes: RemoteInfo[] = repo.remotes ?? []
  const trackedRemote = status?.upstream
    ? remotes.find((r) => status.upstream!.startsWith(`${r.name}/`))?.name ?? null
    : null

  const frag = document.createDocumentFragment()
  if (remotes.length === 0) {
    const empty = el('span', 'remote-empty')
    empty.append(icon(ICONS.remote, 'remote-icon'), el('span', '', 'Local repository · no remotes'))
    frag.append(empty)
  } else {
    for (const remote of remotes) {
      const isTracked = remote.name === trackedRemote
      const item = el('button', `remote-item${isTracked ? ' tracking' : ''}`)
      item.type = 'button'
      item.append(
        el('span', `remote-dot${isTracked ? ' active' : ''}`),
        el('span', 'remote-name', remote.name),
        el('span', 'remote-slug', remote.slug || remote.fetchUrl)
      )

      const urlDetails =
        remote.pushUrl && remote.pushUrl !== remote.fetchUrl
          ? `fetch: ${remote.fetchUrl}\npush: ${remote.pushUrl}`
          : remote.fetchUrl
      const trackingHint = isTracked && status?.upstream ? `Tracks ${status.upstream} · ` : ''
      tooltip(item, () => ({
        label: `${trackingHint}Click to copy URL · Right-click for options`,
        command: urlDetails
      }))

      item.addEventListener('click', () => void copy(remote.fetchUrl, `${remote.name} URL`))
      item.addEventListener('contextmenu', (event) => {
        event.preventDefault()
        const webUrl = remoteWebUrl(remote.fetchUrl)
        const entries: MenuEntry[] = [
          { heading: `${remote.name} · ${remote.slug || 'remote'}` },
          { label: 'Copy remote URL', hint: remote.name, run: () => void copy(remote.fetchUrl, `${remote.name} URL`) }
        ]
        if (remote.slug) {
          entries.push({ label: `Copy "${remote.slug}"`, run: () => void copy(remote.slug, 'repository name') })
        }
        if (remote.pushUrl && remote.pushUrl !== remote.fetchUrl) {
          entries.push({ label: 'Copy push URL', run: () => void copy(remote.pushUrl, `${remote.name} push URL`) })
        }
        if (webUrl && orca.host.has?.('shell.openExternal') !== false) {
          entries.push('separator', {
            label: 'Open in browser',
            hint: webUrl.replace(/^https?:\/\//, '').slice(0, 32),
            run: () => void orca.host.call('shell.openExternal', { url: webUrl }).catch(() => {})
          })
        }
        openMenu(entries, { x: event.clientX, y: event.clientY }, { returnFocus: item })
      })
      frag.append(item)
    }
  }
  node.replaceChildren(frag)
  node.hidden = false
}

// ---- VS Code-style Source Control section ----------------------------------------------------

export interface ScmHost {
  repoPath(): string | null
  status(): RepoStatus | null
  openDiff(req: DiffOpenRequest): Promise<void>
  activeDiffKey(): string | null
  onToggleCollapse?: (collapsed: boolean) => void
}

export interface ScmPanel {
  reload(): Promise<void>
  clear(): void
  setActiveDiff(key: string | null): void
  setExpanded(expanded: boolean): void
}

function splitFilePath(path: string): { name: string; dir: string } {
  const idx = path.lastIndexOf('/')
  return idx === -1 ? { name: path, dir: '' } : { name: path.slice(idx + 1), dir: path.slice(0, idx) }
}

const STATUS_LABEL: Record<string, string> = {
  A: 'Added',
  M: 'Modified',
  D: 'Deleted',
  R: 'Renamed',
  C: 'Copied',
  T: 'Type changed',
  U: 'Conflicted',
  X: 'Changed'
}

export function createScmPanel(root: HTMLElement, host: ScmHost): ScmPanel {
  // User override: null means auto (open when dirty, sleek 1-line clean bar when clean).
  let manualOpen: boolean | null = null
  let amend = false
  let seq = 0
  let currentPath: string | null = null
  let changes: ScmChanges | null = null
  let activeDiff: string | null = null
  const draftByRepo = new Map<string, string>()

  const isDirty = () => {
    if (!changes) return false
    return changes.staged.length + changes.unstaged.length + changes.conflicts.length > 0
  }
  const isOpen = () => (manualOpen !== null ? manualOpen : isDirty() || amend)

  // Clean lightweight header row
  const header = el('div', 'section-bar scm-bar')
  const toggleBtn = el('button', 'section-toggle')
  toggleBtn.type = 'button'
  const chevronSvg = icon(ICONS.chevron, 'section-chevron')
  const titleEl = el('span', 'section-title', 'Changes')
  const totalBadge = el('span', 'section-count')
  const cleanTag = el('span', 'section-clean-tag', 'Clean')
  toggleBtn.append(chevronSvg, titleEl, totalBadge, cleanTag)

  const headerActions = el('div', 'section-actions')

  const quickAmendBtn = el('button', 'section-pill', 'Amend')
  quickAmendBtn.type = 'button'
  tooltip(quickAmendBtn, () => ({ label: 'Amend the previous commit', command: 'git commit --amend' }))

  const stageAllBtn = el('button', 'icon scm-head-btn')
  stageAllBtn.type = 'button'
  stageAllBtn.setAttribute('aria-label', 'Stage all changes')
  stageAllBtn.append(icon(ICONS.plus))
  tooltip(stageAllBtn, () => ({ label: 'Stage all changes', command: 'git add -A' }))

  const unstageAllBtn = el('button', 'icon scm-head-btn')
  unstageAllBtn.type = 'button'
  unstageAllBtn.setAttribute('aria-label', 'Unstage all changes')
  unstageAllBtn.append(icon(ICONS.minus))
  tooltip(unstageAllBtn, () => ({ label: 'Unstage all changes', command: 'git reset -q HEAD' }))

  headerActions.append(quickAmendBtn, stageAllBtn, unstageAllBtn)
  header.append(toggleBtn, headerActions)

  const body = el('div', 'scm-body')

  // Unified rounded Commit Composer card
  const composerWrap = el('div', 'scm-commit')
  const composer = el('div', 'scm-composer')
  const messageInput = el('textarea', 'scm-input')
  messageInput.rows = 1
  messageInput.placeholder = 'Commit message…'
  messageInput.spellcheck = false

  const composerFoot = el('div', 'scm-composer-foot')
  const amendBtn = el('button', 'scm-amend-pill', 'Amend')
  amendBtn.type = 'button'
  amendBtn.setAttribute('aria-pressed', 'false')
  tooltip(amendBtn, () => ({ label: 'Amend the previous commit instead of creating a new one', command: 'git commit --amend' }))

  const shortcutHint = el('span', 'scm-shortcut', 'Ctrl+↵')
  const commitBtn = el('button', 'scm-commit-btn', 'Commit')
  commitBtn.type = 'button'

  composerFoot.append(amendBtn, shortcutHint, commitBtn)
  composer.append(messageInput, composerFoot)
  composerWrap.append(composer)

  const filesWrap = el('div', 'scm-files')
  body.append(composerWrap, filesWrap)
  root.replaceChildren(header, body)

  function autoResizeInput(): void {
    messageInput.style.height = 'auto'
    const min = messageInput.value.includes('\n') ? 48 : 32
    messageInput.style.height = `${Math.min(116, Math.max(min, messageInput.scrollHeight))}px`
  }

  function syncOpenState(): void {
    const open = isOpen()
    toggleBtn.setAttribute('aria-expanded', String(open))
    root.classList.toggle('collapsed', !open)
    body.hidden = !open
    host.onToggleCollapse?.(!open)
  }

  toggleBtn.addEventListener('click', () => {
    manualOpen = !isOpen()
    syncOpenState()
    if (manualOpen) messageInput.focus()
  })

  async function setAmend(next: boolean): Promise<void> {
    amend = next
    amendBtn.setAttribute('aria-pressed', String(amend))
    amendBtn.classList.toggle('on', amend)
    if (amend) manualOpen = true
    syncOpenState()
    syncControls()
    if (amend && messageInput.value.trim() === '') {
      const path = host.repoPath()
      const head = host.status()?.head
      if (!path || !head) return
      try {
        const res: DetailsLoad = await orca.plugin.request('commit.details', { path, hash: head })
        if (res.ok && amend && messageInput.value.trim() === '' && host.repoPath() === path) {
          messageInput.value = res.details.message
          draftByRepo.set(path, messageInput.value)
          autoResizeInput()
          syncControls()
        }
      } catch {
        // Leave empty if head details fail.
      }
    }
    if (amend) messageInput.focus()
  }

  amendBtn.addEventListener('click', () => void setAmend(!amend))
  quickAmendBtn.addEventListener('click', () => void setAmend(true))

  messageInput.addEventListener('input', () => {
    if (currentPath) draftByRepo.set(currentPath, messageInput.value)
    autoResizeInput()
    syncControls()
  })

  messageInput.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault()
      void submitCommit()
    }
  })

  // ---- Git actions wired to worker ----

  const isUnborn = () => host.status()?.head === null

  async function stageFiles(paths: string[]): Promise<boolean> {
    const label = paths.length === 1 ? splitFilePath(paths[0]).name : `${paths.length} files`
    return perform({ kind: 'stage', paths }, { busy: `Staging ${label}…`, done: `Staged ${label}` })
  }

  async function stageAll(): Promise<boolean> {
    return perform({ kind: 'stageAll' }, { busy: 'Staging all changes…', done: 'Staged all changes' })
  }

  async function unstageFiles(paths: string[]): Promise<boolean> {
    const label = paths.length === 1 ? splitFilePath(paths[0]).name : `${paths.length} files`
    return perform(
      { kind: 'unstage', paths, unborn: isUnborn() },
      { busy: `Unstaging ${label}…`, done: `Unstaged ${label}` }
    )
  }

  async function unstageAll(): Promise<boolean> {
    return perform(
      { kind: 'unstageAll', unborn: isUnborn() },
      { busy: 'Unstaging all changes…', done: 'Unstaged all changes' }
    )
  }

  async function discardFile(file: ScmFile): Promise<boolean> {
    const name = splitFilePath(file.path).name
    const untracked = Boolean(file.untracked)
    return guarded({
      title: untracked ? `Delete untracked file "${name}"?` : `Discard changes in "${name}"?`,
      text: untracked
        ? `Permanently deletes ${file.path}. This cannot be undone.`
        : `Restores ${file.path} to the index/HEAD version. Unstaged edits will be lost.`,
      confirm: untracked ? 'Delete file' : 'Discard',
      danger: true,
      always: true,
      build: () => ({ kind: 'discard', paths: [file.path], untracked }),
      labels: () => ({
        busy: untracked ? `Deleting ${name}…` : `Discarding ${name}…`,
        done: untracked ? `Deleted ${name}` : `Discarded ${name}`
      })
    })
  }

  async function discardAllTracked(): Promise<boolean> {
    const tracked = (changes?.unstaged ?? []).filter((f) => !f.untracked).map((f) => f.path)
    if (tracked.length === 0) return false
    return guarded({
      title: `Discard all ${tracked.length} tracked change${tracked.length === 1 ? '' : 's'}?`,
      text: 'Restores every modified/deleted tracked file in the working tree. Untracked files are kept.',
      confirm: 'Discard all',
      danger: true,
      always: true,
      build: () => ({ kind: 'discard', paths: tracked, untracked: false }),
      labels: () => ({ busy: 'Discarding tracked changes…', done: `Discarded ${tracked.length} file${tracked.length === 1 ? '' : 's'}` })
    })
  }

  async function submitCommit(): Promise<void> {
    const path = host.repoPath()
    if (!path || isBusy()) return
    const conflicts = changes?.conflicts.length ?? 0
    if (conflicts > 0) {
      toast({ tone: 'warning', title: 'Resolve conflicts before committing' })
      return
    }
    const message = messageInput.value.trim()
    if (!message) {
      toast({ tone: 'warning', title: 'Enter a commit message first' })
      messageInput.focus()
      return
    }
    const stagedCount = changes?.staged.length ?? 0
    const unstagedCount = changes?.unstaged.length ?? 0

    if (!amend && stagedCount === 0 && unstagedCount === 0) {
      toast({ tone: 'info', title: 'Nothing to commit' })
      return
    }

    if (!amend && stagedCount === 0 && unstagedCount > 0) {
      const stagedOk = await stageAll()
      if (!stagedOk) return
    }

    const ok = await perform(
      { kind: 'commit', message: messageInput.value, amend },
      {
        busy: amend ? 'Amending commit…' : 'Committing…',
        done: amend ? 'Amended commit' : 'Committed changes'
      }
    )
    if (ok && host.repoPath() === path) {
      messageInput.value = ''
      messageInput.style.height = ''
      draftByRepo.delete(path)
      amend = false
      amendBtn.setAttribute('aria-pressed', 'false')
      amendBtn.classList.remove('on')
      manualOpen = null
      syncOpenState()
      syncControls()
    }
  }

  stageAllBtn.addEventListener('click', () => void stageAll())
  unstageAllBtn.addEventListener('click', () => void unstageAll())
  commitBtn.addEventListener('click', () => void submitCommit())

  function syncControls(): void {
    const busy = isBusy()
    const staged = changes?.staged.length ?? 0
    const unstaged = changes?.unstaged.length ?? 0
    const conflicts = changes?.conflicts.length ?? 0
    const total = staged + unstaged + conflicts
    const hasHead = host.status()?.head !== null
    const hasMessage = messageInput.value.trim().length > 0

    totalBadge.textContent = total > 0 ? String(total) : ''
    totalBadge.hidden = total === 0
    cleanTag.hidden = total > 0 || changes === null

    quickAmendBtn.hidden = total > 0 || !hasHead || isOpen()
    stageAllBtn.hidden = unstaged === 0
    unstageAllBtn.hidden = staged === 0
    stageAllBtn.disabled = busy || unstaged === 0
    unstageAllBtn.disabled = busy || staged === 0

    amendBtn.disabled = busy || !hasHead
    if (!hasHead && amend) {
      amend = false
      amendBtn.setAttribute('aria-pressed', 'false')
      amendBtn.classList.remove('on')
    }

    const canCommit = !busy && conflicts === 0 && (amend || staged > 0 || unstaged > 0)
    commitBtn.disabled = !canCommit
    commitBtn.classList.toggle('ready', canCommit && hasMessage)
    if (amend) {
      commitBtn.textContent = staged > 0 ? `Amend (${staged})` : 'Amend'
    } else if (staged > 0) {
      commitBtn.textContent = `Commit (${staged})`
    } else if (unstaged > 0) {
      commitBtn.textContent = 'Stage & Commit'
    } else {
      commitBtn.textContent = 'Commit'
    }
    commitBtn.title =
      conflicts > 0
        ? 'Resolve merge conflicts before committing'
        : amend
          ? 'git commit --amend -m <message>'
          : staged > 0
            ? 'git commit -m <message>'
            : unstaged > 0
              ? 'Stages all changes and commits (git add -A && git commit)'
              : 'Nothing to commit'
  }

  onBusyChange(syncControls)

  // ---- Rendering file lists ----

  function renderFileRow(file: ScmFile, bucket: 'staged' | 'unstaged' | 'conflict'): HTMLElement {
    const target =
      bucket === 'staged'
        ? ({ kind: 'staged', path: file.path } as const)
        : ({ kind: 'unstaged', path: file.path, untracked: Boolean(file.untracked) } as const)
    const key = diffKey(target)
    const row = el('div', `scm-file s-${file.status}${file.untracked ? ' untracked' : ''}${activeDiff === key ? ' active' : ''}`)
    row.dataset.diffKey = key

    const mainBtn = el('button', 'scm-file-main')
    mainBtn.type = 'button'
    const { name, dir } = splitFilePath(file.path)
    mainBtn.append(el('span', 'scm-file-name', name))
    if (dir) mainBtn.append(el('span', 'scm-file-dir', dir))
    if (file.from) mainBtn.append(el('span', 'scm-file-from', `← ${splitFilePath(file.from).name}`))
    const statusWord = file.untracked ? 'Untracked' : (STATUS_LABEL[file.status] ?? 'Changed')
    mainBtn.title = `${statusWord}: ${file.from ? `${file.from} → ${file.path}` : file.path} (click to view diff)`

    const openFileDiff = () => {
      const repoPath = host.repoPath()
      if (!repoPath) return
      const badge =
        bucket === 'staged'
          ? 'Staged'
          : bucket === 'conflict'
            ? 'Conflict'
            : file.untracked
              ? 'Untracked'
              : 'Unstaged'
      void host.openDiff({
        repoPath,
        target,
        badge,
        onStage: bucket !== 'staged' ? () => stageFiles([file.path]) : undefined,
        onUnstage: bucket === 'staged' ? () => unstageFiles([file.path]) : undefined,
        onDiscard: bucket === 'unstaged' ? () => discardFile(file) : undefined
      })
    }
    mainBtn.addEventListener('click', openFileDiff)

    const actions = el('span', 'scm-file-actions')
    const actBtn = (label: string, iconPath: string, cls: string, onClick: () => void) => {
      const b = el('button', `icon scm-file-btn ${cls}`)
      b.type = 'button'
      b.setAttribute('aria-label', label)
      b.append(icon(iconPath))
      tooltip(b, () => ({ label }))
      b.addEventListener('click', (event) => {
        event.stopPropagation()
        onClick()
      })
      actions.append(b)
    }

    if (bucket === 'staged') {
      actBtn('Unstage file', ICONS.minus, 'unstage', () => void unstageFiles([file.path]))
    } else if (bucket === 'conflict') {
      actBtn('Mark resolved (stage)', ICONS.plus, 'stage', () => void stageFiles([file.path]))
    } else {
      actBtn(file.untracked ? 'Delete untracked file…' : 'Discard changes…', ICONS.undo, 'discard', () => void discardFile(file))
      actBtn('Stage file', ICONS.plus, 'stage', () => void stageFiles([file.path]))
    }

    const badgeLetter = file.untracked ? 'U' : file.status
    const badge = el('span', `scm-status s-${file.status}${file.untracked ? ' untracked' : ''}`, badgeLetter)
    badge.title = statusWord

    row.append(mainBtn, actions, badge)
    return row
  }

  function renderGroup(
    heading: string,
    files: ScmFile[],
    bucket: 'staged' | 'unstaged' | 'conflict',
    groupButtons?: HTMLElement[]
  ): HTMLElement {
    const group = el('div', `scm-group ${bucket}`)
    const bar = el('div', 'scm-group-head')
    bar.append(el('span', 'scm-group-title', heading), el('span', 'scm-group-count', String(files.length)))
    if (groupButtons && groupButtons.length > 0) {
      const acts = el('div', 'scm-group-actions')
      acts.append(...groupButtons)
      bar.append(acts)
    }
    group.append(bar)
    const list = el('div', 'scm-group-list')
    for (const file of files) list.append(renderFileRow(file, bucket))
    group.append(list)
    return group
  }

  function renderFiles(): void {
    syncOpenState()
    syncControls()
    if (!changes) {
      filesWrap.replaceChildren()
      filesWrap.hidden = true
      return
    }
    const { conflicts, staged, unstaged, truncated } = changes
    if (conflicts.length === 0 && staged.length === 0 && unstaged.length === 0) {
      filesWrap.replaceChildren()
      filesWrap.hidden = true
      return
    }
    filesWrap.hidden = false
    const frag = document.createDocumentFragment()
    if (conflicts.length > 0) {
      frag.append(renderGroup('Conflicts', conflicts, 'conflict'))
    }
    if (staged.length > 0) {
      const unstageBtn = el('button', 'icon scm-file-btn')
      unstageBtn.type = 'button'
      unstageBtn.setAttribute('aria-label', 'Unstage all')
      unstageBtn.append(icon(ICONS.minus))
      tooltip(unstageBtn, () => ({ label: 'Unstage all staged files', command: 'git reset -q HEAD' }))
      unstageBtn.addEventListener('click', () => void unstageAll())
      frag.append(renderGroup('Staged', staged, 'staged', [unstageBtn]))
    }
    if (unstaged.length > 0) {
      const buttons: HTMLElement[] = []
      const hasTracked = unstaged.some((f) => !f.untracked)
      if (hasTracked) {
        const discardBtn = el('button', 'icon scm-file-btn discard')
        discardBtn.type = 'button'
        discardBtn.setAttribute('aria-label', 'Discard all tracked changes')
        discardBtn.append(icon(ICONS.undo))
        tooltip(discardBtn, () => ({ label: 'Discard all tracked changes…' }))
        discardBtn.addEventListener('click', () => void discardAllTracked())
        buttons.push(discardBtn)
      }
      const stageBtn = el('button', 'icon scm-file-btn stage')
      stageBtn.type = 'button'
      stageBtn.setAttribute('aria-label', 'Stage all changes')
      stageBtn.append(icon(ICONS.plus))
      tooltip(stageBtn, () => ({ label: 'Stage all changes', command: 'git add -A' }))
      stageBtn.addEventListener('click', () => void stageAll())
      buttons.push(stageBtn)
      frag.append(renderGroup('Unstaged', unstaged, 'unstaged', buttons))
    }
    if (truncated) {
      frag.append(el('div', 'scm-clean', 'Some changed files were omitted because the list is very large.'))
    }
    filesWrap.replaceChildren(frag)
  }

  function highlightActiveDiff(): void {
    for (const node of filesWrap.querySelectorAll<HTMLElement>('.scm-file')) {
      node.classList.toggle('active', activeDiff !== null && node.dataset.diffKey === activeDiff)
    }
  }

  async function reload(): Promise<void> {
    const path = host.repoPath()
    if (!path) {
      clear()
      return
    }
    if (currentPath !== path) {
      currentPath = path
      messageInput.value = draftByRepo.get(path) ?? ''
      messageInput.style.height = ''
      amend = false
      amendBtn.setAttribute('aria-pressed', 'false')
      amendBtn.classList.remove('on')
      manualOpen = null
      changes = null
    }
    root.hidden = false
    syncOpenState()
    const mine = ++seq
    try {
      const result: ScmLoad = await orca.plugin.request('scm.changes', { path })
      if (mine !== seq || host.repoPath() !== path) return
      if (result.ok) {
        changes = result.changes
        renderFiles()
      } else {
        filesWrap.hidden = false
        filesWrap.replaceChildren(el('div', 'scm-clean error', result.message))
      }
    } catch (error) {
      if (mine !== seq) return
      filesWrap.hidden = false
      filesWrap.replaceChildren(el('div', 'scm-clean error', (error as Error).message))
    }
  }

  function clear(): void {
    seq++
    currentPath = null
    changes = null
    manualOpen = null
    root.hidden = true
    filesWrap.replaceChildren()
  }

  syncOpenState()

  return {
    reload,
    clear,
    setActiveDiff(key) {
      activeDiff = key
      highlightActiveDiff()
    },
    setExpanded(expanded) {
      manualOpen = expanded
      syncOpenState()
    }
  }
}
