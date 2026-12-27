import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"
import * as vscode from "vscode"
import type { Book } from "./book"

function executable(name: string) {
  if (path.isAbsolute(name)) return name
  const local = path.join(homedir(), ".local", "bin", name + (process.platform === "win32" ? ".exe" : ""))
  return existsSync(local) ? local : name
}

function secretKey(base: string) {
  return "langWithu.apiKey:" + base.trim().replace(/\/+$/, "").replace(/\/chat\/completions$/, "")
}

export async function setKey(ctx: vscode.ExtensionContext, base?: string): Promise<boolean> {
  const url = base ?? vscode.workspace.getConfiguration("langWithu").get<string>("api.baseUrl")!
  const key = await vscode.window.showInputBox({
    title: "Lang WithU · " + url, password: true, ignoreFocusOut: true,
    prompt: "输入 API 密钥，留空移除已保存的密钥。支持无需密钥的本地服务。"
  })
  if (key === undefined) return false
  if (key.trim()) await ctx.secrets.store(secretKey(url), key.trim())
  else await ctx.secrets.delete(secretKey(url))
  return true
}

export async function configure(ctx: vscode.ExtensionContext) {
  const config = vscode.workspace.getConfiguration("langWithu")
  const pick = await vscode.window.showQuickPick([
    { label: "Codex", description: "使用本机已登录的 CLI", value: "codex" },
    { label: "自定义 API", description: "OpenAI Chat Completions", value: "api" },
    { label: "翻译提示词与其他设置", value: "settings" }
  ], { title: "Lang WithU · 翻译服务" })
  if (!pick) return
  if (pick.value === "settings") {
    await vscode.commands.executeCommand("workbench.action.openSettings", "@ext:" + ctx.extension.id)
    return
  }
  if (pick.value === "api") {
    const url = (await vscode.window.showInputBox({
      title: "API 地址", value: config.get("api.baseUrl"), ignoreFocusOut: true,
      validateInput: s => /^https?:\/\/[^\s]+$/.test(s.trim()) ? null : "请输入完整的 HTTP 或 HTTPS 地址"
    }))?.trim()
    if (!url) return
    const model = (await vscode.window.showInputBox({
      title: "模型名", value: config.get("api.model"), ignoreFocusOut: true
    }))?.trim()
    if (!model || !await setKey(ctx, url)) return
    await config.update("api.baseUrl", url, vscode.ConfigurationTarget.Global)
    await config.update("api.model", model, vscode.ConfigurationTarget.Global)
  }
  await config.update("provider", pick.value, vscode.ConfigurationTarget.Global)
}

export async function translate(ctx: vscode.ExtensionContext, uri: vscode.Uri, book: Book,
  source: string, signal: AbortSignal): Promise<string> {
  if (!source.trim()) return ""
  const config = vscode.workspace.getConfiguration("langWithu", uri)
  const provider = config.get<string>("provider")!
  const baseUrl = config.get<string>("api.baseUrl")!
  const timeout = config.get<number>("timeoutSeconds")!
  const input = {
    source, sourceLanguage: book.sourceLanguage, targetLanguage: book.targetLanguage,
    prompt: config.get("prompt"), provider, timeout, baseUrl,
    apiKey: provider === "api" ? await ctx.secrets.get(secretKey(baseUrl)) : undefined,
    model: config.get(provider + ".model"), codexPath: executable(config.get<string>("codex.path")!)
  }
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const args = ["run", "--no-config", "--offline", "--no-project", "--python", ">=3.10",
      "python", "-I", ctx.asAbsolutePath("backend/translate.py")]
    const child = spawn(executable("uv"), args, {
      cwd: ctx.extensionPath, shell: false, windowsHide: true, detached: process.platform !== "win32",
      env: { ...process.env, PYTHONUTF8: "1" }
    })
    const stop = () => {
      if (child.pid && process.platform !== "win32") {
        try { process.kill(-child.pid, "SIGKILL") } catch { /* already exited */ }
      } else child.kill()
    }
    signal.addEventListener("abort", stop, { once: true })
    const timer = setTimeout(stop, (timeout + 10) * 1000)
    let stdout = "", stderr = ""
    child.stdout.on("data", s => { stdout += s })
    child.stderr.setEncoding("utf8").on("data", s => { stderr += s })
    child.on("error", () => reject(new Error("无法启动 uv，请检查 uv 和 Python 3.10+。")))
    child.stdin.on("error", () => { /* on close we report the process failure */ })
    child.on("close", code => {
      clearTimeout(timer)
      signal.removeEventListener("abort", stop)
      try {
        signal.throwIfAborted()
        if (code !== 0) throw new Error(stderr.trim().slice(-300) || "翻译进程已停止。")
        const result = JSON.parse(stdout)
        if (typeof result.target !== "string") throw new Error(result.error ?? "译文无效。")
        resolve(result.target)
      } catch (e) { reject(e) }
    })
    child.stdin.end(JSON.stringify(input))
  })
}
