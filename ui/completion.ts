import {
  acceptCompletion, autocompletion, snippetCompletion,
  type Completion, type CompletionContext, type CompletionResult
} from "@codemirror/autocomplete"
import { EditorState, Prec } from "@codemirror/state"
import { keymap } from "@codemirror/view"
import type { TexCommand } from "../src/completion"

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

export function texSource(load: () => Promise<Options>) {
  return async (context: CompletionContext): Promise<CompletionResult | null> => {
    const { state, pos } = context
    const line = state.doc.lineAt(pos)
    const before = line.text.slice(0, pos - line.from)
    // Ignore comments and paired backslashes (TeX line breaks).
    if (before.replace(/\\./g, "").includes("%")) return null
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

export type CommandReply = { type: "commands", request: number, commands: TexCommand[] }

export function notebookCompletion(request: (id: number) => void) {
  let serial = 0
  let pending: ((options: Options) => void) | undefined
  let cached: Promise<Options> | undefined
  let expires = 0
  // A Workshop list can contain thousands of commands. Share one request
  // across cells and across consecutive commands, including \begin{...}.
  function load() {
    if (cached && (pending || Date.now() < expires)) return cached
    const id = ++serial
    cached = new Promise(resolve => {
      pending = resolve
      request(id)
      setTimeout(() => {
        if (serial === id && pending) receive({ type: "commands", request: id, commands: [] })
      }, 1500)
    })
    return cached
  }
  function receive(reply: CommandReply) {
    if (reply.request !== serial || !pending) return
    pending(completionOptions(reply.commands))
    pending = undefined
    expires = Date.now() + (reply.commands.length ? 5000 : 1000)
  }
  function reset() {
    pending?.(completionOptions([]))
    pending = cached = undefined
  }
  const extension = [
    EditorState.allowMultipleSelections.of(true),
    autocompletion({
      override: [texSource(load)], activateOnTypingDelay: 40, interactionDelay: 0,
      activateOnCompletion: item => item.label === "\\begin" || item.label === "\\end",
      filterStrict: true
    }),
    Prec.highest(keymap.of([{ key: "Tab", run: acceptCompletion }]))
  ]
  return { extension, receive, reset }
}
