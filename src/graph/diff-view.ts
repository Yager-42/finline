// Slide-over unified diff viewer inside the Finline panel.
// Opens for staged changes, unstaged/untracked changes, and files inside any commit.
import { parseUnifiedDiff } from '../diff.ts'
import type { DiffLoad, DiffTarget } from '../types.ts'
import { isBusy, onBusyChange } from './actions.ts'
import { el, icon, ICONS } from './dom.ts'
import { orca } from './frame.ts'
import { tooltip } from './overlay.ts'

export interface DiffOpenRequest {
  repoPath: string
  target: DiffTarget
  badge: string
  onStage?: () => Promise<boolean>
  onUnstage?: () => Promise<boolean>
  onDiscard?: () => Promise<boolean>
}

export interface DiffView {
  open(req: DiffOpenRequest): Promise<void>
  close(): void
  isOpen(): boolean
  activeKey(): string | null
  refreshIfOpen(): Promise<void>
}

export function diffKey(target: DiffTarget): string {
  if (target.kind === 'commit') return `commit:${target.hash}:${target.path}`
  return `${target.kind}:${target.path}`
}

function splitPath(path: string): { name: string; dir: string } {
  const idx = path.lastIndexOf('/')
  return idx === -1 ? { name: path, dir: '' } : { name: path.slice(idx + 1), dir: path.slice(0, idx) }
}

export function createDiffView(root: HTMLElement, onChange?: (active: string | null) => void): DiffView {
  let current: DiffOpenRequest | null = null
  let seq = 0
  let actionButtons: HTMLButtonElement[] = []

  const syncBusy = () => {
    const disabled = isBusy()
    for (const btn of actionButtons) btn.disabled = disabled
  }
  onBusyChange(syncBusy)

  function close(): void {
    if (!current && root.hidden) return
    seq++
    current = null
    actionButtons = []
    root.hidden = true
    root.replaceChildren()
    onChange?.(null)
  }

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !root.hidden && !event.defaultPrevented) {
      event.preventDefault()
      close()
    }
  })

  async function render(req: DiffOpenRequest): Promise<void> {
    const mine = ++seq
    current = req
    onChange?.(diffKey(req.target))

    const head = el('div', 'diff-head')
    const backBtn = el('button', 'icon diff-back')
    backBtn.type = 'button'
    backBtn.title = 'Back (Esc)'
    backBtn.setAttribute('aria-label', 'Close diff')
    backBtn.append(icon(ICONS.back))
    backBtn.addEventListener('click', close)

    const titleWrap = el('div', 'diff-title')
    const { name, dir } = splitPath(req.target.path)
    const nameRow = el('div', 'diff-name-row')
    nameRow.append(el('span', 'diff-name', name), el('span', 'diff-badge', req.badge))
    const statSlot = el('span', 'diff-stat')
    nameRow.append(statSlot)
    titleWrap.append(nameRow)
    if (dir) titleWrap.append(el('div', 'diff-dir', dir))
    titleWrap.title = req.target.path

    const actions = el('div', 'diff-actions')
    actionButtons = []

    const addBtn = (label: string, iconPath: string, cls: string, run: () => Promise<boolean>) => {
      const btn = el('button', `diff-act ${cls}`)
      btn.type = 'button'
      btn.disabled = isBusy()
      btn.append(icon(iconPath), el('span', '', label))
      tooltip(btn, () => ({ label }))
      btn.addEventListener('click', async () => {
        const ok = await run()
        if (ok && mine === seq) close()
      })
      actionButtons.push(btn)
      actions.append(btn)
    }

    if (req.onStage) addBtn('Stage', ICONS.plus, 'stage', req.onStage)
    if (req.onUnstage) addBtn('Unstage', ICONS.minus, 'unstage', req.onUnstage)
    if (req.onDiscard) addBtn('Discard', ICONS.undo, 'discard', req.onDiscard)

    head.append(backBtn, titleWrap, actions)

    const body = el('div', 'diff-body')
    body.append(el('p', 'diff-note', 'Loading diff…'))
    root.replaceChildren(head, body)
    root.hidden = false

    let load: DiffLoad
    try {
      load = await orca.plugin.request('file.diff', { path: req.repoPath, target: req.target })
    } catch (error) {
      load = { ok: false, message: (error as Error).message }
    }
    if (mine !== seq) return

    if (!load.ok) {
      body.replaceChildren(el('p', 'diff-note error', load.message))
      return
    }

    const { diff } = load
    if (diff.binary) {
      body.replaceChildren(el('p', 'diff-note', 'Binary file: diff preview is not available.'))
      return
    }

    const parsed = parseUnifiedDiff(diff.patch)
    if (parsed.added > 0 || parsed.deleted > 0) {
      statSlot.replaceChildren(
        el('span', 'plus', `+${parsed.added}`),
        ' ',
        el('span', 'minus', `-${parsed.deleted}`)
      )
    }

    if (parsed.hunks.length === 0) {
      const emptyMsg =
        req.target.kind === 'unstaged' && req.target.untracked
          ? 'Empty new file.'
          : 'No text differences to display.'
      body.replaceChildren(el('p', 'diff-note', emptyMsg))
      return
    }

    const frag = document.createDocumentFragment()
    if (diff.truncated) {
      frag.append(el('div', 'diff-truncated', 'Diff truncated to keep the panel responsive.'))
    }
    const table = el('div', 'diff-table')
    for (const hunk of parsed.hunks) {
      table.append(el('div', 'diff-hunk', hunk.header))
      for (const line of hunk.lines) {
        const row = el('div', `diff-line ${line.kind}`)
        const oldNum = el('span', 'diff-ln', line.oldLine === null ? '' : String(line.oldLine))
        const newNum = el('span', 'diff-ln', line.newLine === null ? '' : String(line.newLine))
        const sign = el('span', 'diff-sign', line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' ')
        const code = el('span', 'diff-code', line.text)
        row.append(oldNum, newNum, sign, code)
        table.append(row)
      }
    }
    frag.append(table)
    body.replaceChildren(frag)
  }

  return {
    open: render,
    close,
    isOpen: () => !root.hidden && current !== null,
    activeKey: () => (current ? diffKey(current.target) : null),
    refreshIfOpen: async () => {
      if (current && !root.hidden && current.target.kind !== 'commit') {
        await render(current)
      }
    }
  }
}
