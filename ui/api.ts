import { ArrowRight, Cable, createElement, LockKeyhole } from "lucide"
import { keyNotice, protocols } from "../src/api"
import "./api.css"

declare function acquireVsCodeApi(): { postMessage(message: unknown): void }

const api = acquireVsCodeApi()
document.body.innerHTML = `
  <main>
    <header><span class="brand">Lang WithU</span><h1>配置翻译 API</h1></header>
    <form autocomplete="off">
      <fieldset disabled>
        <label for="protocol">接口协议</label>
        <select id="protocol"></select>
        <label for="base-url">Base URL</label>
        <input id="base-url" type="url" required placeholder="https://api.deepseek.com"
               spellcheck="false" autocapitalize="none" autocomplete="off">
        <label for="api-key">API Key</label>
        <input id="api-key" type="password" placeholder="输入密钥，免密服务可留空"
               aria-describedby="notice" autocomplete="off" spellcheck="false">
        <small id="notice"></small>
      </fieldset>
      <div role="alert" hidden></div>
      <footer>
        <button id="cancel" type="button">取消</button>
        <button id="connect" type="submit" disabled><span>获取并选择模型</span></button>
      </footer>
      <p>选定模型后自动保存并启用。</p>
    </form>
  </main>`

const form = document.querySelector("form")!
const fields = document.querySelector("fieldset")!
const protocol = document.querySelector("select")!
const url = document.querySelector<HTMLInputElement>("#base-url")!
const key = document.querySelector<HTMLInputElement>("#api-key")!
const error = document.querySelector<HTMLElement>("[role=alert]")!
const connect = document.querySelector<HTMLButtonElement>("#connect")!
const iconSize = { width: 14, height: 14, "aria-hidden": "true" }
document.querySelector(".brand")!.prepend(createElement(Cable, iconSize))
document.querySelector("#notice")!.append(createElement(LockKeyhole, iconSize), keyNotice)
connect.append(createElement(ArrowRight, iconSize))
for (const item of protocols) protocol.add(new Option(item.label, item.value))

function busy(loading: boolean) {
  connect.disabled = fields.disabled = loading
  connect.querySelector("span")!.textContent = loading ? "正在获取模型…" : "获取并选择模型"
}

let savedUrl = ""
url.addEventListener("input", () => {
  // A key typed for one service should not follow an address edit.
  key.value = ""
  key.placeholder = savedUrl && url.value === savedUrl
    ? "留空沿用此地址的密钥，或输入新密钥"
    : "输入密钥，免密服务可留空"
})
form.addEventListener("input", () => { error.hidden = true })

function close() {
  key.value = ""
  api.postMessage({ type: "close" })
}

document.querySelector("#cancel")!.addEventListener("click", close)
window.addEventListener("keydown", event => {
  if (event.key === "Escape" && !event.isComposing) close()
})
form.addEventListener("submit", event => {
  event.preventDefault()
  if (connect.disabled) return
  error.hidden = true
  busy(true)
  api.postMessage({ type: "connect", baseUrl: url.value.trim(), apiKey: key.value, protocol: protocol.value })
})
window.addEventListener("message", ({ data }) => {
  if (data.type === "init") {
    url.value = savedUrl = data.baseUrl
    protocol.value = data.protocol
    if (savedUrl) key.placeholder = "留空沿用此地址的密钥，或输入新密钥"
    busy(false)
    url.focus()
  } else if (data.type === "error") {
    error.textContent = data.text
    error.hidden = false
  } else if (data.type === "idle") {
    busy(false)
    if (!error.hidden) key.focus()
  }
})
api.postMessage({ type: "ready" })
