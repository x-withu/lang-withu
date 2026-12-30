import { createHash, randomUUID } from "node:crypto"

export type Cell = {
  id: string
  source: string
  target: string
  translatedFrom?: string
  manual?: boolean
}

export type Book = {
  version: 1
  root: string
  sourceLanguage: string
  targetLanguage: string
  cells: Cell[]
  exported?: string
}

export type Field = "source" | "target"

export type Change =
  | { type: "edit", id: string, field: Field, value: string }
  | { type: "insert" | "delete" | "up" | "down", id: string }
  | { type: "settings", root: string, sourceLanguage: string, targetLanguage: string }

export function blank(): Cell {
  return { id: randomUUID(), source: "", target: "" }
}

export function newBook(root = "main.tex", sourceLanguage = "中文", targetLanguage = "English"): Book {
  return { version: 1, root, sourceLanguage, targetLanguage, cells: [blank()] }
}

export function decode(text: string): Book {
  if (!text.trim()) return { ...newBook(), cells: [{ ...blank(), id: "initial" }] }
  const book = JSON.parse(text)
  if (book?.version !== 1 || typeof book.root !== "string" ||
      !book.root.toLowerCase().endsWith(".tex") ||
      ![book.sourceLanguage, book.targetLanguage].every(v => typeof v === "string" && v.trim()) ||
      !Array.isArray(book.cells) || !book.cells.length ||
      !book.cells.every((c: Cell) => c && typeof c.id === "string" && c.id &&
        typeof c.source === "string" && typeof c.target === "string") ||
      new Set(book.cells.map((c: Cell) => c.id)).size !== book.cells.length) {
    throw new Error("无效的 .lwu 文件，请使用“重新打开编辑器 → 文本编辑器”检查 JSON。")
  }
  return book
}

export function encode(book: Book): string {
  return JSON.stringify(book, null, 2) + "\n"
}

export function digest(text: string): string {
  return createHash("sha256").update(text.replaceAll("\r\n", "\n")).digest("hex")
}

function sourceDigest(book: Book, cell: Cell): string {
  return digest(JSON.stringify([book.sourceLanguage, book.targetLanguage, cell.source]))
}

export function pending(book: Book, c: Cell): boolean {
  return Boolean(c.source.trim() || c.target.trim()) && c.translatedFrom !== sourceDigest(book, c)
}

export function render(book: Book): string {
  const tex = book.cells.map(c => c.target).filter(t => t.trim()).join("\n\n")
  return tex ? tex + "\n" : ""
}

// Match render() including empty cells and the blank line between paragraphs.
// CodeMirror uses UTF-16 offsets and counts each line break as one character.
export function chapter(book: Book, field: Field) {
  const lines: { id: string, offset: number, text: string }[] = []
  const parts: string[] = []
  for (const cell of book.cells) {
    const text = cell[field].replace(/\r\n?/g, "\n")
    if (!text.trim()) continue
    parts.push(text)
    let offset = 0
    for (const line of text.split("\n")) {
      lines.push({ id: cell.id, offset, text: line })
      offset += line.length + 1
    }
    lines.push({ id: cell.id, offset: text.length, text: "" })
  }
  const text = parts.length ? parts.join("\n\n") + "\n" : ""
  // An imported .tex can lack the final newline.
  const matches = (tex: string) => tex === text || tex === text.slice(0, -1)
  return { field, lines, text, matches }
}

export function setTarget(book: Book, c: Cell, value: string, manual = false) {
  c.target = value
  c.translatedFrom = sourceDigest(book, c)
  if (manual) c.manual = true
  else delete c.manual
}

// Only merge into the exact input and output seen when the request began.
export function accept(book: Book, before: Book, old: Cell, target: string): boolean {
  const c = book.cells.find(c => c.id === old.id)
  if (!c || sourceDigest(book, c) !== sourceDigest(before, old) ||
      c.target !== old.target || c.translatedFrom !== old.translatedFrom || c.manual !== old.manual) return false
  setTarget(book, c, target)
  return true
}

export function change(book: Book, action: Change) {
  if (action.type === "settings") {
    if (!action.root.trim().endsWith(".tex") || !action.sourceLanguage.trim() || !action.targetLanguage.trim()) {
      throw new Error("请填写主文件的相对路径和两种语言。")
    }
    book.root = action.root.trim()
    book.sourceLanguage = action.sourceLanguage.trim()
    book.targetLanguage = action.targetLanguage.trim()
    return
  }
  const i = book.cells.findIndex(c => c.id === action.id)
  if (i < 0) return
  const c = book.cells[i]
  switch (action.type) {
    case "edit":
      if (action.field === "target") setTarget(book, c, action.value, true)
      else c.source = action.value
      break
    case "insert": book.cells.splice(i + 1, 0, blank()); break
    case "delete":
      book.cells.splice(i, 1)
      if (!book.cells.length) book.cells.push(blank())
      break
    case "up": case "down": {
      const other = i + (action.type === "up" ? -1 : 1)
      if (book.cells[other]) [book.cells[other], book.cells[i]] = [book.cells[i], book.cells[other]]
    }
  }
}
