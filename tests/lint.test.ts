import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { blank, chapter, newBook, render } from "../src/book"
import { check, parseLint, texIssues, type TexSnapshot } from "../src/lint"

test("lint follows export order, skips blanks and keeps cell-local UTF-16 positions", () => {
  const book = newBook()
  book.cells = [
    { ...blank(), target: "first\n" }, { ...blank(), target: "  " },
    { ...blank(), target: "next\n中文😀 x" }
  ]
  const target = chapter(book, "target")
  assert.equal(target.text, render(book))
  assert.deepEqual(parseLint(target, "5:11:1:Error:2:bad: space\n99:1:1:Warning:1:ignored"), [
    { id: book.cells[2].id, field: "target", from: 9, to: 10, severity: "error",
      source: "ChkTeX 2", message: "bad: space" }
  ])
  assert.equal(chapter(book, "source").text, "")
})

test("ChkTeX checks across cells and locates references after tabs and Unicode",
  { skip: !!spawnSync("chktex", ["-W"]).error }, async () => {
    const book = newBook()
    book.cells = [
      { ...blank(), source: "\\begin{itemize}\n\\item 中文" },
      { ...blank(), source: "\t中文😀 \\ref{a}\n\\end{itemize}" }
    ]
    const issues = await check(chapter(book, "source"),
      { cwd: process.cwd(), command: "chktex", args: [] }, new AbortController().signal)
    const issue = issues.find(i => i.source === "ChkTeX 2")
    assert.equal(issue?.id, book.cells[1].id)
    assert.equal(issue?.from, 5)
    assert.equal(issue?.to, 6)
    assert.ok(!issues.some(i => i.source === "ChkTeX 9"))
  })

test("reports never split surrogate pairs and support zero-width errors at EOF", () => {
  const book = newBook()
  book.cells[0].source = "😀x\r\n文"
  const input = chapter(book, "source")
  const issues = parseLint(input, [
    "1:2:1:Warning:1:partial character",
    "2:4:0:Error:16:unclosed",
    "invalid line",
    "0:1:0:Error:16:invalid line number"
  ].join("\r\n"))
  assert.deepEqual(issues.map(i => [i.from, i.to, i.severity]), [[0, 2, "warning"], [5, 5, "error"]])
})

test("compiler diagnostics follow cell IDs and only apply to matching TeX", () => {
  const book = newBook()
  book.cells = [
    { ...blank(), target: "first" }, blank(), { ...blank(), target: "a\n😀 \\bad" }
  ]
  const snapshot: TexSnapshot = {
    text: "first\n\na\n😀 \\bad",
    diagnostics: [{
      range: { start: { line: 3, character: 3 }, end: { line: 3, character: 99 } },
      message: "Undefined control sequence.", severity: 0, source: "LaTeX"
    }]
  }
  const target = chapter(book, "target")
  const issues = texIssues(target, snapshot)
  assert.equal(issues.length, 1)
  assert.equal(issues[0].id, book.cells[2].id)
  assert.equal(issues[0].severity, "error")
  assert.equal(book.cells[2].target.slice(issues[0].from, issues[0].to), "\\bad")
  assert.deepEqual(texIssues(target, { ...snapshot, text: target.text }), issues)
  book.cells[2].target = "a\n😀 good"
  assert.deepEqual(texIssues(chapter(book, "target"), snapshot), [])
  assert.deepEqual(texIssues(target), [])
})

test("a custom checker reads the unsaved chapter from stdin and can exit nonzero for findings", async () => {
  const book = newBook()
  book.cells[0].source = "草稿"
  const script = `
    const text = require("node:fs").readFileSync(0, "utf8")
    if (text !== "草稿\\n" || !process.argv.includes("-I0") || !process.argv.includes("-n22")) process.exit(1)
    console.log("1:1:3:Warning:2:issue")
    process.exitCode = 2
  `
  const options = { cwd: process.cwd(), command: process.execPath, args: ["-e", script, "--", "-n22"] }
  const issues = await check(chapter(book, "source"), options, new AbortController().signal)
  assert.deepEqual(issues.map(i => [i.from, i.to, i.message]), [[0, 1, "issue"]])
})

test("missing and cancelled checker runs reject instead of returning a clean report", async () => {
  const book = newBook()
  book.cells[0].source = "text"
  const input = chapter(book, "source")
  const options = { cwd: process.cwd(), command: "missing-chktex-lang-withu", args: [] }
  const controller = new AbortController()
  await assert.rejects(check(input, options, controller.signal), { code: "ENOENT" })
  const job = check(input, { ...options, command: process.execPath, args: ["-e", "setTimeout(() => {}, 5000)", "--"] },
    controller.signal)
  controller.abort()
  await assert.rejects(job, { name: "AbortError" })
})
