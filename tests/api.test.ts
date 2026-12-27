import assert from "node:assert/strict"
import { test } from "node:test"
import { secretKey, validateBaseUrl } from "../src/api"

test("API settings accept a service root, a local endpoint or a versioned URL", () => {
  for (const base of ["https://api.deepseek.com", "http://localhost:1234/v1", "https://example.org/v1/messages?api-version=1"]) {
    assert.equal(validateBaseUrl(" " + base + " "), base)
  }
})

test("reject credentials in Base URL before writing plain text settings", () => {
  for (const url of [
    "https://example.org/v1?api_key=private-value",
    "https://example.org/v1?%74oken=private-value",
    "https://user:private-value@example.org/v1",
    "https://example.org/#private-value"
  ]) {
    assert.throws(() => validateBaseUrl(url), error =>
      error instanceof Error && !error.message.includes("private-value"))
  }
})

test("reject invalid URLs and unsupported schemes", () => {
  for (const url of ["ftp://example.org", "example.org", "https://", "https://example.org/ /v1", "http:///example.org"]) {
    assert.throws(() => validateBaseUrl(url))
  }
})

test("retain previously saved keys for supported API endpoints", () => {
  const base = "https://example.org/v1"
  for (const suffix of ["", "/", "/responses", "/messages/", "/chat/completions"]) {
    assert.equal(secretKey(base + suffix), "langWithu.apiKey:" + base)
  }
})

test("separate credentials for different providers, paths and schemes", () => {
  const urls = [
    "https://example.org/v1", "http://example.org/v1", "https://example.org/v2",
    "https://example.org:8443/v1", "https://example.com/v1",
    "https://responses", "https://messages"
  ]
  assert.equal(new Set(urls.map(secretKey)).size, urls.length)
})
