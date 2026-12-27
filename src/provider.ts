import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import path from "node:path"
import { parseEnv } from "node:util"
import * as vscode from "vscode"
import type { Book } from "./book"

const protocols = [
  { label: "OpenAI 兼容 · Chat Completions", value: "chat" },
  { label: "Responses", value: "responses" },
  { label: "Messages", value: "messages" }
] as const
type Protocol = typeof protocols[number]["value"]

function executable(name: string) {
  if (path.isAbsolute(name)) return name
  const local = path.join(homedir(), ".local", "bin", name + (process.platform === "win32" ? ".exe" : ""))
  return existsSync(local) ? local : name
}

function secretKey(base: string) {
  return "langWithu.apiKey:" + base.trim().replace(/\/+$/, "").replace(/\/(chat\/completions|responses|messages)$/, "")
}

export async function setKey(ctx: vscode.ExtensionContext) {
  const url = vscode.workspace.getConfiguration("langWithu").get<string>("api.baseUrl")!
  const key = await vscode.window.showInputBox({
    title: "Lang WithU · " + url, password: true, ignoreFocusOut: true,
    prompt: "输入 API 密钥，留空移除已保存的密钥。支持无需密钥的本地服务。"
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
    const baseUrl = config.get<string>("api.baseUrl")!
    const protocol = config.get<Protocol>("api.protocol", "chat")
    return { provider: "api", protocol, baseUrl, apiKey: await ctx.secrets.get(secretKey(baseUrl)) }
  }
  return { provider: "codex", codexPath: executable(config.get<string>("codex.path")!) }
}

async function chooseModel(ctx: vscode.ExtensionContext, service: Connection, current: string) {
  const picker = vscode.window.createQuickPick<ModelChoice>()
  const controller = new AbortController()
  const codex = service.provider === "codex"
  picker.title = "选择翻译模型 · " + (codex ? "Codex" : "API")
  picker.placeholder = "按模型名搜索，或选择手动输入"
  picker.busy = true
  const populate = (models: string[], fallback = "") => {
    if (controller.signal.aborted) return
    const ids = [...new Set([current, ...models].filter(Boolean))]
    if (codex) ids.unshift("")
    picker.items = [
      ...ids.map(model => ({
        label: model || "Codex 默认模型", model,
        description: model === current ? "当前使用" : undefined
      })),
      { label: "$(edit) 手动输入模型 ID…", description: fallback, alwaysShow: true }
    ]
    const active = picker.items.find(item => item.model === current)
    if (active && !picker.value) picker.activeItems = [active]
  }
  populate([])
  const timeout = 8
  void runBackend(ctx, { operation: "models", ...service, timeout }, controller.signal)
    .then(({ models }) => populate(models ?? [], models?.length ? "" : "服务未返回可选模型"))
    .catch(() => populate([], "无法获取模型列表，可直接填写"))
    .finally(() => { if (!controller.signal.aborted) picker.busy = false })

  const selected = await new Promise<ModelChoice | undefined>(resolve => {
    picker.onDidAccept(() => {
      const choice = picker.selectedItems[0]
      if (choice) { resolve(choice); picker.hide() }
    })
    picker.onDidHide(() => resolve(undefined))
    picker.show()
  })
  controller.abort()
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
  const model = await chooseModel(ctx, service, config.get<string>(key) ?? "")
  if (model !== undefined) await config.update(key, model, vscode.ConfigurationTarget.Global)
}

async function configureApi(ctx: vscode.ExtensionContext, credentials?: { baseUrl: string, apiKey: string }) {
  const config = vscode.workspace.getConfiguration("langWithu")
  const pick = await vscode.window.showQuickPick(protocols, { title: "选择 API 协议" })
  if (!pick) return
  const protocol = pick.value
  const baseUrl = credentials?.baseUrl ?? (await vscode.window.showInputBox({
    title: "API 地址 · " + pick.label, value: config.get("api.baseUrl"), ignoreFocusOut: true,
    validateInput: s => /^https?:\/\/[^\s]+$/.test(s.trim()) ? null : "请输入完整的 HTTP 或 HTTPS 地址"
  }))?.trim()
  if (!baseUrl) return
  const key = secretKey(baseUrl)
  let apiKey = credentials?.apiKey
  if (!credentials) {
    const saved = await ctx.secrets.get(key)
    const input = await vscode.window.showInputBox({
      title: "API 密钥 · " + baseUrl, password: true, ignoreFocusOut: true,
      prompt: saved ? "留空沿用此地址已保存的密钥" : "免密服务可留空"
    })
    if (input === undefined) return
    apiKey = input.trim() || saved
  }
  const current = key === secretKey(config.get<string>("api.baseUrl")!) ? config.get<string>("api.model")! : ""
  const model = await chooseModel(ctx, { provider: "api", protocol, baseUrl, apiKey }, current)
  if (!model) return
  if (apiKey) await ctx.secrets.store(key, apiKey)
  await config.update("api.baseUrl", baseUrl, vscode.ConfigurationTarget.Global)
  await config.update("api.model", model, vscode.ConfigurationTarget.Global)
  await config.update("api.protocol", protocol, vscode.ConfigurationTarget.Global)
  await config.update("provider", "api", vscode.ConfigurationTarget.Global)
}

export async function importDeepSeek(ctx: vscode.ExtensionContext) {
  const workspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? homedir()
  let dir = workspace
  while (!existsSync(path.join(dir, ".env")) && dir !== path.dirname(dir)) dir = path.dirname(dir)
  const found = path.join(dir, ".env")
  const file = await vscode.window.showInputBox({
    title: "从 .env 导入 DeepSeek",
    value: existsSync(found) ? found : path.join(workspace, ".env"),
    prompt: "确认文件路径。仅使用 DS_BASE_URL 和 DS_API_KEY，选好模型后密钥存入 VS Code。",
    ignoreFocusOut: true
  })
  if (!file?.trim()) return
  let env: ReturnType<typeof parseEnv>
  try {
    env = parseEnv(await readFile(path.resolve(workspace, file.trim()), "utf8"))
  } catch {
    throw new Error("无法读取 .env，请检查文件路径与格式。")
  }
  const baseUrl = env.DS_BASE_URL?.trim().replace(/\/+$/, "")
  const apiKey = env.DS_API_KEY?.trim()
  if (!apiKey) throw new Error(".env 缺少 DS_API_KEY。")
  if (!baseUrl || !/^https:\/\/api\.deepseek\.com(?:\/anthropic)?(?:\/v1)?$/i.test(baseUrl)) {
    throw new Error("请将 DS_BASE_URL 设置为 https://api.deepseek.com。其他服务请使用自定义 API。")
  }
  await configureApi(ctx, { baseUrl: "https://api.deepseek.com", apiKey })
}

export async function configure(ctx: vscode.ExtensionContext) {
  const config = vscode.workspace.getConfiguration("langWithu")
  const configured = config.get("provider") === "api" ||
    ["api.baseUrl", "api.model"].some(key => config.inspect(key)?.globalValue !== undefined)
  const pick = await vscode.window.showQuickPick([
    { label: "Codex", description: config.get<string>("codex.model") || "本机 CLI 默认模型", value: "codex" },
    ...(configured ? protocols.map(p => ({ ...p, description: config.get<string>("api.model") })) : []),
    { label: "从 .env 导入 DeepSeek…", value: "env" },
    { label: configured ? "配置 API 连接…" : "自定义 API…", value: "connect" },
    { label: "翻译提示词与其他设置", value: "settings" }
  ], { title: "Lang WithU · 翻译服务和协议" })
  if (!pick) return
  if (pick.value === "settings") {
    await vscode.commands.executeCommand("workbench.action.openSettings", "@ext:" + ctx.extension.id)
    return
  }
  if (pick.value === "env") return importDeepSeek(ctx)
  if (pick.value === "connect") return configureApi(ctx)
  if (pick.value !== "codex") {
    await config.update("api.protocol", pick.value, vscode.ConfigurationTarget.Global)
  }
  await config.update("provider", pick.value === "codex" ? "codex" : "api", vscode.ConfigurationTarget.Global)
}

// Keep all cells in a single save on the same model, even if settings change mid-flight.
export function createTranslator(ctx: vscode.ExtensionContext, uri: vscode.Uri, book: Book, signal: AbortSignal) {
  const config = vscode.workspace.getConfiguration("langWithu", uri)
  const options = {
    sourceLanguage: book.sourceLanguage, targetLanguage: book.targetLanguage,
    prompt: config.get("prompt"), model: config.get(config.get("provider") + ".model"),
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
