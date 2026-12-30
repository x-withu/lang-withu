import type { Uri } from "vscode"
import { chapter, type Book } from "./book"

type Click = { type: string, textBeforeSelection: string, textAfterSelection: string }
type RecordToTeX = { input: string, line: number, column: number }
type ReverseSync = (data: Click, pdf: Uri) => Promise<void>
type SyncTeX = {
  toTeX: ReverseSync
  components: {
    computeToTeX(data: Click, pdf: Uri): Promise<RecordToTeX | undefined>
    openTeX(file: string, line: number, column: number, before: string, after: string): Promise<void>
  }
}

export type NotebookLocation = { id: string, offset: number }
export type Navigate = (record: RecordToTeX, click: Click) => Promise<boolean>

export function notebookLocation(book: Book, tex: string, record: RecordToTeX, click: Click,
  previous?: Book): NotebookLocation | undefined {
  const text = tex.replace(/\r\n?/g, "\n")
  const current = chapter(book, "target")
  if (current.matches(text)) return locate(current, record, click)
  // Until the next export the PDF may refer to the book as opened or last
  // exported. Follow the stable cell ID through edits, insertions and moves.
  if (!previous) return
  const saved = chapter(previous, "target")
  if (!saved.matches(text)) return
  const location = locate(saved, record, click)
  if (!location) return
  const cell = book.cells.find(c => c.id === location.id)
  if (!cell) return
  const original = previous.cells.find(c => c.id === location.id)!
  return original.target === cell.target ? location : { id: cell.id, offset: 0 }
}

function locate(target: ReturnType<typeof chapter>, { line, column }: RecordToTeX, click: Click) {
  const row = line - 1
  const hit = target.lines[row]
  if (!hit) return
  if (column > 0) return { id: hit.id, offset: hit.offset + Math.min(column, hit.text.length) }

  // SyncTeX usually supplies only a line. Match the PDF text on either side
  // of the click, allowing for a line break or TeX markup on one side.
  const left = click.textBeforeSelection.slice(-32)
  const right = click.textAfterSelection.slice(0, 32)
  let best = { id: hit.id, offset: hit.offset }
  const minimum = Math.min(5, left.length + right.length)
  if (!minimum) return best
  let score = 0
  for (const index of [row, row - 1, row + 1]) {
    const candidate = target.lines[index]
    if (!candidate) continue
    const { id, offset, text } = candidate
    for (let pos = 0; pos <= text.length; pos++) {
      let before = 0, after = 0
      while (before < left.length && left.at(-before - 1) === text[pos - before - 1]) before++
      while (after < right.length && right[after] === text[pos + after]) after++
      const matched = before + after
      if (matched > score && matched >= minimum) {
        best = { id, offset: offset + pos }
        score = matched
      }
    }
  }
  return best
}

// Workshop exposes no reverse-search event. Wrap only its live reverse handler,
// leaving forward sync, ordinary TeX opens and the installed files untouched.
export function routeSyncTeX(sync: SyncTeX | undefined, navigate: Navigate) {
  if (typeof sync?.toTeX !== "function" || typeof sync.components?.computeToTeX !== "function" ||
      typeof sync.components.openTeX !== "function") return
  const original = sync.toTeX
  const routed: ReverseSync = async (click, pdf) => {
    if (click.type !== "reverse_synctex") return original.call(sync, click, pdf)
    try {
      const record = await sync.components.computeToTeX(click, pdf)
      if (!record) return
      if (sync.toTeX === routed && /\.tex$/i.test(record.input) && await navigate(record, click)) return
      return sync.components.openTeX(record.input, record.line, record.column,
        click.textBeforeSelection, click.textAfterSelection)
    } catch {
      return original.call(sync, click, pdf)
    }
  }
  sync.toTeX = routed
  return { dispose() { if (sync.toTeX === routed) sync.toTeX = original } }
}
