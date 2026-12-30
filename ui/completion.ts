import {
  acceptCompletion, autocompletion, insertCompletionText, pickedCompletion, snippetCompletion,
  type Completion, type CompletionContext, type CompletionResult
} from "@codemirror/autocomplete"
import { EditorState, Prec } from "@codemirror/state"
import { keymap, type EditorView } from "@codemirror/view"
import type { TexCommand } from "../src/completion"
import type { KeyKind } from "../src/references"

// Keep the core writing commands usable while Workshop or a new root file is unavailable.
const basic: TexCommand[] = [
  "section{}", "subsection{}", "subsubsection{}", "paragraph{}", "title{}", "author{}", "maketitle",
  "textbf{}", "textit{}", "emph{}", "texttt{}", "footnote{}", "label{}", "ref{}", "eqref{}", "cite{}",
  "citep{}", "citet{}", "input{}", "include{}", "includegraphics{}", "caption{}", "centering", "item",
  "documentclass{}", "usepackage{}", "newcommand{}{}", "begin", "end", "frac{}{}", "sqrt{}", "sum",
  "int", "prod", "lim", "infty", "times", "cdot", "leq", "geq", "neq", "approx", "rightarrow",
  "alpha", "beta", "gamma", "delta", "theta", "lambda", "mu", "pi", "sigma", "omega",
  "text{}", "mathbb{}", "mathcal{}", "mathbf{}", "mathrm{}", "hat{}", "bar{}", "vec{}"
].map(name => {
  let n = 0
  const label = "\\" + name
  const template = label.replaceAll("{}", () => "{${" + ++n + "}}") + (n ? "${0}" : "")
  return { label, template }
})
for (const env of ["document", "abstract", "itemize", "enumerate", "equation", "align", "figure", "table", "center"]) {
  basic.push({ label: "\\" + env, template: "\\begin{" + env + "}\n\t${0}\n\\end{" + env + "}" })
}

const common = ["\\begin", "\\section{}", "\\subsection{}", "\\textbf{}", "\\emph{}", "\\cite{}", "\\ref{}", "\\label{}", "\\frac{}{}"]

export function completionOptions(items: TexCommand[]) {
  const commands: Completion[] = [], begin: Completion[] = [], end: Completion[] = [], names: Completion[] = []
  for (const { label, template, detail } of items.length ? items : basic) {
    const env = /^\\begin\{([\w*@-]+)\}/.exec(template)?.[1]
    if (env) {
      begin.push(snippetCompletion(template.slice("\\begin{".length), { label: env, type: "class" }))
      end.push({ label: env, apply: env + "}", type: "class" })
      names.push({ label: env, type: "class" })
    }
    const body = label === "\\begin" || label === "\\end" ? label + "{" : template
    const rank = common.indexOf(label)
    commands.push(snippetCompletion(body, {
      label, detail: env ? "\\begin{" + env + "}" : detail, type: env ? "class" : "function",
      boost: rank >= 0 ? common.length - rank : label.includes("[") || label.includes("*") ? -2 : 0
    }))
  }
  return { commands, begin, end, names }
}

type Options = ReturnType<typeof completionOptions>

function keyKind(name: string): KeyKind | undefined {
  if (/^(?:auto|eq|name|[cv]?page|[cv])?ref$/i.test(name)) return "ref"
  if (/^(?:auto|foot|no|paren|smart|super|text)?cite(?:[pt]|alp|alt|author|year|yearpar)?$/i.test(name)) return "cite"
}

function applyKey(view: EditorView, item: Completion, from: number, to: number) {
  const { state } = view
  // A Workshop snippet can have a selected placeholder such as "keylist".
  const end = Math.max(to, state.selection.main.to)
  // A comma may be sentence punctuation. Only replace a key suffix inside
  // an argument that already has its closing brace.
  const tail = /^([^\s,{}\\%]*)\s*(?:,[^{}\\%]*)?\}/.exec(state.sliceDoc(end, state.doc.lineAt(end).to))
  const insert = tail ? item.label : item.label + "}"
  view.dispatch({
    ...insertCompletionText(state, insert, from, end + (tail?.[1].length ?? 0)),
    annotations: pickedCompletion.of(item)
  })
}

export function texSource(load: () => Promise<Options>, loadKeys: (kind: KeyKind) => Promise<string[]>) {
  return async (context: CompletionContext): Promise<CompletionResult | null> => {
    const { state, pos } = context
    const line = state.doc.lineAt(pos)
    const before = line.text.slice(0, pos - line.from)
    // Ignore comments and paired backslashes (TeX line breaks).
    if (before.replace(/\\./g, "").includes("%")) return null
    const arg = /(?:^|[^\\])(\\+)([a-zA-Z]+)\*?(?:\s*\[[^\[\]]*\]){0,2}\s*\{([^\\{}%]*)$/.exec(before)
    if (arg) {
      if (arg[1].length % 2 === 0) return null
      const kind = keyKind(arg[2])
      if (kind) {
        const parts = arg[3].split(",")
        const prefix = parts.pop()!.trimStart()
        if (/\s/.test(prefix)) return null
        const used = new Set(parts.map(s => s.trim()))
        const keys = await loadKeys(kind)
        if (context.aborted) return null
        return { from: pos - prefix.length, validFor: /^[^\s,{}\\%]*$/,
          options: keys.filter(key => !used.has(key)).map(label => ({ label, type: "reference", apply: applyKey })) }
      }
    }
    const token = /(?:^|[^\\])(\\+)(?:(begin|end)\{([\w*@-]*)|[a-zA-Z@]*)$/.exec(before)
    if (token ? token[1].length % 2 === 0 : !context.explicit) return null
    const options = await load()
    if (context.aborted) return null
    if (token?.[2]) {
      const closed = state.sliceDoc(pos, pos + 1) === "}"
      return { from: pos - token[3].length, validFor: /^[\w*@-]*$/,
        options: closed ? options.names : token[2] === "begin" ? options.begin : options.end }
    }
    const from = token ? line.from + before.lastIndexOf("\\") : pos
    return { from, options: options.commands, validFor: /^\\[a-zA-Z@]*$/ }
  }
}

export type CompletionReply = { type: "commands", request: number, commands: TexCommand[] }
  | { type: "keys", request: number, keys: string[] }

export function notebookCompletion(request: (id: number, kind?: KeyKind) => void) {
  let serial = 0
  const pending = new Map<number, (reply?: CompletionReply) => void>()
  let cached: Promise<Options> | undefined
  function query(kind?: KeyKind) {
    const id = ++serial
    return new Promise<CompletionReply | undefined>(resolve => {
      const timer = setTimeout(() => pending.get(id)?.(), 1500)
      pending.set(id, reply => {
        clearTimeout(timer)
        pending.delete(id)
        resolve(reply)
      })
      request(id, kind)
    })
  }
  // A Workshop list can contain thousands of commands. Share one request
  // across cells and across consecutive commands, including \begin{...}.
  function load() {
    if (cached) return cached
    const current = query().then(reply => {
      const commands = reply?.type === "commands" ? reply.commands : []
      setTimeout(() => { if (cached === current) cached = undefined }, commands.length ? 5000 : 1000)
      return completionOptions(commands)
    })
    cached = current
    return cached
  }
  async function loadKeys(kind: KeyKind) {
    const reply = await query(kind)
    return reply?.type === "keys" ? reply.keys : []
  }
  function receive(reply: CompletionReply) {
    pending.get(reply.request)?.(reply)
  }
  function reset() {
    for (const resolve of pending.values()) resolve()
    cached = undefined
  }
  const extension = [
    EditorState.allowMultipleSelections.of(true),
    autocompletion({
      override: [texSource(load, loadKeys)], activateOnTypingDelay: 40, interactionDelay: 0,
      activateOnCompletion: item => item.label === "\\begin" || item.label === "\\end" ||
        !!keyKind(/^\\([a-zA-Z]+)/.exec(item.label)?.[1] ?? ""),
      filterStrict: true
    }),
    Prec.highest(keymap.of([{ key: "Tab", run: acceptCompletion }]))
  ]
  return { extension, receive, reset }
}
