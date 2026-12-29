import * as vscode from "vscode"
import path from "node:path"
import { readFile } from "node:fs/promises"
import type { Book } from "./book"
import { chapter, check, texIssues, type Field, type Issue, type TexSnapshot } from "./lint"
import { texPath } from "./project"
import { exists } from "./tex"

type Column = {
  timer?: NodeJS.Timeout
  controller?: AbortController
  input?: ReturnType<typeof chapter>
  issues: Issue[]
  warning?: string
}

function cancel(column: Column) {
  clearTimeout(column.timer)
  column.controller?.abort()
}

async function checkOptions(tex: vscode.Uri, root: string) {
  const config = vscode.workspace.getConfiguration("latex-workshop", tex)
  const dir = path.dirname(tex.fsPath)
  const workspace = vscode.workspace.getWorkspaceFolder(tex)?.uri.fsPath
  const from = config.get<string>("latex.build.fromFolder")
  const cwd = from ? path.resolve(workspace ?? dir, from) : dir
  const command = config.get("linting.chktex.exec.path", "chktex")
  const args = config.get<string[]>("linting.chktex.exec.args", ["-wall", "-n22", "-n30", "-e16"]).filter(Boolean)
  if (!args.some(arg => arg.startsWith("-l") || arg.startsWith("--localrc"))) {
    const rootDir = path.dirname(path.resolve(dir, root))
    for (const folder of new Set([rootDir, workspace])) {
      if (!folder) continue
      const rc = path.join(folder, ".chktexrc")
      if (await exists(rc)) { args.push("-l", rc); break }
    }
  }
  return { cwd, command, args }
}

export class NotebookLint {
  private readonly tex: vscode.Uri
  private readonly disposables: vscode.Disposable[]
  private book?: Book
  private publish?: (issues: Issue[], warning?: string) => void
  private readonly columns: Record<Field, Column> = { source: { issues: [] }, target: { issues: [] } }
  private snapshot?: TexSnapshot
  private request = 0

  constructor(private uri: vscode.Uri) {
    this.tex = vscode.Uri.file(texPath(uri))
    const matches = (file: vscode.Uri) => file.fsPath === this.tex.fsPath
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(path.dirname(this.tex.fsPath), "*.tex"))
    const changed = (file: vscode.Uri) => { if (matches(file)) void this.refresh(false) }
    this.disposables = [
      watcher, watcher.onDidChange(changed), watcher.onDidCreate(changed), watcher.onDidDelete(changed),
      vscode.workspace.onDidChangeTextDocument(e => { if (e.contentChanges.length) changed(e.document.uri) }),
      vscode.languages.onDidChangeDiagnostics(e => { if (e.uris.some(matches)) void this.refresh(true) })
    ]
    void this.refresh(true)
  }

  dispose() {
    this.request++
    this.disposables.forEach(d => d.dispose())
    Object.values(this.columns).forEach(cancel)
  }

  // Capture the text when diagnostics arrive. A save can change .tex long before
  // the next build, so never attach old diagnostics to freshly exported text.
  private async refresh(newDiagnostics: boolean) {
    const request = ++this.request
    const diagnostics = newDiagnostics ? vscode.languages.getDiagnostics(this.tex) : this.snapshot?.diagnostics
    if (diagnostics?.length) {
      const open = vscode.workspace.textDocuments.find(d => d.fileName === this.tex.fsPath && d.isDirty)
      const content = open?.getText() ?? await readFile(this.tex.fsPath, "utf8").catch(() => undefined)
      if (request !== this.request) return
      const text = content?.replace(/\r\n?/g, "\n")
      if (!newDiagnostics && this.snapshot?.text === text) return
      this.snapshot = newDiagnostics && text !== undefined ? { text, diagnostics } : undefined
    } else {
      this.snapshot = undefined
    }
    this.send()
  }

  private send() {
    const { source, target } = this.columns
    // Workshop prefixes ChkTeX messages with the rule number. Use the local
    // result when available so the same warning never appears twice.
    const external = target.input ? texIssues(target.input, this.snapshot)
      .filter(issue => issue.source !== "ChkTeX" || target.warning) : []
    this.publish?.([...source.issues, ...target.issues, ...external], source.warning || target.warning)
  }

  schedule(book: Book, publish: (issues: Issue[], warning?: string) => void, reset = false) {
    this.publish = publish
    const previous = this.book
    const enabled = vscode.workspace.getConfiguration("langWithu", this.uri).get("lint.enabled", true)
    this.book = enabled ? book : undefined
    const delay = vscode.workspace.getConfiguration("latex-workshop", this.tex).get("linting.delay", 500)
    for (const field of ["source", "target"] as const) {
      if (enabled && !reset && previous?.root === book.root && previous.cells.length === book.cells.length &&
          previous.cells.every((c, i) => c.id === book.cells[i].id && c[field] === book.cells[i][field])) continue
      cancel(this.columns[field])
      const column: Column = { issues: [] }
      this.columns[field] = column
      if (!enabled) continue
      column.timer = setTimeout(() => this.run(book, field), delay)
    }
    this.send()
  }

  private async run(book: Book, field: Field) {
    const column = this.columns[field]
    const input = column.input = chapter(book, field)
    if (!input.text) return
    const controller = column.controller = new AbortController()
    try {
      const options = await checkOptions(this.tex, book.root)
      if (controller.signal.aborted) return
      column.issues = await check(input, options, controller.signal)
    } catch (error) {
      column.warning = (error as NodeJS.ErrnoException).code === "ENOENT"
        ? "找不到 ChkTeX，请安装或配置 latex-workshop.linting.chktex.exec.path" : "ChkTeX 检查失败"
    }
    if (!controller.signal.aborted) this.send()
  }
}
