import { readFile } from "node:fs/promises"
import path from "node:path"

export type KeyKind = "ref" | "cite"

// Follow the paper's own inputs. Workshop's active root can belong to a
// different paper when the focused editor is a notebook.
export async function projectKeys(kind: KeyKind, root: string, chapter: string,
  openText: (file: string) => string | undefined) {
  const base = path.dirname(root)
  const visited = new Set<string>()
  const keys = new Set<string>()

  async function visit(file: string): Promise<boolean> {
    if (visited.has(file)) return true
    const text = openText(file) ?? await readFile(file, "utf8").catch(() => undefined)
    if (text === undefined) return false
    visited.add(file)
    if (/\.bib$/i.test(file)) {
      for (const [, type, key] of text.matchAll(/^[ \t\uFEFF]*@([a-z]+)\s*[{(]\s*([^\s,{}()]+)\s*,/gim)) {
        if (!/^(?:comment|string|preamble)$/i.test(type)) keys.add(key)
      }
      return true
    }

    // Remove TeX line breaks and escaped percent signs before stripping comments.
    const tex = text.replace(/\\\\|\\%|%[^\r\n]*/g, " ")
    const commands = /\\(label|bibitem|input|include|subfile|bibliography|addbibresource)\s*(?:\[[^\]]*\]\s*)?\{([^{}\\]*)\}/g
    for (const [, name, value] of tex.matchAll(commands)) {
      const arg = value.trim()
      if (!arg || arg.includes("#")) continue
      if (name === "label" || name === "bibitem") {
        if (name === (kind === "ref" ? "label" : "bibitem")) keys.add(arg)
        continue
      }
      const bib = name === "bibliography" || name === "addbibresource"
      if (bib && kind !== "cite") continue
      const ext = bib ? ".bib" : ".tex"
      for (const part of name === "bibliography" ? arg.split(",") : [arg]) {
        const target = part.trim()
        if (!target) continue
        const relative = target.toLowerCase().endsWith(ext) ? target : target + ext
        if (!await visit(path.resolve(base, relative)) && path.dirname(file) !== base) {
          await visit(path.resolve(path.dirname(file), relative))
        }
      }
    }
    return true
  }

  await visit(root)
  await visit(chapter)
  return [...keys]
}
