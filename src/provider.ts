import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"
import * as vscode from "vscode"
import type { Book } from "./book"
import { keyNotice, protocols, secretKey, validateBaseUrl, type Protocol } from "./api"
import { renderWebview } from "./webview"

function executable(name: string) {
  if (path.isAbsolute(name)) return name
  const local = path.join(homedir(), ".local", "bin", name + (process.platform === "win32" ? ".exe" : ""))
  return existsSync(local) ? local : name
}

export async function setKey(ctx: vscode.ExtensionContext) {
  const url = validateBaseUrl(vscode.workspace.getConfiguration("langWithu").get<string>("api.baseUrl")!)
  const key = await vscode.window.showInputBox({
    title: "Lang WithU · " + url, password: true, ignoreFocusOut: true,
    placeHolder: "输入新的 API Key，留空移除已保存的密钥", prompt: keyNotice
  })
  if (key === undefined) return
  if (key.trim()) await ctx.secrets.store(secretKey(url), key.trim())
  else await ctx.secrets.delete(secretKey(url))
}

type Connection =
  | { provider: "codex", codexPath: string }
  | { provider: "api", protocol: Protocol, baseUrl: string, apiKey?: string }

type ModelChoice = vscode.QuickPickItem & { model?: string }

async function connection(ctx: vscode.ExtensionContext, config: vscode.WorkspaceConfiguration): Promise<Connection> {
  if (config.get("provider") === "api") {
    const baseUrl = validateBaseUrl(config.get<string>("api.baseUrl")!)
    const protocol = config.get<Protocol>("api.protocol", "chat")
    return { provider: "api", protocol, baseUrl, apiKey: await ctx.secrets.get(secretKey(baseUrl)) }
  }
  return { provider: "codex", codexPath: executable(config.get<string>("codex.path")!) }
}

async function chooseModel(ctx: vscode.ExtensionContext, service: Connection, current: string, signal?: AbortSignal) {
  const codex = service.provider === "codex"
  const result = await runBackend(ctx, { operation: "models", ...service, timeout: 8 }, signal ?? new AbortController().signal)
    .catch(error => {
      if (codex) return { models: [] }
      throw error
    })
  if (signal?.aborted) return
  const models = result.models ?? []
  const ids = codex ? ["", ...models] : models
  const items: ModelChoice[] = ids.map(model => ({
    label: model || "Codex 默认模型", model, description: model === current ? "当前使用" : undefined
  }))
  if (codex || !models.length) {
    items.push({
      label: "$(edit) 手动输入模型 ID…", alwaysShow: true,
      description: models.length ? undefined : "服务未提供模型列表"
    })
  }

  const picker = vscode.window.createQuickPick<ModelChoice>()
  picker.title = "选择翻译模型 · " + (codex ? "Codex" : "API")
  picker.placeholder = models.length ? "按模型名搜索" : "请手动输入模型 ID"
  picker.items = items
  const active = items.find(item => item.model === current)
  if (active) picker.activeItems = [active]
  const hide = () => picker.hide()
  signal?.addEventListener("abort", hide)
  const selected = await new Promise<ModelChoice | undefined>(resolve => {
    picker.onDidAccept(() => {
      const choice = picker.selectedItems[0]
      if (choice) { resolve(choice); picker.hide() }
    })
    picker.onDidHide(() => resolve(undefined))
    picker.show()
  })
  signal?.removeEventListener("abort", hide)
  const filter = picker.value
  picker.dispose()
  if (!selected || selected.model !== undefined) return selected?.model
  return (await vscode.window.showInputBox({
    title: "手动输入翻译模型 ID", value: filter || current, ignoreFocusOut: true,
    validateInput: value => value.trim() ? null : "请填写模型 ID"
  }))?.trim()
}

export async function selectModel(ctx: vscode.ExtensionContext) {
  const config = vscode.workspace.getConfiguration("langWithu")
  const service = await connection(ctx, config)
  const key = service.provider + ".model"
  const model = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Window, title: "正在获取翻译模型" },
    () => chooseModel(ctx, service, config.get<string>(key) ?? "")
  )
  if (model !== undefined) await config.update(key, model, vscode.ConfigurationTarget.Global)
}

function apiConfigured(config: vscode.WorkspaceConfiguration) {
  return config.get("provider") === "api" ||
    ["api.baseUrl", "api.model"].some(key => config.inspect(key)?.globalValue !== undefined)
}

let apiPanel: vscode.WebviewPanel | undefined

export function configureApi(ctx: vscode.ExtensionContext) {
  if (apiPanel) {
    apiPanel.reveal()
    return
  }
  const panel = vscode.window.createWebviewPanel(
    "langWithu.apiSettings", "Lang WithU · 配置 API", vscode.ViewColumn.Active,
    { retainContextWhenHidden: true }
  )
  apiPanel = panel
  const controller = new AbortController()
  const { signal } = controller
  panel.onDidDispose(() => {
    controller.abort()
    apiPanel = undefined
  })
  let busy = false
  panel.webview.onDidReceiveMessage(async message => {
    if (message.type === "close") { panel.dispose(); return }
    const config = vscode.workspace.getConfiguration("langWithu")
    const currentUrl = apiConfigured(config) ? config.get<string>("api.baseUrl")! : ""
    if (message.type === "ready") {
      // The form never receives a saved credential.
      let baseUrl = ""
      if (currentUrl) {
        try { baseUrl = validateBaseUrl(currentUrl) }
        catch { /* Omit invalid or credential-bearing URLs from the page. */ }
      }
      void panel.webview.postMessage({ type: "init", baseUrl, protocol: config.get("api.protocol") })
      return
    }
    if (message.type !== "connect" || busy) return
    busy = true
    try {
      const protocol = protocols.find(p => p.value === message.protocol)?.value
      if (!protocol) throw new Error("请选择 API 协议。")
      const baseUrl = validateBaseUrl(message.baseUrl)
      const key = secretKey(baseUrl)
      const input = message.apiKey.trim()
      const apiKey = input || await ctx.secrets.get(key)
      const current = key === secretKey(currentUrl) ? config.get<string>("api.model")! : ""
      const model = await chooseModel(ctx, { provider: "api", protocol, baseUrl, apiKey }, current, signal)
      if (!model || signal.aborted) return
      if (input) await ctx.secrets.store(key, input)
      await config.update("api.baseUrl", baseUrl, vscode.ConfigurationTarget.Global)
      await config.update("api.model", model, vscode.ConfigurationTarget.Global)
      await config.update("api.protocol", protocol, vscode.ConfigurationTarget.Global)
      await config.update("provider", "api", vscode.ConfigurationTarget.Global)
      panel.dispose()
    } catch (error) {
      if (!signal.aborted) {
        void panel.webview.postMessage({ type: "error", text: error instanceof Error ? error.message : "连接失败。" })
      }
    } finally {
      busy = false
      if (!signal.aborted) void panel.webview.postMessage({ type: "idle" })
    }
  })
  renderWebview(ctx, panel.webview, "api")
}

export async function configure(ctx: vscode.ExtensionContext) {
  const config = vscode.workspace.getConfiguration("langWithu")
  const configured = apiConfigured(config)
  const pick = await vscode.window.showQuickPick([
    { label: "Codex", description: config.get<string>("codex.model") || "本机 CLI 默认模型", value: "codex" },
    ...(configured ? protocols.map(p => ({ ...p, description: config.get<string>("api.model") })) : []),
    { label: "配置自定义 API…", description: "Base URL 和 API Key", value: "connect" },
    { label: "翻译提示词与其他设置", value: "settings" }
  ], { title: "Lang WithU · 翻译服务和协议" })
  if (!pick) return
  if (pick.value === "settings") {
    await vscode.commands.executeCommand("workbench.action.openSettings", "@ext:" + ctx.extension.id)
    return
  }
  if (pick.value === "connect") return configureApi(ctx)
  if (pick.value !== "codex") {
    await config.update("api.protocol", pick.value, vscode.ConfigurationTarget.Global)
  }
  await config.update("provider", pick.value === "codex" ? "codex" : "api", vscode.ConfigurationTarget.Global)
}

// Keep all cells in a single save on the same model, even if settings change mid-flight.
export function createTranslator(ctx: vscode.ExtensionContext, uri: vscode.Uri, book: Book, signal: AbortSignal) {
  const config = vscode.workspace.getConfiguration("langWithu", uri)
  const provider = config.get<string>("provider")!
  const options = {
    sourceLanguage: book.sourceLanguage, targetLanguage: book.targetLanguage,
    prompt: config.get("prompt"), model: config.get(provider + ".model"),
    effort: config.get(provider + ".reasoningEffort"),
    timeout: config.get<number>("timeoutSeconds")!
  }
  let service: Promise<Connection> | undefined
  return async (source: string) => {
    if (!source.trim()) return ""
    service ??= connection(ctx, config)
    const result = await runBackend(ctx, { ...await service, ...options, source }, signal)
    if (typeof result.target !== "string") throw new Error("译文无效。")
    return result.target
  }
}

function runBackend(ctx: vscode.ExtensionContext, input: { timeout: number, [key: string]: unknown },
  signal: AbortSignal): Promise<{ target?: string, models?: string[] }> {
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
    const timer = setTimeout(stop, (input.timeout + 10) * 1000)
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
        if (result.error) throw new Error(result.error)
        resolve(result)
      } catch (e) { reject(e) }
    })
    child.stdin.end(JSON.stringify(input))
  })
}
