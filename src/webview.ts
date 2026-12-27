import { randomBytes } from "node:crypto"
import * as vscode from "vscode"

export function renderWebview(ctx: vscode.ExtensionContext, view: vscode.Webview, name: "notebook" | "api") {
  const assets = vscode.Uri.joinPath(ctx.extensionUri, "dist")
  view.options = { enableScripts: true, localResourceRoots: [assets] }
  const url = (file: string) => view.asWebviewUri(vscode.Uri.joinPath(assets, file)).toString()
  const nonce = randomBytes(18).toString("base64")
  view.html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src ${view.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; form-action 'none'; base-uri 'none'">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <link rel="stylesheet" href="${url(name + ".css")}"></head>
    <body><script nonce="${nonce}" src="${url(name + ".js")}"></script></body></html>`
}
