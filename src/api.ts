export const protocols = [
  { label: "OpenAI 兼容 · Chat Completions", value: "chat" },
  { label: "Responses", value: "responses" },
  { label: "Messages", value: "messages" }
] as const

export type Protocol = typeof protocols[number]["value"]
export const keyNotice = "API Key 由 VS Code 加密保存在本地。"

export function validateBaseUrl(input: string): string {
  const value = input.trim()
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error("请输入完整的 Base URL，例如 https://api.deepseek.com。")
  }
  if (!/^https?:\/\/[^/]/i.test(value) || /[\\\s]/.test(value) || !url.hostname) {
    throw new Error("Base URL 需要以 https:// 或 http:// 开头。")
  }
  if (url.username || url.password || url.hash ||
      [...url.searchParams.keys()].some(k => /^(?:api[-_]?key|key|token|access[-_]?token|authorization|secret|sig)$/i.test(k))) {
    throw new Error("请从 Base URL 移除账号、密钥或片段，将 API Key 填在专用输入框。")
  }
  return value
}

// Preserve the key names used by earlier versions, including full endpoint URLs.
export function secretKey(base: string) {
  const url = base.trim().replace(/\/+$/, "")
  const endpoint = /^(https?:\/\/[^/?#]+(?:\/[^?#]*)?)\/(?:chat\/completions|responses|messages)$/
  return "langWithu.apiKey:" + url.replace(endpoint, "$1")
}
