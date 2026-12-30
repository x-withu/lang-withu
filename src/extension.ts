import * as vscode from "vscode"
import { NotebookLint } from "./notebookLint"
import { renderWebview } from "./webview"
import { type Change, type Book, accept, change, decode, encode, pending } from "./book"
import { newProject, newChapter, openNotebook, editorId, exportTex, resolveRoot, findRoot, texPath } from "./project"
import { createTranslator, configure, configureApi, selectModel, setKey } from "./provider"
import { build, latexCommands, notebookColumn, registerPdfSync, showPdf } from "./workshop"
import { notebookLocation, type Navigate, type NotebookLocation } from "./synctex"
import { projectKeys, type KeyKind } from "./references"
import { exists } from "./tex"
import path from "node:path"

type Action = { type: "run" | "save" | "preview", id?: string }
type Message = Action | { type: "change", action: Change, seq: number }
  | { type: "commands", request: number }
  | { type: "keys", request: number, kind: KeyKind }
  | { type: "pdfSyncTarget", value: "lwu" | "tex" }
  | { type: "ready" | "cancel" | "provider" | "model" | "effort" | "tex" | "prompt" | "undo" | "redo" | "newChapter" }

const sessions = new Set<Session>()
const active = () => [...sessions].find(session => session.panel.active)
const describe = (e: unknown) => e instanceof Error ? e.message : String(e)

const navigate: Navigate = async (record, click) => {
  const uri = vscode.Uri.file(record.input.slice(0, -4) + ".lwu")
  // Reverse search must never import files or overwrite unsaved changes.
  if (!await exists(uri.fsPath)) return false
  const [document, tex] = await Promise.all([
    vscode.workspace.openTextDocument(uri), vscode.workspace.openTextDocument(vscode.Uri.file(record.input))
  ])
  const find = () => [...sessions].find(session => session.doc === document)
  let session = find()
  const location = notebookLocation(decode(document.getText()), tex.getText(), record, click, session?.reference)
  if (!location) return false
  if (!session) {
    await vscode.commands.executeCommand("vscode.openWith", uri, editorId,
      { viewColumn: notebookColumn(), preview: false })
    session = find()
  }
  if (!session) return false
  session.reveal(location)
  return true
}

export function activate(ctx: vscode.ExtensionContext) {
  const register = (id: string, fn: (...args: any[]) => unknown) => {
    ctx.subscriptions.push(vscode.commands.registerCommand("langWithu." + id, async (...args) => {
      try { await fn(...args) }
      catch (e) { void vscode.window.showErrorMessage(describe(e)) }
    }))
  }
  register("newProject", newProject)
  register("newChapter", newChapter)
  register("openNotebook", openNotebook)
  register("setApiKey", () => setKey(ctx))
  register("configure", () => configure(ctx))
  register("configureApi", () => configureApi(ctx))
  register("selectModel", () => selectModel(ctx))
  register("save", () => active()?.start({ type: "save" }))
  register("preview", () => active()?.start({ type: "preview" }))
  ctx.subscriptions.push(registerPdfSync(navigate))

  ctx.subscriptions.push(vscode.window.registerCustomEditorProvider(editorId, {
    async resolveCustomTextEditor(document, panel) {
      if (!document.getText().trim()) {
        const book = decode("")
        const root = await findRoot(document.uri)
        if (root) book.root = path.relative(path.dirname(document.fileName), root).split(path.sep).join("/")
        await replace(document, book)
      }
      const session = new Session(ctx, document, panel)
      sessions.add(session)
    }
  }, { webviewOptions: { retainContextWhenHidden: true }, supportsMultipleEditorsPerDocument: false }))

  // A fresh VS Code window can restore a command-line file before discovering custom editors.
  const startup = vscode.window.activeTextEditor
  if (startup && /\.lwu$/i.test(startup.document.fileName) && !startup.document.isDirty) {
    const uri = startup.document.uri
    const associations = vscode.workspace.getConfiguration("workbench").get<Record<string, string>>("editorAssociations")
    if (!associations?.["*.lwu"] || associations["*.lwu"] === editorId) {
      void vscode.commands.executeCommand("reopenActiveEditorWith", editorId).then(undefined, () =>
        vscode.commands.executeCommand("vscode.openWith", uri, editorId, { viewColumn: startup.viewColumn }))
    }
  }
}

export function deactivate() {
  for (const session of sessions) session.dispose()
}

async function replace(doc: vscode.TextDocument, book: Book) {
  const edit = new vscode.WorkspaceEdit()
  const text = doc.getText()
  const next = encode(book)
  if (next === text) return
  edit.replace(doc.uri, new vscode.Range(doc.positionAt(0), doc.positionAt(text.length)), next)
  if (!await vscode.workspace.applyEdit(edit)) throw new Error("文档已改变，请重试。")
}

class Session {
  reference?: Book
  private readonly lint: NotebookLint
  private revision = 0
  private readonly disposables: vscode.Disposable[] = []
  private writes: Promise<unknown> = Promise.resolve()
  private jobs: Promise<unknown> = Promise.resolve()
  private ack = 0
  private applying = false
  private saving = false
  private manualSave = false
  private controller?: AbortController
  private stopped = false
  private queuedPreview = false
  private ready = false
  private destination?: NotebookLocation

  constructor(private ctx: vscode.ExtensionContext, readonly doc: vscode.TextDocument, readonly panel: vscode.WebviewPanel) {
    const view = panel.webview
    this.lint = new NotebookLint(doc.uri)
    this.disposables.push(
      this.lint,
      view.onDidReceiveMessage((message: Message) => this.message(message).catch(e => this.fail(e))),
      vscode.workspace.onDidChangeTextDocument(e => {
        if (e.document === doc && e.contentChanges.length && !this.applying) this.sync()
      }),
      vscode.workspace.onDidChangeConfiguration(e => {
        const lint = e.affectsConfiguration("latex-workshop.linting") || e.affectsConfiguration("langWithu.lint") ||
          e.affectsConfiguration("latex-workshop.latex.build.fromFolder")
        if (lint || e.affectsConfiguration("langWithu")) this.sync(lint)
      }),
      vscode.workspace.onWillSaveTextDocument(e => {
        if (e.document === doc) this.manualSave = !this.saving && e.reason === vscode.TextDocumentSaveReason.Manual
      }),
      vscode.workspace.onDidSaveTextDocument(d => {
        if (d === doc && !this.saving && this.manualSave && panel.active && !this.controller) {
          this.manualSave = false
          void this.start({ type: "save" })
        }
      }),
      panel.onDidChangeViewState(() => {
        this.revealIfReady()
        if (panel.active && this.queuedPreview) {
          this.queuedPreview = false
          void this.start({ type: "preview" })
        }
      }),
      panel.onDidDispose(() => this.dispose())
    )
    renderWebview(ctx, view, "notebook")
  }

  dispose() {
    this.stopped = true
    this.controller?.abort()
    sessions.delete(this)
    this.disposables.forEach(d => d.dispose())
  }

  private post(message: object) {
    if (!this.stopped) void this.panel.webview.postMessage(message)
  }

  reveal(location: NotebookLocation) {
    this.destination = location
    this.panel.reveal(this.panel.viewColumn)
    this.revealIfReady()
  }

  private revealIfReady() {
    if (this.ready && this.panel.active && this.destination) {
      this.post({ type: "reveal", ...this.destination })
      this.destination = undefined
    }
  }

  private fail(error: unknown) {
    if (this.stopped) return
    this.post({ type: "status", error: true, text: describe(error) })
  }

  private sync(resetLint = false) {
    if (this.stopped) return
    try {
      const b = decode(this.doc.getText())
      this.reference ??= b
      const config = vscode.workspace.getConfiguration("langWithu", this.doc.uri)
      const provider = config.get<string>("provider")!
      const revision = ++this.revision
      this.post({
        type: "state", revision, book: b, ack: this.ack, provider, protocol: config.get("api.protocol"),
        pdfSyncTarget: config.get("pdfSyncTarget", "lwu"),
        model: config.get(provider + ".model") || "", effort: config.get(provider + ".reasoningEffort"),
        name: path.basename(this.doc.fileName, ".lwu"),
        isRoot: resolveRoot(this.doc.uri, b).fsPath === texPath(this.doc.uri),
        pending: b.cells.filter(c => pending(b, c)).map(c => c.id)
      })
      this.lint.schedule(b, (issues, warning) => this.post({ type: "lint", revision, issues, warning }), resetLint)
    } catch (e) { this.fail(e) }
  }

  private async message(m: Message) {
    switch (m.type) {
      case "ready": {
        this.ack = 0
        this.sync()
        this.ready = true
        this.revealIfReady()
        // Let Workshop index the project while the first cell is being edited.
        void vscode.extensions.getExtension("James-Yu.latex-workshop")?.activate().then(undefined, () => {})
        if (vscode.workspace.getConfiguration("langWithu", this.doc.uri).get("autoPreview")) {
          const root = resolveRoot(this.doc.uri, decode(this.doc.getText()))
          await showPdf(root, this.panel)
        }
        break
      }
      case "change": await this.write(b => change(b, m.action), m.seq); break
      case "pdfSyncTarget": {
        if (m.value !== "lwu" && m.value !== "tex") return
        const config = vscode.workspace.getConfiguration("langWithu")
        const workspace = config.inspect("pdfSyncTarget")?.workspaceValue !== undefined
        await config.update("pdfSyncTarget", m.value,
          workspace ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global)
        break
      }
      case "commands": {
        const root = resolveRoot(this.doc.uri, decode(this.doc.getText()))
        const commands = await latexCommands(root, this.ctx.extensionUri).catch(() => [])
        this.post({ type: "commands", request: m.request, commands })
        break
      }
      case "keys": {
        await this.writes
        const root = resolveRoot(this.doc.uri, decode(this.doc.getText()))
        const books = new Map([...sessions].map(s => [texPath(s.doc.uri), s.doc]))
        const files = new Map(vscode.workspace.textDocuments.map(d => [d.fileName, d]))
        const keys = await projectKeys(m.kind, root.fsPath, texPath(this.doc.uri), file => {
          const book = books.get(file)
          if (book) return decode(book.getText()).cells.flatMap(c => [c.source, c.target]).join("\n")
          return files.get(file)?.getText()
        })
        this.post({ type: "keys", request: m.request, keys })
        break
      }
      case "provider": await configure(this.ctx); break
      case "model": await selectModel(this.ctx); break
      case "effort": {
        const config = vscode.workspace.getConfiguration("langWithu", this.doc.uri)
        const provider = config.get<"codex" | "api">("provider")!
        const key = `${provider}.reasoningEffort` as const
        const manifest: typeof import("../package.json") = this.ctx.extension.packageJSON
        const levels = manifest.contributes.configuration.properties[`langWithu.${key}`].enum
        const selected = await vscode.window.showQuickPick(levels.map(value => ({
          value, label: value === "default" ? "服务默认" : value,
          description: value === config.get(key) ? "当前使用" : undefined
        })), { title: "选择思考强度", placeHolder: "请选择模型支持的档位，下一次翻译生效" })
        if (selected) await config.update(key, selected.value, vscode.ConfigurationTarget.Global)
        break
      }
      case "prompt": await vscode.commands.executeCommand("workbench.action.openSettings", "langWithu.prompt"); break
      case "newChapter": await newChapter(vscode.Uri.file(path.dirname(this.doc.fileName))); break
      case "tex": await vscode.window.showTextDocument(resolveRoot(this.doc.uri, decode(this.doc.getText())), { preview: false }); break
      case "undo": case "redo": await vscode.commands.executeCommand(m.type); break
      case "cancel": this.controller?.abort(); break
      case "save": case "run": case "preview": await this.start(m); break
    }
  }

  // Serialize document edits, leaving the editor responsive during a model request.
  private queue<T>(task: () => Promise<T>): Promise<T> {
    const result = this.writes.then(task)
    this.writes = result.catch(() => {})
    return result
  }

  private write(changeBook: (book: Book) => void, seq?: number) {
    return this.queue(async () => {
      const book = decode(this.doc.getText())
      changeBook(book)
      this.applying = true
      try { await replace(this.doc, book) }
      finally {
        this.applying = false
        if (seq !== undefined) this.ack = seq
        this.sync()
      }
    })
  }

  private saveSource() {
    return this.queue(async () => {
      this.saving = true
      try {
        if (this.doc.isDirty && !await this.doc.save()) throw new Error("写作本保存失败，请检查文件权限。")
        return decode(this.doc.getText())
      } finally { this.saving = false }
    })
  }

  start(action: Action) {
    this.jobs = this.jobs.then(() => this.process(action)).catch(e => this.fail(e))
    return this.jobs
  }

  private async process(action: Action) {
    if (this.stopped) return
    const controller = this.controller = new AbortController()
    const errors: string[] = []
    try {
      const book = await this.saveSource()
      const work = book.cells.filter(c => action.type === "run" ? c.id === action.id :
        action.type === "save" && pending(book, c))
      const translate = createTranslator(this.ctx, this.doc.uri, book, controller.signal)
      for (const cell of work) {
        if (controller.signal.aborted) break
        const number = book.cells.indexOf(cell) + 1
        this.post({ type: "status", text: "正在翻译第 " + number + " 格", busy: true, id: cell.id })
        try {
          const result = await translate(cell.source)
          if (controller.signal.aborted) break
          await this.write(current => {
            if (!accept(current, book, cell, result)) errors.push("第 " + number + " 格已修改，请再次保存。")
          })
        } catch (e) {
          if (!controller.signal.aborted) errors.push("第 " + number + " 格 · " + describe(e))
        }
      }
      if (this.stopped) return
      const latest = await this.saveSource()
      const hash = await exportTex(this.doc.uri, latest)
      this.reference = latest
      if (latest.exported !== hash) {
        await this.write(current => { current.exported = hash })
        await this.saveSource()
      }
      const auto = vscode.workspace.getConfiguration("langWithu", this.doc.uri).get("autoPreview")
      if ((auto || action.type === "preview") && !controller.signal.aborted && (!errors.length || hash !== book.exported)) {
        if (!this.panel.active) this.queuedPreview = true
        else {
          this.post({ type: "status", busy: true, text: "正在编译 " + path.basename(latest.root) })
          await build(resolveRoot(this.doc.uri, latest), this.panel)
        }
      }
      if (errors.length) throw new Error(errors.join(" "))
      this.post({ type: "status", text: controller.signal.aborted ? "已停止翻译" : "已保存" })
    } finally { this.controller = undefined }
  }
}
