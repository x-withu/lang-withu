import * as vscode from "vscode"
import path from "node:path"
import { exists } from "./tex"
import { editorId } from "./project"
import { commandList } from "./completion"
import { routeSyncTeX, type Navigate } from "./synctex"

const viewer = "latex-workshop-pdf-hook"

function pdfTab(tab: vscode.Tab) {
  const input = tab.input
  return input instanceof vscode.TabInputCustom && input.viewType === viewer ||
    input instanceof vscode.TabInputWebview && input.viewType === "latex-workshop-pdf"
}

export function notebookColumn() {
  const groups = vscode.window.tabGroups.all
  const notebook = groups.find(g => g.activeTab?.input instanceof vscode.TabInputCustom &&
    g.activeTab.input.viewType === editorId)
  return notebook?.viewColumn ?? groups.find(g => g.activeTab && !pdfTab(g.activeTab))?.viewColumn ??
    vscode.ViewColumn.Beside
}

export function registerPdfSync(navigate: Navigate) {
  let hook: vscode.Disposable | undefined
  let disposed = false
  const enabled = () => !disposed && vscode.workspace.getConfiguration("langWithu").get("pdfSyncTarget", "lwu") === "lwu" &&
    vscode.window.tabGroups.all.some(g => g.tabs.some(pdfTab))
  const refresh = async () => {
    if (!enabled()) {
      hook?.dispose()
      hook = undefined
      return
    }
    if (hook) return
    const workshop = vscode.extensions.getExtension("James-Yu.latex-workshop")
    if (!workshop) return
    await workshop.activate()
    if (hook || !enabled()) return
    // Use only the module already loaded by Workshop in this extension host.
    // An incompatible version or a separate host keeps native SyncTeX.
    const file = path.join(workshop.extensionPath, "out/src/locate/synctex.js")
    hook = routeSyncTeX(require.cache[file]?.exports?.synctex, navigate)
  }
  const update = () => void refresh().catch(error => console.warn("Lang WithU: PDF SyncTeX", error))
  update()
  return vscode.Disposable.from(
    vscode.window.tabGroups.onDidChangeTabs(e => { if (e.opened.some(pdfTab) || e.closed.some(pdfTab)) update() }),
    vscode.workspace.onDidChangeConfiguration(e => { if (e.affectsConfiguration("langWithu.pdfSyncTarget")) update() }),
    new vscode.Disposable(() => { disposed = true; hook?.dispose() })
  )
}

export async function latexCommands(root: vscode.Uri, extension: vscode.Uri) {
  const workshop = vscode.extensions.getExtension("James-Yu.latex-workshop")
  if (!workshop) return []
  await workshop.activate()
  // Workshop only registers for file documents. The position just after an
  // existing backslash requests the full command list without editing the file.
  let doc = await vscode.workspace.openTextDocument(root).then(d => d, () => undefined)
  let offset = doc?.getText().search(/(?<!\\)\\[a-zA-Z]/) ?? -1
  if (!doc || offset < 0) {
    // A brand-new paper may still be empty or have no exported TeX.
    doc = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(extension, "examples/paper/main.tex"))
    offset = doc.getText().indexOf("\\")
  }
  const result = await vscode.commands.executeCommand<vscode.CompletionList>(
    "vscode.executeCompletionItemProvider", doc.uri, doc.positionAt(offset + 1), "\\")
  return commandList(result?.items ?? [])
}

function pdfUri(root: vscode.Uri) {
  const config = vscode.workspace.getConfiguration("latex-workshop", root)
  const { dir, name } = path.parse(root.fsPath)
  const outDir = (config.get<string>("latex.outDir") || "./")
    .replaceAll("%DIR%", dir).replaceAll("%DIR_W32%", dir)
    .replaceAll("%DOCFILE%", name)
    .replaceAll("%WORKSPACE_FOLDER%", vscode.workspace.getWorkspaceFolder(root)?.uri.fsPath || dir)
  return vscode.Uri.file(path.resolve(dir, outDir, (config.get("latex.jobname") || name) + ".pdf"))
}

export async function showPdf(root: vscode.Uri, panel: vscode.WebviewPanel, required = false) {
  const pdf = pdfUri(root)
  if (!await exists(pdf.fsPath)) {
    if (required) throw new Error("未生成 " + pdf.fsPath + "，请检查 LaTeX Workshop 编译日志。")
    return
  }
  if (!panel.active) return
  for (const group of vscode.window.tabGroups.all) {
    const current = group.activeTab?.input
    if (current instanceof vscode.TabInputCustom && current.uri.fsPath === pdf.fsPath) return
  }
  await vscode.commands.executeCommand("vscode.openWith", pdf, viewer,
    { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true, preview: false })
}

let lastBuild: Promise<void> = Promise.resolve()

export function build(root: vscode.Uri, panel: vscode.WebviewPanel) {
  // LaTeX Workshop keeps a single active root for the whole VS Code window.
  const job = lastBuild.then(() => compile(root, panel))
  lastBuild = job.catch(() => {})
  return job
}

async function compile(root: vscode.Uri, panel: vscode.WebviewPanel) {
  if (!await exists(root.fsPath)) throw new Error("找不到主文件 " + root.fsPath + "，请在写作本设置里修改。")
  const extension = vscode.extensions.getExtension("James-Yu.latex-workshop")
  if (!extension) throw new Error("请在当前环境安装 LaTeX Workshop。")
  await extension.activate()
  if (!panel.active) return
  const column = panel.viewColumn
  const hadTab = vscode.window.tabGroups.activeTabGroup.tabs.some(t =>
    t.input instanceof vscode.TabInputText && t.input.uri.fsPath === root.fsPath)
  // Workshop resolves the root from the focused TextEditor, which is absent in a webview.
  const editor = await vscode.window.showTextDocument(root, { viewColumn: column, preview: false })
  const opened = vscode.window.tabGroups.activeTabGroup.activeTab
  try {
    if (editor.document.uri.fsPath !== vscode.window.activeTextEditor?.document.uri.fsPath) {
      throw new Error("主文件失去焦点，请重新编译。")
    }
    const building = vscode.commands.executeCommand("latex-workshop.build")
    // Workshop reads the active editor on command dispatch, before the first I/O.
    await new Promise(resolve => setImmediate(resolve))
    if (vscode.window.activeTextEditor === editor) panel.reveal(column, false)
    await building
  } finally {
    if (vscode.window.activeTextEditor === editor) panel.reveal(column, false)
    if (!hadTab && opened && !opened.isDirty && opened.input instanceof vscode.TabInputText &&
        opened.input.uri.fsPath === root.fsPath && !opened.isActive) await vscode.window.tabGroups.close(opened, true)
  }
  await showPdf(root, panel, true)
}
