import { createSign } from "node:crypto"
import { readFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"

const DEFAULT_KEY = path.join(os.homedir(), ".config/secrets/lyddia-voice-gcp-sa.json")
const TOKEN_URL = "https://oauth2.googleapis.com/token"
const SCOPE = "https://www.googleapis.com/auth/cloud-platform"

const key = JSON.parse(readFileSync(process.env.GOOGLE_APPLICATION_CREDENTIALS ?? DEFAULT_KEY, "utf8"))
let cached

const base64url = (value) => Buffer.from(JSON.stringify(value)).toString("base64url")

async function accessToken() {
  const now = Math.floor(Date.now() / 1000)
  if (cached && cached.expiresAt > now + 60) return cached.value
  const unsigned = `${base64url({ alg: "RS256", typ: "JWT" })}.${base64url({ iss: key.client_email, scope: SCOPE, aud: TOKEN_URL, iat: now, exp: now + 3600 })}`
  const signature = createSign("RSA-SHA256").update(unsigned).sign(key.private_key).toString("base64url")
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${signature}` }),
  })
  if (!response.ok) throw new Error(`Token exchange failed with HTTP ${String(response.status)}: ${await response.text()}`)
  const { access_token, expires_in } = await response.json()
  cached = { value: access_token, expiresAt: now + expires_in }
  return cached.value
}

export async function vertex(location, model, method, body) {
  const host = location === "global" ? "aiplatform.googleapis.com" : `${location}-aiplatform.googleapis.com`
  const url = `https://${host}/v1/projects/${key.project_id}/locations/${location}/publishers/google/models/${model}:${method}`
  const response = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${await accessToken()}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  if (!response.ok) throw new Error(`${model} failed with HTTP ${String(response.status)}: ${(await response.text()).slice(0, 600)}`)
  return response.json()
}
