import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { projectKeys } from "../src/references"

test("labels follow the root's inputs, use unsaved edits and ignore comments and unrelated files", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "lwu-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const root = path.join(dir, "paper.tex")
  const chapter = path.join(dir, "sections/intro.tex")
  await mkdir(path.dirname(chapter))
  await writeFile(root, [
    "\\label{root} \\input{missing} \\input{sections/intro} \\include{sections/results.tex}",
    "% \\label{comment} \\input{other}", "\\\\label{linebreak} \\label{#1}"
  ].join("\n"))
  await writeFile(chapter, "\\label{stale}")
  await writeFile(path.join(dir, "sections/results.tex"), "\\subfile{extra} \\input{paper}")
  await writeFile(path.join(dir, "sections/extra.tex"), "50\\% \\label{fig:extra}")
  await writeFile(path.join(dir, "other.tex"), "\\label{unrelated}")
  const keys = await projectKeys("ref", root, chapter, file => file === chapter ?
    "\\label{sec:live}\n\\label{sec:live}\\bibitem{book}" : undefined)
  assert.deepEqual(keys.sort(), ["fig:extra", "root", "sec:live"])
})

test("citations include BibTeX, biblatex and inline entries, even in an unlinked chapter", async () => {
  const root = path.resolve("paper.tex")
  const chapter = path.resolve("draft.tex")
  const open = new Map([
    [root, "\\bibliography{one, two.bib}\n\\addbibresource[location=local]{three.bib}\n% \\bibliography{other}"],
    [chapter, "\\bibitem[Author (2026)]{inline}\\label{not-a-citation}"],
    [path.resolve("one.bib"), "\uFEFF@article{first, title={One}}\n@string{ignored,}\n@comment{ignored,}"],
    [path.resolve("two.bib"), "  @InProceedings(\n  zhang.25, title={Two})\n% @misc{commented,}"],
    [path.resolve("three.bib"), "@misc{zhang.25,}\n@book{foo:bar-2,}\n@preamble{ignored,}"],
    [path.resolve("other.bib"), "@article{unrelated,}"]
  ])
  const keys = await projectKeys("cite", root, chapter, file => open.get(file))
  assert.deepEqual(keys.sort(), ["first", "foo:bar-2", "inline", "zhang.25"])
})
