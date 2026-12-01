/**
 * Encryption-at-rest for DB-managed webhook signing secrets (#21).
 *
 * Derives an AES-256-GCM key from `resolveSecret(config)` via Web Crypto HKDF with a
 * webhook-specific info string. Works identically on Node, Bun, Deno, and Cloudflare Workers.
 *
 * Note: rotating `XENON_SECRET` / `config.auth.secret` invalidates previously encrypted
 * webhook secrets; affected endpoints must rotate their signing secret.
 */
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const HKDF_SALT = encoder.encode("xenon-cms:webhook-secret-salt-v1");
const HKDF_INFO = encoder.encode("xenon-cms:webhook-secret-v1");
const CIPHERTEXT_PREFIX = "enc:v1:";

const derivedKeyCache = new Map<string, Promise<CryptoKey>>();

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((text.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function deriveWebhookEncryptionKey(appSecret: string): Promise<CryptoKey> {
  let key = derivedKeyCache.get(appSecret);
  if (!key) {
    key = (async () => {
      const baseKey = await crypto.subtle.importKey("raw", encoder.encode(appSecret), "HKDF", false, ["deriveKey"]);
      return crypto.subtle.deriveKey(
        { name: "HKDF", hash: "SHA-256", salt: HKDF_SALT, info: HKDF_INFO },
        baseKey,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
      );
    })().catch((err) => {
      derivedKeyCache.delete(appSecret);
      throw err;
    });
    derivedKeyCache.set(appSecret, key);
  }
  return key;
}

/** Generate a fresh signing secret (`whsec_<43-char-random>`). */
export function generateWebhookSecret(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return `whsec_${toBase64Url(bytes)}`;
}

/** Extract a safe display hint from a signing secret (last 4 chars). */
export function webhookSecretHint(secret: string): string {
  const clean = secret.trim();
  const suffix = clean.length >= 4 ? clean.slice(-4) : clean;
  return `whsec_••••${suffix}`;
}

/** Encrypt a raw webhook secret using AES-256-GCM keyed via HKDF from `appSecret`. */
export async function encryptWebhookSecret(plaintext: string, appSecret: string): Promise<string> {
  const key = await deriveWebhookEncryptionKey(appSecret);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoder.encode(plaintext)),
  );
  return `${CIPHERTEXT_PREFIX}${toBase64Url(iv)}.${toBase64Url(ciphertext)}`;
}

/** Decrypt a stored webhook secret ciphertext using AES-256-GCM keyed via HKDF from `appSecret`. */
export async function decryptWebhookSecret(stored: string, appSecret: string): Promise<string> {
  if (!stored.startsWith(CIPHERTEXT_PREFIX)) {
    throw new Error("[xenon] Unsupported webhook secret format.");
  }
  const rest = stored.slice(CIPHERTEXT_PREFIX.length);
  const dot = rest.indexOf(".");
  if (dot <= 0 || dot === rest.length - 1) {
    throw new Error("[xenon] Corrupted webhook secret ciphertext.");
  }
  try {
    const iv = fromBase64Url(rest.slice(0, dot));
    const ciphertext = fromBase64Url(rest.slice(dot + 1));
    const key = await deriveWebhookEncryptionKey(appSecret);
    const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
    return decoder.decode(plaintext);
  } catch {
    throw new Error(
      "[xenon] Could not decrypt stored webhook secret. If XENON_SECRET was rotated, rotate the webhook's signing secret.",
    );
  }
}
