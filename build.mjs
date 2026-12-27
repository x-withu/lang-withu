import { build } from "esbuild"
import { readFile, writeFile } from "node:fs/promises"

const options = { bundle: true, minify: true, target: "es2022", legalComments: "inline" }
await build({
  ...options, entryPoints: ["src/extension.ts"], platform: "node",
  outfile: "dist/extension.js", external: ["vscode"]
})
const result = await build({
  ...options, entryPoints: ["ui/notebook.ts"], platform: "browser",
  outfile: "dist/notebook.js", metafile: true
})
const packages = new Set(Object.keys(result.metafile.inputs).map(
  name => name.match(/^node_modules\/((?:@[^/]+\/)?[^/]+)/)?.[1]
).filter(Boolean))
const licenses = []
for (const name of [...packages].sort()) {
  const license = await readFile(`node_modules/${name}/LICENSE`, "utf8")
  licenses.push(name + "\n\n" + license.trim())
}
await writeFile("THIRD_PARTY_NOTICES.txt", licenses.join("\n\n---------\n\n") + "\n")
