import { readFile, stat } from "node:fs/promises"
import path from "node:path"
import { blank, digest, newBook, setTarget } from "./book"

export async function exists(file: string) {
  try { await stat(file); return true }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return false; throw e }
}

export async function findMain(dir: string, workspace?: string) {
  while (true) {
    const root = path.join(dir, "main.tex")
    if (await exists(root)) return root
    if (dir === workspace || dir === path.dirname(dir)) return
    dir = path.dirname(dir)
  }
}

async function importRoot(file: string, text: string, workspace?: string) {
  const dir = path.dirname(file)
  const hint = /^[ \t]*%[ \t]*!TeX[ \t]+root[ \t]*=[ \t]*(.+?\.tex)[ \t]*$/im.exec(text)
  if (hint) return path.resolve(dir, hint[1])
  if (path.basename(file) === "main.tex" || /^[ \t]*\\(?:documentclass\b|begin\s*\{document\})/m.test(text)) {
    return file
  }
  return await findMain(dir, workspace) ?? file
}

export async function importTex(file: string, workspace?: string, sourceLanguage?: string, targetLanguage?: string) {
  const original = await readFile(file, "utf8")
  const root = await importRoot(file, original, workspace)
  const relative = path.relative(path.dirname(file), root).split(path.sep).join("/")
  const book = newBook(relative, sourceLanguage, targetLanguage)
  // Keep extra blank lines in the preceding paragraph instead of creating empty cells.
  book.cells = original.replace(/\r\n/g, "\n").replace(/\n$/, "").split(/\n\n(?=[ \t]*\S)/).map(text => {
    const c = { ...blank(), source: text }
    setTarget(book, c, text, true)
    return c
  })
  book.exported = digest(original)
  return book
}
