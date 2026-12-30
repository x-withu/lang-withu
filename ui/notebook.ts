import { diagnosticCount, setDiagnostics } from "@codemirror/lint"
import { activateHover, closeHoverTooltips, EditorView, keymap, placeholder, drawSelection } from "@codemirror/view"
import { Annotation, Transaction } from "@codemirror/state"
import { defaultKeymap, history, undo, redo, indentWithTab, selectAll } from "@codemirror/commands"
import { bracketMatching, StreamLanguage, syntaxHighlighting, HighlightStyle } from "@codemirror/language"
import { stex } from "@codemirror/legacy-modes/mode/stex"
import { tags } from "@lezer/highlight"
import {
  createElement, type IconNode, ArrowDown, ArrowUp, Check, ChevronDown, ChevronRight, CircleAlert,
  Brain, CornerDownRight, Cpu, FilePlus2, FileText, FoldVertical, Languages, LoaderCircle, PanelsTopLeft, Play, Plus,
  Save, Settings2, Square, Trash2, UnfoldVertical, X
} from "lucide"
import type { Book, Cell, Change, Field } from "../src/book"
import type { Issue } from "../src/lint"
import { notebookCompletion, type CompletionReply } from "./completion"
import "./notebook.css"

type ViewState = { cell?: string, field?: Field, folded?: boolean }
declare function acquireVsCodeApi(): {
  postMessage(message: unknown): void
  setState(state: ViewState): void
  getState(): ViewState | undefined
}

type State = {
  type: "state", revision: number, book: Book, name: string, isRoot: boolean, provider: string, protocol: "chat" | "responses" | "messages",
  model: string, effort: string, pending: string[], ack: number, pdfSyncTarget: "lwu" | "tex"
}
type Reveal = { type: "reveal", id: string, offset: number }
type Status = { type: "status", text: string, id?: string, busy?: boolean, error?: boolean }
const api = acquireVsCodeApi()
const post = (type: string, fields = {}) => api.postMessage({ type, ...fields })
const completion = notebookCompletion((request, kind) => post(kind ? "keys" : "commands", { request, kind }))
const icon = (node: IconNode) => createElement(node, { "aria-hidden": "true", width: 15, height: 15, "stroke-width": 1.8 })

function element<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = "") {
  const el = document.createElement(tag)
  el.className = cls
  if (text) el.textContent = text
  return el
}

function button(symbol: IconNode, title: string, click: () => void, label = "", cls = "") {
  const el = element("button", cls)
  el.type = "button"
  el.title = title
  el.setAttribute("aria-label", title)
  el.append(icon(symbol))
  if (label) el.append(element("span", "", label))
  el.addEventListener("click", click)
  return el
}

let state: State | undefined
let status: Status = { type: "status", text: "" }
let seq = 0
let focusAfter: string | undefined
const rows = new Map<string, CellView>()
const sendChange = (action: Change) => {
  post("change", { action, seq: ++seq })
  if (status.error || !status.busy) updateStatus({ type: "status", text: "" })
}

const header = element("header")
const toolbar = element("div", "toolbar")
const root = button(FileText, "打开主文件", () => post("tex"), "main.tex", "root")
const file = element("strong", "filename")
const service = button(Languages, "配置翻译服务", () => post("provider"), "Codex", "provider")
service.append(icon(ChevronDown))
const model = button(Cpu, "选择翻译模型", () => post("model"), "默认模型", "model")
model.append(icon(ChevronDown))
const effort = button(Brain, "选择思考强度", () => post("effort"), "默认", "optional")
const gear = button(Settings2, "写作本设置", () => toggleSettings())
const preview = button(PanelsTopLeft, "编译并在右侧预览 PDF", () => post("preview"), "PDF", "optional")
const save = button(Save, "翻译改动并保存 (Ctrl+S)", () => post("save"), "翻译并保存", "primary")
const cancel = button(Square, "停止翻译", () => post("cancel"), "停止", "stop")
cancel.hidden = true
toolbar.append(root, icon(ChevronRight), file, element("div", "space"), service, model, effort, gear, preview, save, cancel)
const settings = element("form", "settings")
settings.hidden = true
function setting(label: string) {
  const wrap = element("label", "", label)
  const input = element("input")
  input.required = true
  wrap.append(input)
  settings.append(wrap)
  return input
}
const rootInput = setting("主文件相对路径")
const sourceInput = setting("原文语言")
const targetInput = setting("译文语言")
const syncLabel = element("label", "", "PDF 跳转到")
const syncTarget = element("select")
syncTarget.add(new Option(".lwu", "lwu"))
syncTarget.add(new Option(".tex", "tex"))
syncLabel.append(syncTarget)
settings.append(syncLabel)
const apply = button(Check, "应用写作本设置", () => {}, "应用", "primary")
apply.type = "submit"
settings.append(apply, button(X, "关闭设置", () => toggleSettings()))
settings.addEventListener("submit", e => {
  e.preventDefault()
  if (!state) return
  const { book } = state
  if (rootInput.value !== book.root || sourceInput.value !== book.sourceLanguage || targetInput.value !== book.targetLanguage) {
    sendChange({ type: "settings", root: rootInput.value, sourceLanguage: sourceInput.value, targetLanguage: targetInput.value })
  }
  if (syncTarget.value !== state.pdfSyncTarget) post("pdfSyncTarget", { value: syncTarget.value })
  toggleSettings()
})

function toggleSettings() {
  if (!state) return
  settings.hidden = !settings.hidden
  gear.classList.toggle("selected", !settings.hidden)
  if (!settings.hidden) {
    rootInput.value = state.book.root
    sourceInput.value = state.book.sourceLanguage
    targetInput.value = state.book.targetLanguage
    syncTarget.value = state.pdfSyncTarget
    rootInput.focus()
  }
}

const meta = element("div", "meta")
const count = element("span", "count")
const problems = button(CircleAlert, "下一个 TeX 问题 (F8)", () => nextProblem(), "0", "problems")
problems.hidden = true
const info = element("span", "info")
info.setAttribute("role", "status")
const fold = button(FoldVertical, "折叠全部译文", () => setFolded(!folded), "折叠译文", "fold")
meta.append(count, problems, info, element("div", "space"),
  fold,
  button(FilePlus2, "在同一目录新建章节", () => post("newChapter"), "新建章节"),
  button(Settings2, "自定义翻译提示词", () => post("prompt"), "提示词"))
const error = element("div", "error")
error.setAttribute("role", "alert")
error.hidden = true
const errorText = element("span")
error.append(icon(CircleAlert), errorText, button(X, "关闭", () => updateStatus({ type: "status", text: "" })))
header.append(toolbar, settings, meta, error)
const cells = element("main")
let folded = api.getState()?.folded ?? false
updateFold()

function updateFold() {
  cells.classList.toggle("folded", folded)
  fold.title = folded ? "展开全部译文" : "折叠全部译文"
  fold.setAttribute("aria-label", fold.title)
  fold.setAttribute("aria-expanded", String(!folded))
  fold.replaceChildren(icon(folded ? UnfoldVertical : FoldVertical), element("span", "", folded ? "展开译文" : "折叠译文"))
}

function setFolded(value: boolean) {
  // Prefer the edited paragraph. The top of the viewport may contain only
  // the tail of the previous translation, which disappears on collapse.
  const top = header.getBoundingClientRect().bottom
  const visible = (el: Element) => {
    const rect = el.getBoundingClientRect()
    return rect.bottom > top && rect.top < window.innerHeight
  }
  const current = lastEditor()?.dom.closest("article")
  const anchor = current && visible(current) ? current : [...cells.children].find(visible)
  const before = anchor?.getBoundingClientRect().top
  folded = value
  api.setState({ ...api.getState(), folded })
  updateFold()
  if (anchor && before !== undefined) {
    const after = anchor.getBoundingClientRect()
    const y = before + after.height <= top + 32 ? top + 8 : before
    window.scrollBy(0, after.top - y)
  }
}

function lastEditor() {
  const last = api.getState()
  if (last?.cell) return rows.get(last.cell)?.[folded ? "source" : last.field ?? "source"]
}

const footer = element("footer")
const append = button(Plus, "在末尾添加单元格", () => {
  if (state) insert(state.book.cells.at(-1)!.id)
}, "添加单元格", "add")
footer.append(append, element("div", "hint", "Ctrl + Enter  翻译当前格　 ·　 Ctrl + S  翻译改动并保存"))
document.body.append(header, cells, footer)

function updateStatus(next: Status) {
  const finished = status.busy && !next.busy
  status = next
  error.hidden = !next.error
  errorText.textContent = next.error ? next.text : ""
  info.replaceChildren()
  if (!next.error && next.text) info.append(icon(next.busy ? LoaderCircle : Check), next.text)
  info.classList.toggle("busy", !!next.busy)
  cancel.hidden = !next.id
  save.hidden = !!next.id
  preview.disabled = save.disabled = !!next.busy
  renderCells()
  if (finished) restoreFocus()
}

function restoreFocus() {
  if (document.hasFocus() && document.activeElement === document.body) lastEditor()?.focus()
}

function insert(id: string) {
  focusAfter = id
  sendChange({ type: "insert", id })
}

function run(id: string) {
  if (!status.busy) post("run", { id })
}

const remote = Annotation.define<boolean>()
const language = StreamLanguage.define(stex)
const highlight = HighlightStyle.define([
  { tag: [tags.keyword, tags.tagName, tags.atom], color: "var(--tex-command)" },
  { tag: [tags.number, tags.string], color: "var(--tex-string)" },
  { tag: tags.comment, color: "var(--tex-comment)", fontStyle: "italic" },
  { tag: [tags.brace, tags.bracket, tags.special(tags.string)], color: "var(--tex-delimiter)" }
])

function editor(container: HTMLElement, cell: Cell, field: "source" | "target") {
  return new EditorView({
    parent: container, doc: cell[field],
    extensions: [
      language, syntaxHighlighting(highlight), EditorView.lineWrapping, history(), drawSelection(), bracketMatching(),
      completion.extension,
      // VS Code otherwise sends a second, asynchronous selectAll that can
      // select the newly typed backslash and dismiss the completion list.
      keymap.of([{ key: "Mod-a", run: selectAll, stopPropagation: true }, ...defaultKeymap, indentWithTab]),
      EditorView.contentAttributes.of({ "aria-label": field === "source" ? "原文" : "译文", spellcheck: "false" }),
      placeholder(field === "source" ? "输入原文或 LaTeX…" : "译文将在这里显示，也可直接编辑"),
      EditorView.domEventHandlers({
        focus: () => { api.setState({ cell: cell.id, field, folded }) }
      }),
      EditorView.updateListener.of(update => {
        if (!update.docChanged || update.transactions.some(t => t.annotation(remote))) return
        sendChange({ type: "edit", id: cell.id, field, value: update.state.doc.toString() })
      })
    ]
  })
}

function syncText(view: EditorView, value: string) {
  if (view.state.doc.toString() === value) return
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value },
    annotations: [remote.of(true), Transaction.addToHistory.of(false)] })
}

class CellView {
  readonly node = element("article")
  readonly source: EditorView
  readonly target: EditorView
  private index = element("span", "index")
  private sourceLabel = element("span", "lang")
  private targetLabel = element("span", "lang")
  private badge = element("span", "badge")
  private play: HTMLButtonElement
  private up: HTMLButtonElement
  private down: HTMLButtonElement

  constructor(cell: Cell) {
    const id = cell.id
    this.node.dataset.id = id
    const top = element("div", "bar")
    const actions = element("div", "tools")
    this.up = button(ArrowUp, "上移", () => sendChange({ type: "up", id }))
    this.down = button(ArrowDown, "下移", () => sendChange({ type: "down", id }))
    actions.append(this.up, this.down,
      button(Plus, "在下方插入单元格", () => insert(id)),
      button(Trash2, "删除单元格", () => sendChange({ type: "delete", id }), "", "delete"))
    this.play = button(Play, "翻译当前格 (Ctrl+Enter)", () => run(id), "翻译", "play")
    top.append(this.index, this.sourceLabel, element("div", "space"), actions, this.play)
    const input = element("div", "source")
    const output = element("div", "target")
    const bottom = element("div", "bar")
    bottom.append(icon(CornerDownRight), this.targetLabel, this.badge)
    output.append(bottom)
    this.node.append(top, input, output)
    this.source = editor(input, cell, "source")
    this.target = editor(output, cell, "target")
  }

  sync(data: State, cell: Cell, i: number) {
    const working = cell.id === status.id
    const stale = data.pending.includes(cell.id)
    this.index.textContent = String(i + 1).padStart(2, "0")
    this.sourceLabel.textContent = data.book.sourceLanguage
    this.targetLabel.textContent = data.book.targetLanguage
    this.badge.textContent = working ? "翻译中…" : stale ? "待翻译" : cell.manual ? "已手改" : cell.target ? "已翻译" : ""
    this.badge.classList.toggle("pending", stale || working)
    this.play.disabled = !!status.busy
    this.play.title = cell.manual ? "重新翻译会替换手改译文" : "翻译当前格 (Ctrl+Enter)"
    this.up.disabled = i === 0
    this.down.disabled = i === data.book.cells.length - 1
    this.node.classList.toggle("working", working)
    syncText(this.source, cell.source)
    syncText(this.target, cell.target)
  }

  destroy() {
    this.source.destroy()
    this.target.destroy()
    this.node.remove()
  }
}

function renderCells() {
  if (!state || state.ack < seq) return
  const data = state
  const ids = new Set(data.book.cells.map(c => c.id))
  for (const [id, row] of rows) {
    if (!ids.has(id)) {
      row.destroy()
      rows.delete(id)
    }
  }
  data.book.cells.forEach((cell, i) => {
    let row = rows.get(cell.id)
    if (!row) {
      row = new CellView(cell)
      rows.set(cell.id, row)
    }
    if (cells.children[i] !== row.node) cells.insertBefore(row.node, cells.children[i] ?? null)
    row.sync(data, cell, i)
    if (focusAfter && i && data.book.cells[i - 1].id === focusAfter) {
      focusAfter = undefined
      row.source.focus()
      row.node.scrollIntoView({ block: "nearest" })
    }
  })
}

type Lint = { type: "lint", revision: number, issues: Issue[], warning?: string }
type Location = { view: EditorView, issue: Issue }
let locations: Location[] = []
let selected: Location | undefined

function nextProblem(reverse = false) {
  if (!locations.length || state?.ack !== seq) return
  const active = lastEditor()
  const order = reverse ? [...locations].reverse() : locations
  const next = order.find(({ view, issue }) => {
    if (!active) return true
    if (view !== active) {
      const position = active.dom.compareDocumentPosition(view.dom)
      return position & (reverse ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING)
    }
    const cursor = active.state.selection.main.from
    return reverse ? issue.from < cursor : issue.from > cursor
  })
  if (selected) selected.view.dispatch({ effects: closeHoverTooltips })
  selected = next ?? order[0]
  const { view, issue } = selected
  if (folded && issue.field === "target") setFolded(false)
  view.focus()
  view.dispatch({ selection: { anchor: issue.from, head: issue.to },
    effects: EditorView.scrollIntoView(issue.from, { y: "center" }) })
  activateHover(view, issue.from, 1, { until: tr => tr.docChanged || !!tr.selection })
}

function showIssues(issues: Issue[], warning?: string) {
  const grouped = new Map<EditorView, Issue[]>()
  for (const issue of issues) {
    const view = rows.get(issue.id)?.[issue.field]
    if (!view || issue.to > view.state.doc.length) continue
    if (!grouped.has(view)) grouped.set(view, [])
    grouped.get(view)!.push(issue)
  }
  locations = []
  selected = undefined
  for (const cell of state?.book.cells ?? []) {
    const row = rows.get(cell.id)
    if (!row) continue
    for (const view of [row.source, row.target]) {
      const items = grouped.get(view) ?? []
      if (items.length || diagnosticCount(view.state)) view.dispatch(setDiagnostics(view.state, items))
      for (const issue of items.sort((a, b) => a.from - b.from)) locations.push({ view, issue })
    }
  }
  problems.hidden = !locations.length && !warning
  problems.disabled = !locations.length
  problems.classList.toggle("has-error", issues.some(i => i.severity === "error"))
  problems.querySelector("span")!.textContent = locations.length ? String(locations.length) : "ChkTeX"
  problems.title = warning || "下一个 TeX 问题 (F8) · 上一个 (Shift+F8)"
  problems.setAttribute("aria-label", locations.length + " 个问题 · " + problems.title)
}

function reveal({ id, offset }: Reveal) {
  const row = rows.get(id)
  if (!row) return
  const view = folded ? row.source : row.target
  const anchor = folded && !row.source.state.doc.eq(row.target.state.doc) ? 0 : Math.min(offset, view.state.doc.length)
  view.focus()
  view.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: "center" }) })
}

window.addEventListener("message", ({ data }: MessageEvent<State | Status | Lint | CompletionReply | Reveal>) => {
  if (data.type === "reveal") {
    reveal(data)
    return
  }
  if (data.type === "commands" || data.type === "keys") {
    completion.receive(data)
    return
  }
  if (data.type === "lint") {
    if (state?.revision === data.revision && state.ack === seq) showIssues(data.issues, data.warning)
    return
  }
  if (data.type === "status") {
    updateStatus(data)
    return
  }
  if (data.type !== "state" || data.ack < seq) return
  const initial = !state
  if (state && data.book.root !== state.book.root) completion.reset()
  state = data
  selected = undefined
  locations = []
  root.querySelector("span")!.textContent = data.book.root.split(/[\\/]/).at(-1)!
  root.title = "打开 " + data.book.root
  toolbar.classList.toggle("editing-root", data.isRoot)
  file.textContent = data.name + ".tex"
  const protocol = { chat: "Chat", responses: "Responses", messages: "Messages" }[data.protocol]
  const serviceLabel = data.provider === "codex" ? "Codex" : protocol
  service.querySelector("span")!.textContent = serviceLabel
  service.title = "切换翻译服务和协议 · " + serviceLabel
  model.querySelector("span")!.textContent = data.model || "默认模型"
  const level = data.effort === "default" ? "默认" : data.effort
  effort.querySelector("span")!.textContent = level
  effort.title = "选择思考强度 · " + level
  effort.setAttribute("aria-label", effort.title)
  model.title = "选择翻译模型 · " + (data.model || "Codex 默认模型")
  count.textContent = data.book.cells.length + " 个单元格" + (data.pending.length ? "　" + data.pending.length + " 格待翻译" : "")
  renderCells()
  if (initial) {
    const focus = lastEditor()
    if (focus) focus.focus()
    else rows.get((data.book.cells.find(c => !c.source && !c.target) ?? data.book.cells[0]).id)?.source.focus()
  }
})

window.addEventListener("focus", () => requestAnimationFrame(restoreFocus))
window.addEventListener("keydown", e => {
  if (e.key === "Escape" && selected && !e.isComposing) {
    selected.view.dispatch({ effects: closeHoverTooltips })
    selected = undefined
    return
  }
  if (!e.isComposing && e.key === "F8" && !e.ctrlKey && !e.metaKey && !e.altKey && locations.length) {
    e.preventDefault()
    e.stopImmediatePropagation()
    nextProblem(e.shiftKey)
    return
  }
  if (e.isComposing || !(e.ctrlKey || e.metaKey) || e.altKey) return
  const id = (e.target as HTMLElement)?.closest("article")?.dataset.id
  const row = id && rows.get(id)
  if (row && ["z", "y"].includes(e.key.toLowerCase())) {
    // Run only one undo stack. VS Code otherwise also reverts the JSON edit.
    const editor = row.source.hasFocus ? row.source : row.target.hasFocus ? row.target : null
    if (editor) {
      const reverse = e.shiftKey || e.key.toLowerCase() === "y"
      e.preventDefault()
      e.stopImmediatePropagation()
      if (!(reverse ? redo : undo)(editor)) post(reverse ? "redo" : "undo")
      return
    }
  }
  if (e.shiftKey) return
  if (e.key.toLowerCase() === "s") {
    e.preventDefault()
    e.stopImmediatePropagation()
    post("save")
  } else if (e.key === "Enter") {
    if (id) {
      e.preventDefault()
      e.stopImmediatePropagation()
      run(id)
    }
  }
}, true)
post("ready")
