import type { CompletionItem } from "vscode"

export type TexCommand = { label: string, template: string, detail?: string }

// CodeMirror uses numbered fields but doesn't interpret VS Code variables or
// bare $1 tab stops. No text is selected when completing a typed command.
function templateFor(body: string) {
  let text = body.replace(/\$\{TM_SELECTED_TEXT(?::([^{}]*))?\}/g, "$1")
    .replace(/\$(?:\{(\d+):\}|(\d+))/g, (_, empty, bare) => "${" + (empty ?? bare) + "}")
  if (/\$\{\d+/.test(text) && !/\$\{0[:}]/.test(text)) text += "${0}"
  return text.replace(/\\{1,2}([{}])/g, "\\\\$1")
}

export function commandList(items: Pick<CompletionItem, "label" | "insertText" | "detail">[]): TexCommand[] {
  const commands = new Map<string, TexCommand>()
  for (const item of items) {
    const name = typeof item.label === "string" ? item.label : item.label.label
    const snippet = typeof item.insertText === "object" ? item.insertText.value : undefined
    const body = snippet ?? (typeof item.insertText === "string" ? item.insertText : name)
    // Workshop labels environment snippets "figure" and ordinary commands "\ref{}".
    if (!name.startsWith("\\") && !body.startsWith("begin{")) continue
    const label = name.startsWith("\\") ? name : "\\" + name
    const value = body.startsWith("\\") ? body : "\\" + body
    const template = snippet ? templateFor(value) : value
    const detail = item.detail?.split("\n")[0]
    if (!commands.has(label)) commands.set(label, { label, template,
      detail: detail && !detail.startsWith("\\") && !detail.includes("$") ? detail : undefined })
  }
  return [...commands.values()]
}
