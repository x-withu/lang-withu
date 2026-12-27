import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { accept, change, decode, digest, encode, newBook, pending, render, setTarget } from "../src/book"

function translated() {
  const b = newBook("../main.tex")
  b.cells[0].source = "方法"
  setTarget(b, b.cells[0], "Method")
  return b
}

test("a hand edit is preserved on save and a later source edit makes it stale", () => {
  const b = translated()
  const id = b.cells[0].id
  change(b, { type: "edit", id, field: "target", value: "Approach" })
  const roundTrip = decode(encode(b))
  assert.deepEqual(roundTrip, b)
  assert.equal(pending(roundTrip, roundTrip.cells[0]), false)
  change(roundTrip, { type: "edit", id, field: "source", value: "新方法" })
  assert.equal(pending(roundTrip, roundTrip.cells[0]), true)
  assert.equal(render(roundTrip), "Approach\n")
  change(roundTrip, { type: "edit", id, field: "source", value: "方法" })
  assert.equal(pending(roundTrip, roundTrip.cells[0]), false)
})

test("stale translation never overwrites a newer source", () => {
  const snapshot = translated(), b = structuredClone(snapshot)
  b.cells[0].source = "新方法"
  assert.equal(accept(b, snapshot, snapshot.cells[0], "Methods"), false)
  assert.equal(b.cells[0].target, "Method")
})

test("stale translation never overwrites a newer manual correction", () => {
  const snapshot = translated(), b = structuredClone(snapshot)
  setTarget(b, b.cells[0], "Manual.", true)
  assert.equal(accept(b, snapshot, snapshot.cells[0], "Methods"), false)
  assert.equal(render(b), "Manual.\n")
})

test("changing target language invalidates the last translation", () => {
  const snapshot = translated(), b = structuredClone(snapshot)
  change(b, { type: "settings", sourceLanguage: "中文", targetLanguage: "Deutsch", root: "../main.tex" })
  assert(pending(b, b.cells[0]))
  assert.equal(accept(b, snapshot, snapshot.cells[0], "Methods"), false)
})

test("reordering affects TeX but translations follow the original IDs", () => {
  const b = translated()
  const first = b.cells[0]
  change(b, { type: "insert", id: first.id })
  assert.equal(pending(b, b.cells[1]), false)
  b.cells[1].source = "引言"
  const snap = structuredClone(b)
  change(b, { type: "down", id: first.id })
  assert.equal(accept(b, snap, snap.cells[1], "Introduction"), true)
  assert.equal(render(b), "Introduction\n\nMethod\n")
  change(b, { type: "delete", id: first.id })
  assert.equal(accept(b, snap, snap.cells[0], "Outdated"), false)
  change(b, { type: "delete", id: b.cells[0].id })
  assert.equal(render(b), "")
  assert.equal(b.cells.length, 1)
})

test("malformed data and duplicate cell IDs are rejected", () => {
  const b = translated()
  b.cells.push(b.cells[0])
  assert.throws(() => decode(encode(b)))
  assert.throws(() => decode("{}"))
  assert.throws(() => decode("{"))
  assert.equal(decode("").cells.length, 1)
})

for (const chapter of ["introduction", "method"]) {
  test("sample chapter is synchronized: " + chapter, () => {
    const path = "examples/paper/sections/" + chapter
    const book = decode(readFileSync(path + ".lwu", "utf8"))
    const tex = readFileSync(path + ".tex", "utf8")
    assert.equal(render(book), tex)
    assert.equal(book.exported, digest(tex))
    assert(book.cells.every(c => !pending(book, c)))
  })
}
