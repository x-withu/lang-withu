import { test } from "node:test"
import assert from "node:assert/strict"
import { CompletionContext, nextSnippetField } from "@codemirror/autocomplete"
import { EditorState, type Transaction, type TransactionSpec } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"
import type { SnippetString } from "vscode"
import { commandList } from "../src/completion"
import { completionOptions, texSource } from "../ui/completion"

const snippet = (value: string) => ({ value } as SnippetString)
const commands = commandList([
  { label: "\\alpha", insertText: "alpha" },
  { label: "\\alpha", insertText: "\\alpha" },
  { label: "\\section{}", insertText: snippet("section{${1:${TM_SELECTED_TEXT}}}") },
  { label: "\\frac{}{}", insertText: snippet("frac{$1}{$2}") },
  { label: { label: "\\item[]" }, insertText: snippet("item[${1:${TM_SELECTED_TEXT:label}}]") },
  { label: "itemize", insertText: snippet("begin{itemize}\n\t\\item ${0:${TM_SELECTED_TEXT}}\n\\end{itemize}") },
  { label: "ordinaryWord" }
])
const options = completionOptions(commands)
const complete = texSource(async () => options, async kind =>
  kind === "ref" ? ["fig:a-b", "sec:引言"] : ["smith24", "zhang.25"])

function at(doc: string, pos = doc.length, explicit = false) {
  return new CompletionContext(EditorState.create({ doc, selection: { anchor: pos } }), pos, explicit)
}

test("a single backslash activates command completion on either side of Unicode text", async () => {
  const result = await complete(at("中文😀\\示例", 5))
  assert.equal(result?.from, 4)
  assert.equal(result?.options, options.commands)
  assert.equal((await complete(at("first\n文\\sect")))?.from, 7)
  assert.equal((await complete(at("50\\% \\sec")))?.from, 5)
  assert.equal((await complete(at("", 0, true)))?.options, options.commands)
})

test("normal typing, comments and TeX line breaks never request completions", async () => {
  const unexpected = async () => assert.fail("unexpected completion request")
  const source = texSource(unexpected, unexpected)
  for (const text of ["text", "% \\sec", "a \\\\% \\text", "\\\\", "\\\\new", "\\frac{", "\\alpha ",
    "% ~\\cite{", "\\\\ref{", "\\\\cite{", "\\label{", "\\href{", "\\cite{done}"]) {
    assert.equal(await source(at(text)), null)
  }
  assert.equal((await complete(at("\\\\\\alpha")))?.from, 2)
})

test("reference and citation arguments load different candidates with or without a tilde", async () => {
  for (const text of ["图~\\ref{", "\\ref{", "50\\% \\eqref{", "~\\Cref{", "\\autoref*{"]) {
    const result = await complete(at(text))
    assert.equal(result?.from, text.length)
    assert.deepEqual(result?.options.map(o => o.label), ["fig:a-b", "sec:引言"])
  }
  for (const text of ["~\\cite{", "\\cite{", "文~\\citep*[see][p. 2]{", "\\citet{"]) {
    const result = await complete(at(text))
    assert.equal(result?.from, text.length)
    assert.deepEqual(result?.options.map(o => o.label), ["smith24", "zhang.25"])
  }
})

test("accepting a key preserves previous citations, suffixes and existing closing braces", async () => {
  for (const [before, after, expected] of [
    ["图~\\ref{fig:", "", "图~\\ref{fig:a-b}"],
    ["Fig.~\\ref{fig:", ", we see", "Fig.~\\ref{fig:a-b}, we see"],
    ["~\\cite{sm", "then, see", "~\\cite{smith24}then, see"],
    ["\\ref{f", "ig:old}.", "\\ref{fig:a-b}."],
    ["~\\cite{", "}.", "~\\cite{smith24}."],
    ["~\\cite{smith24, zh", "}", "~\\cite{smith24, zhang.25}"],
    ["\\citep{sm", ",other}", "\\citep{smith24,other}"]
  ]) {
    const context = at(before + after, before.length, true)
    const result = (await complete(context))!
    const item = result.options[0]
    if (typeof item.apply !== "function") assert.fail("missing key insertion")
    let state = context.state
    const editor = { state, dispatch(spec: TransactionSpec) { state = state.update(spec).state } }
    item.apply(editor as EditorView, item, result.from, context.pos)
    assert.equal(state.doc.toString(), expected)
  }
})

test("Workshop snippets preserve defaults, remove editor variables and avoid duplicate slashes", () => {
  assert.deepEqual(commands.map(c => c.template), [
    "\\alpha", "\\section{${1}}${0}", "\\frac{${1}}{${2}}${0}", "\\item[${1:label}]${0}",
    "\\begin{itemize}\n\t\\item ${0}\n\\end{itemize}"
  ])
  assert.deepEqual(options.commands.map(c => c.label), ["\\alpha", "\\section{}", "\\frac{}{}", "\\item[]", "\\itemize"])
})

test("fraction completion replaces only the command and Tab visits both arguments then exits", async () => {
  const context = at("中文 \\fra.", 7)
  const result = (await complete(context))!
  const option = result.options.find(c => c.label === "\\frac{}{}")!
  const editor = {
    state: context.state,
    dispatch(tr: Transaction) { editor.state = tr.state }
  }
  if (typeof option.apply !== "function") assert.fail("missing snippet")
  option.apply(editor as EditorView, option, result.from, context.pos)
  assert.equal(editor.state.doc.toString(), "中文 \\frac{}{}.")
  assert.equal(editor.state.selection.main.head, 9)
  editor.dispatch(editor.state.update(editor.state.replaceSelection("n")))
  assert.ok(nextSnippetField(editor))
  editor.dispatch(editor.state.update(editor.state.replaceSelection("m")))
  assert.ok(nextSnippetField(editor))
  assert.equal(editor.state.doc.toString(), "中文 \\frac{n}{m}.")
  assert.equal(editor.state.selection.main.head, editor.state.doc.length - 1)
})

test("environment names complete after begin and end without duplicating existing braces", async () => {
  const opening = await complete(at("\\begin{it"))
  assert.equal(opening?.from, 7)
  assert.equal(opening?.options[0].label, "itemize")
  assert.equal((await complete(at("\\end{it")))?.options[0].apply, "itemize}")
  assert.equal((await complete(at("\\begin{it}", 9)))?.options, options.names)
  assert.equal((await complete(at("\\end{it}", 7)))?.options, options.names)
})

test("core commands and environments remain available without a completion provider", () => {
  const fallback = completionOptions([])
  assert.ok(fallback.commands.some(c => c.label === "\\textbf{}"))
  assert.ok(fallback.begin.some(c => c.label === "equation"))
})
