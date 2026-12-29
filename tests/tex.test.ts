import { test, type TestContext } from "node:test"
import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { decode, digest, encode, pending, render } from "../src/book"
import { importTex } from "../src/tex"

async function project(t: TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), "lwu-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test("main.tex is its own root and imports without translating or expanding inputs", async t => {
  const dir = await project(t)
  const file = path.join(dir, "main.tex")
  const tex = "\\documentclass{article}\n\n\n\n\\begin{document}\n\\input{intro}\n\n\\end{document}\n"
  await writeFile(file, tex)
  const book = decode(encode(await importTex(file, dir)))
  assert.equal(book.root, "main.tex")
  assert.equal(book.cells.length, 3)
  assert.ok(book.cells.every(c => c.source === c.target && !pending(book, c)))
  assert.equal(book.exported, digest(tex))
  assert.equal(render(book), tex)
  assert.equal(await readFile(file, "utf8"), tex)
})

test("a standalone document takes precedence over a neighboring main.tex", async t => {
  const dir = await project(t)
  await writeFile(path.join(dir, "main.tex"), "")
  const file = path.join(dir, "poster.tex")
  await writeFile(file, "% poster\n  \\documentclass[12pt]{article}\n")
  assert.equal((await importTex(file, dir)).root, "poster.tex")
})

test("a section inherits the closest main.tex, ignoring commented document commands", async t => {
  const dir = await project(t)
  const nested = path.join(dir, "paper")
  await mkdir(path.join(nested, "sections"), { recursive: true })
  await writeFile(path.join(dir, "main.tex"), "")
  await writeFile(path.join(nested, "main.tex"), "")
  const file = path.join(nested, "sections", "intro.tex")
  await writeFile(file, "% \\documentclass{article}\n% \\begin{document}\n\\section{Intro}")
  assert.equal((await importTex(file, dir)).root, "../main.tex")
})

test("an explicit TeX root directive supports a custom master file", async t => {
  const dir = await project(t)
  await writeFile(path.join(dir, "paper.tex"), "")
  await writeFile(path.join(dir, "main.tex"), "")
  const file = path.join(dir, "intro.tex")
  await writeFile(file, "% !TEX root = ./paper.tex\r\n\\section{Intro}\r\n")
  assert.equal((await importTex(file, dir)).root, "paper.tex")
})

test("a loose file can open without a root and keeps the configured languages", async t => {
  const dir = await project(t)
  await writeFile(path.join(dir, "main.tex"), "")
  const workspace = path.join(dir, "notes")
  await mkdir(workspace)
  const file = path.join(workspace, "draft.tex")
  await writeFile(file, "")
  const book = await importTex(file, workspace, "Deutsch", "中文")
  assert.equal(book.root, "draft.tex")
  assert.equal(book.sourceLanguage, "Deutsch")
  assert.equal(book.targetLanguage, "中文")
  assert.equal(book.cells.length, 1)
  assert.equal(render(book), "")
})
