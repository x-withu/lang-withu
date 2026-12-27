import { execFile } from "node:child_process"
import type { Diagnostic } from "@codemirror/lint"
import type * as vscode from "vscode"
import type { Book } from "./book"

export type Field = "source" | "target"
export type Issue = Pick<Diagnostic, "from" | "to" | "severity" | "message" | "source"> & {
  id: string, field: Field
}

// Match render() including empty cells and the blank line between paragraphs.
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
  return { field, lines, text: parts.length ? parts.join("\n\n") + "\n" : "" }
}

type Chapter = ReturnType<typeof chapter>

export function parseLint(input: Chapter, output: string) {
  const issues: Issue[] = []
  for (const row of output.split(/\r?\n/)) {
    const match = /^(\d+):(\d+):(\d+):([^:]+):(\d+):(.+)$/.exec(row)
    if (!match) continue
    const [, number, column, length, kind, code, message] = match
    const line = input.lines[Number(number) - 1]
    if (!line) continue
    // ChkTeX reports one-based UTF-8 bytes. CodeMirror uses UTF-16 offsets.
    const bytes = Buffer.from(line.text)
    let start = Math.max(0, Number(column) - 1)
    let end = start + Number(length)
    while ((bytes[start] & 0xc0) === 0x80) start--
    while ((bytes[end] & 0xc0) === 0x80) end++
    const from = line.offset + bytes.toString("utf8", 0, start).length
    const to = from + bytes.toString("utf8", start, end).length
    issues.push({ id: line.id, field: input.field, from, to, source: "ChkTeX " + code, message,
      severity: kind === "Error" ? "error" : kind === "Warning" ? "warning" : "info" })
  }
  return issues
}

export type CheckOptions = { cwd: string, command: string, args: string[] }

export function check(input: Chapter, options: CheckOptions, signal: AbortSignal): Promise<Issue[]> {
  if (!input.text) return Promise.resolve([])
  return new Promise((resolve, reject) => {
    // Read only this in-memory chapter, without following \input or expanding tab stops.
    const args = [...options.args, "-q", "-I0", "-S", "TabSize=1", "-f", "%l:%c:%d:%k:%n:%m\n"]
    const child = execFile(options.command, args, { cwd: options.cwd, signal, timeout: 10000, windowsHide: true },
      (error, stdout) => {
        const issues = parseLint(input, stdout)
        // ChkTeX also exits nonzero for ordinary findings.
        if (error && (!issues.length || typeof error.code !== "number")) reject(error)
        else resolve(issues)
      })
    child.stdin?.on("error", error => {
      if ((error as NodeJS.ErrnoException).code !== "EPIPE") reject(error)
    }).end(input.text)
  })
}

type Position = Pick<vscode.Position, "line" | "character">
type TexDiagnostic = Pick<vscode.Diagnostic, "message" | "severity" | "source"> & {
  range: { start: Position, end: Position }
}
export type TexSnapshot = { text: string, diagnostics: readonly TexDiagnostic[] }

export function texIssues(target: Chapter, snapshot?: TexSnapshot): Issue[] {
  if (!snapshot || !target.text) return []
  // A chapter imported from an existing .tex can lack the final newline.
  if (snapshot.text !== target.text && snapshot.text !== target.text.slice(0, -1)) return []
  const issues: Issue[] = []
  for (const { range, message, severity, source } of snapshot.diagnostics) {
    const line = target.lines[range.start.line]
    if (!line || range.start.character > line.text.length) continue
    const last = target.lines[range.end.line]
    const to = last?.id === line.id ? last.offset + Math.min(range.end.character, last.text.length)
      : line.offset + line.text.length
    issues.push({ id: line.id, field: "target", message, source: source || "TeX",
      from: line.offset + range.start.character, to,
      severity: (["error", "warning", "info", "hint"] as const)[severity] })
  }
  return issues
}
