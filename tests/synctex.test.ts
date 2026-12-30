import assert from "node:assert/strict"
import { test } from "node:test"
import type { Uri } from "vscode"
import { blank, newBook, render } from "../src/book"
import { notebookLocation, routeSyncTeX } from "../src/synctex"

const record = { input: "sections/method.tex", line: 4, column: 0 }
const click = { type: "reverse_synctex", textBeforeSelection: "A repeated ", textAfterSelection: "phrase." }
const pdf = {} as Uri

function example() {
  const book = newBook("../main.tex")
  book.cells = [
    { ...blank(), id: "title", target: "\\section{Method}" },
    { ...blank(), target: "  " },
    { ...blank(), id: "body", source: "原文", target: "First line\n😀 A repeated word. A repeated phrase." }
  ]
  return book
}

test("reverse search matches both sides of the click across multiline cells, skipped cells and CRLF", () => {
  const book = example()
  const tex = render(book).trimEnd().replaceAll("\n", "\r\n")
  const expected = { id: "body", offset: book.cells[2].target.indexOf("phrase.") }
  assert.deepEqual(notebookLocation(book, tex, record, click), expected)
  assert.deepEqual(notebookLocation(book, tex, { ...record, line: 3 }, click), expected)
  assert.deepEqual(notebookLocation(book, tex, { ...record, column: 3 }, click), { id: "body", offset: 14 })
})

test("a line alone maps to its start and a blank separator maps to the preceding cell end", () => {
  const book = example()
  const tex = render(book)
  const empty = { ...click, textBeforeSelection: "", textAfterSelection: "" }
  assert.deepEqual(notebookLocation(book, tex, record, empty), { id: "body", offset: 11 })
  assert.deepEqual(notebookLocation(book, tex, { ...record, line: 2 }, empty),
    { id: "title", offset: book.cells[0].target.length })
  assert.equal(notebookLocation(book, tex, { ...record, line: 99 }, click), undefined)
  assert.equal(notebookLocation(book, tex + "External edit\n", record, click), undefined)
})

test("a previous export can identify moved or edited cells, never deleted cells or unrelated TeX", () => {
  const saved = example()
  const tex = render(saved)
  const book = structuredClone(saved)
  book.cells.reverse()
  book.cells[0].source = "改过的原文"
  assert.deepEqual(notebookLocation(book, tex, record, click, saved),
    { id: "body", offset: book.cells[0].target.indexOf("phrase.") })
  book.cells[0].target = "Shorter translation."
  assert.deepEqual(notebookLocation(book, tex, record, click, saved), { id: "body", offset: 0 })
  assert.equal(notebookLocation(book, tex + "changed", record, click, saved), undefined)
  book.cells.shift()
  assert.equal(notebookLocation(book, tex, record, click, saved), undefined)
})

function workshop() {
  const calls: string[] = []
  const sync = {
    async toTeX(_data: typeof click, _pdf: Uri) { calls.push("native") },
    components: {
      async computeToTeX() { calls.push("locate"); return record },
      async openTeX(...args: unknown[]) {
        assert.deepEqual(args, [record.input, record.line, record.column, click.textBeforeSelection, click.textAfterSelection])
        calls.push("tex")
      }
    }
  }
  return { calls, sync }
}

test("only reverse SyncTeX is redirected, including repeated clicks, and disposal restores Workshop", async () => {
  const { sync, calls } = workshop()
  const original = sync.toTeX
  const registration = routeSyncTeX(sync, async (position, data) => {
    assert.equal(position, record)
    assert.equal(data, click)
    calls.push("lwu")
    return true
  })
  await sync.toTeX(click, pdf)
  await sync.toTeX(click, pdf)
  await sync.toTeX({ ...click, type: "other" }, pdf)
  registration!.dispose()
  assert.equal(sync.toTeX, original)
  await sync.toTeX(click, pdf)
  assert.deepEqual(calls, ["locate", "lwu", "locate", "lwu", "native", "native"])
})

test("missing or invalid notebooks fall back to Workshop with the original selection", async () => {
  const { sync, calls } = workshop()
  const registration = routeSyncTeX(sync, async () => false)
  await sync.toTeX(click, pdf)
  registration!.dispose()
  routeSyncTeX(sync, async () => { throw new Error("invalid notebook") })
  await sync.toTeX(click, pdf)
  assert.deepEqual(calls, ["locate", "tex", "locate", "native"])
  assert.equal(routeSyncTeX(undefined, async () => true), undefined)
})

test("changing the target while a search is in progress leaves it in TeX", async () => {
  const { sync, calls } = workshop()
  const registration = routeSyncTeX(sync, async () => true)
  const searching = sync.toTeX(click, pdf)
  registration!.dispose()
  await searching
  assert.deepEqual(calls, ["locate", "tex"])
})
