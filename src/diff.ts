// Pure unified-diff parser shared by the diff viewer panel and unit tests.

export type DiffLineKind = 'ctx' | 'add' | 'del' | 'meta'

export interface DiffLine {
  kind: DiffLineKind
  oldLine: number | null
  newLine: number | null
  text: string
}

export interface DiffHunk {
  header: string
  oldStart: number
  newStart: number
  lines: DiffLine[]
}

export interface ParsedDiff {
  hunks: DiffHunk[]
  added: number
  deleted: number
}

const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/

/** Parses standard unified diff output into structured hunks with old/new line numbers. */
export function parseUnifiedDiff(patch: string): ParsedDiff {
  const hunks: DiffHunk[] = []
  let current: DiffHunk | null = null
  let oldLine = 0
  let newLine = 0
  let added = 0
  let deleted = 0

  if (!patch) return { hunks, added, deleted }

  const rawLines = patch.split(/\r?\n/)
  // Drop trailing empty line from final newline so we don't emit a bogus blank context line.
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') rawLines.pop()

  for (const line of rawLines) {
    const match = HUNK_HEADER.exec(line)
    if (match) {
      oldLine = Number(match[1])
      newLine = Number(match[2])
      current = { header: line, oldStart: oldLine, newStart: newLine, lines: [] }
      hunks.push(current)
      continue
    }
    if (!current) continue
    if (line.startsWith('+')) {
      current.lines.push({ kind: 'add', oldLine: null, newLine: newLine++, text: line.slice(1) })
      added++
    } else if (line.startsWith('-')) {
      current.lines.push({ kind: 'del', oldLine: oldLine++, newLine: null, text: line.slice(1) })
      deleted++
    } else if (line.startsWith(' ')) {
      current.lines.push({ kind: 'ctx', oldLine: oldLine++, newLine: newLine++, text: line.slice(1) })
    } else if (line.startsWith('\\')) {
      current.lines.push({ kind: 'meta', oldLine: null, newLine: null, text: line })
    }
  }

  return { hunks, added, deleted }
}
