import { readFile, writeFile, stat, mkdir, rename, unlink, lstat } from "node:fs/promises"
import { randomUUID } from "node:crypto"
import path from "node:path"
import * as vscode from "vscode"
import { type Book, blank, digest, encode, newBook, render, setTarget } from "./book"

export const editorId = "langWithu.notebook"
export const texPath = (uri: vscode.Uri) => uri.fsPath.replace(/\.lwu$/i, ".tex")
const slash = (s: string) => s.split(path.sep).join("/")

export async function exists(file: string) {
  try { await stat(file); return true }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return false; throw e }
}

export function resolveRoot(uri: vscode.Uri, book: Book) {
  const file = path.resolve(path.dirname(uri.fsPath), book.root)
  if (file === texPath(uri)) throw new Error("章节文件与主文件同名。请在章节设置里指定独立的主文件。")
  return vscode.Uri.file(file)
}

export async function findRoot(notebook: vscode.Uri) {
  let dir = path.dirname(notebook.fsPath)
  const workspace = vscode.workspace.getWorkspaceFolder(notebook)?.uri.fsPath
  while (true) {
    const root = path.join(dir, "main.tex")
    if (root !== texPath(notebook) && await exists(root)) return root
    if (dir === workspace || dir === path.dirname(dir)) break
    dir = path.dirname(dir)
  }
}

function chapter(uri: vscode.Uri, root: string) {
  const config = vscode.workspace.getConfiguration("langWithu", uri)
  return newBook(slash(path.relative(path.dirname(uri.fsPath), root)),
    config.get("sourceLanguage"), config.get("targetLanguage"))
}

async function createChapter(uri: vscode.Uri, book: Book) {
  const tex = render(book)
  if (await exists(uri.fsPath) || await exists(texPath(uri))) {
    throw new Error("同名 .lwu 或 .tex 已存在。请选择其他章节名，或右击已有的 .tex 打开写作本。")
  }
  book.exported = digest(tex)
  await writeFile(uri.fsPath, encode(book), { flag: "wx" })
  await writeFile(texPath(uri), tex, { flag: "wx" })
}

export async function newProject() {
  const parent = (await vscode.window.showOpenDialog({
    title: "选择论文工程的存放目录", canSelectFolders: true, canSelectFiles: false,
    canSelectMany: false, openLabel: "在这里新建工程"
  }))?.[0]
  if (!parent) return
  const name = (await vscode.window.showInputBox({
    title: "新建论文工程", value: "paper", prompt: "新文件夹名称",
    validateInput: s => !s.trim() || /[\\/]/.test(s) || /^\.{1,2}$/.test(s.trim()) ? "请填写一个文件夹名" : null
  }))?.trim()
  if (!name) return
  const dir = path.join(parent.fsPath, name)
  const root = path.join(dir, "main.tex")
  const uri = vscode.Uri.file(path.join(dir, "sections", "introduction.lwu"))
  if (await exists(dir)) throw new Error("该目录已存在，请选择新目录。")
  await mkdir(dir)
  await mkdir(path.dirname(uri.fsPath))
  const book = chapter(uri, root)
  if (book.sourceLanguage === "中文" && book.targetLanguage === "English") {
    book.cells[0].source = "\\section{引言}"
    setTarget(book, book.cells[0], "\\section{Introduction}")
    book.cells.push(blank())
  }
  await createChapter(uri, book)
  await writeFile(root, [
    "\\documentclass[11pt]{article}", "\\usepackage[T1]{fontenc}", "\\usepackage{amsmath,amssymb}",
    "\\usepackage{graphicx}", "\\usepackage{hyperref}", "", "\\begin{document}",
    "\\input{sections/introduction}", "\\end{document}", ""
  ].join("\n"), { flag: "wx" })
  await vscode.commands.executeCommand("vscode.openWith", uri, editorId, { preview: false })
}

async function chooseRoot(uri: vscode.Uri) {
  return await findRoot(uri) ?? (await vscode.window.showOpenDialog({
    defaultUri: vscode.Uri.file(path.dirname(uri.fsPath)), canSelectMany: false,
    filters: { LaTeX: ["tex"] }, title: "选择编译整篇论文的主文件", openLabel: "选择主文件"
  }))?.[0]?.fsPath
}

export async function newChapter(dir?: vscode.Uri) {
  const base = dir ?? vscode.workspace.workspaceFolders?.[0]?.uri
  const location = await vscode.window.showSaveDialog({
    title: "新建章节", defaultUri: base && vscode.Uri.joinPath(base, "section.lwu"),
    filters: { "Lang WithU": ["lwu"] }, saveLabel: "新建章节"
  })
  if (!location) return
  const uri = location.fsPath.endsWith(".lwu") ? location : vscode.Uri.file(location.fsPath + ".lwu")
  const root = await chooseRoot(uri)
  if (!root) return
  if (root === texPath(uri)) throw new Error("请为章节另取一个文件名，主文件需单独保留。")
  await createChapter(uri, chapter(uri, root))
  const input = "\\input{" + slash(path.relative(path.dirname(root), texPath(uri))).slice(0, -4) + "}"
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(root))
  const text = doc.getText()
  const index = text.lastIndexOf("\\end{document}")
  if (!text.includes(input) && !text.includes(input.slice(0, -1) + ".tex}")) {
    const add = "插入主文件"
    const copy = "复制命令"
    const choice = await vscode.window.showInformationMessage(
      "新章节引用  " + input, { modal: true }, ...((index >= 0 && !doc.isDirty) ? [add, copy] : [copy]))
    if (choice === add && doc.getText() === text && !doc.isDirty) {
      const edit = new vscode.WorkspaceEdit()
      edit.insert(doc.uri, doc.positionAt(index), input + "\n")
      if (!await vscode.workspace.applyEdit(edit) || !await doc.save()) throw new Error("请手动插入 " + input)
    } else if (choice === copy) await vscode.env.clipboard.writeText(input)
  }
  await vscode.commands.executeCommand("vscode.openWith", uri, editorId, { preview: false })
}

export async function openNotebook(file?: vscode.Uri) {
  const tex = file ?? vscode.window.activeTextEditor?.document.uri
  if (!tex || !/\.tex$/i.test(tex.fsPath)) return
  const uri = vscode.Uri.file(tex.fsPath.slice(0, -4) + ".lwu")
  if (!await exists(uri.fsPath)) {
    const root = await chooseRoot(uri)
    if (!root || root === tex.fsPath) throw new Error("请选择由主文件引用的章节 TeX。")
    const original = await readFile(tex.fsPath, "utf8")
    const book = chapter(uri, root)
    // Keep the original chapter unchanged until the first edit.
    book.cells = original.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n\n").map(text => {
      const c = { ...blank(), source: text }
      setTarget(book, c, text, true)
      return c
    })
    book.exported = digest(original)
    await writeFile(uri.fsPath, encode(book), { flag: "wx" })
  }
  await vscode.commands.executeCommand("vscode.openWith", uri, editorId, { preview: false })
}

// Only replace a file whose last exported contents we can identify.
export async function exportTex(uri: vscode.Uri, book: Book) {
  resolveRoot(uri, book)
  const file = texPath(uri)
  if (vscode.workspace.textDocuments.some(d => d.fileName === file && d.isDirty)) {
    throw new Error("对应的 .tex 有未保存修改，请先处理该文件。")
  }
  const tex = render(book)
  const hash = digest(tex)
  if (!await exists(file)) {
    await writeFile(file, tex, { flag: "wx" })
    return hash
  }
  if (!(await lstat(file)).isFile()) throw new Error("导出路径应为普通 TeX 文件。")
  const current = digest(await readFile(file, "utf8"))
  if (current === hash) return hash
  if (current !== book.exported) {
    throw new Error(path.basename(file) + " 已在外部改动。请先将它移走或备份并重命名，再按 Ctrl+S 导出。")
  }
  const temporary = file + "." + randomUUID() + ".tmp"
  try {
    await writeFile(temporary, tex, { flag: "wx", mode: (await stat(file)).mode })
    await rename(temporary, file)
  } finally {
    await unlink(temporary).catch(() => {})
  }
  return hash
}
