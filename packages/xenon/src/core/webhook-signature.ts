/**
 * Isomorphic HMAC-SHA256 webhook signing and verification (Web Crypto API only).
 * Header format: `X-Xenon-Signature: t=<unix-seconds>,v1=<hex-hmac-sha256>`.
 * Signed message: `${t}.${rawJsonBody}`.
 */

export const WEBHOOK_SIGNATURE_HEADER = "X-Xenon-Signature";
export const WEBHOOK_EVENT_HEADER = "X-Xenon-Event";
export const WEBHOOK_DELIVERY_HEADER = "X-Xenon-Delivery";
export const WEBHOOK_ATTEMPT_HEADER = "X-Xenon-Attempt";

export const DEFAULT_WEBHOOK_TOLERANCE_SECONDS = 300;

const encoder = new TextEncoder();

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

function fromHex(hex: string): Uint8Array<ArrayBuffer> | null {
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

async function importHmacKey(secret: string, usage: "sign" | "verify"): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    [usage],
  );
}

export interface SignedWebhookPayload {
  /** Ready-to-send `X-Xenon-Signature` header value (`t=<sec>,v1=<hex>`). */
  header: string;
  /** Unix timestamp in seconds embedded in the signature. */
  timestamp: number;
  /** Lowercase hex HMAC-SHA256 digest. */
  signature: string;
}

/** Sign a raw JSON webhook payload with HMAC-SHA256 over `${timestamp}.${payload}`. */
export async function signWebhookPayload(
  payload: string,
  secret: string,
  timestamp = Math.floor(Date.now() / 1000),
): Promise<SignedWebhookPayload> {
  const ts = Math.floor(timestamp);
  const key = await importHmacKey(secret, "sign");
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(`${ts}.${payload}`)));
  const signature = toHex(digest);
  return {
    header: `t=${ts},v1=${signature}`,
    timestamp: ts,
    signature,
  };
}

export interface VerifyWebhookSignatureOptions {
  /** Maximum allowed age/skew in seconds (`0` disables timestamp check). Default `300` (5 min). */
  toleranceSeconds?: number;
  /** Reference unix timestamp in seconds (or ms if > 1e12). Default: now. */
  now?: number;
}

function parseSignatureHeader(header: string): { timestamp: number; signatures: string[] } | null {
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (!value) continue;
    if (key === "t") {
      if (!/^\d+$/.test(value)) return null;
      const parsed = Number.parseInt(value, 10);
      if (!Number.isSafeInteger(parsed)) return null;
      timestamp = parsed;
    } else if (key === "v1") {
      signatures.push(value);
    }
  }
  if (timestamp === null || signatures.length === 0) return null;
  return { timestamp, signatures };
}

/**
 * Constant-time HMAC-SHA256 verification of `X-Xenon-Signature`.
 * Accepts a single secret or an array of candidate secrets (for zero-downtime secret rotation).
 */
export async function verifyWebhookSignature(
  payload: string,
  signatureHeader: string | null | undefined,
  secret: string | readonly string[],
  options: VerifyWebhookSignatureOptions = {},
): Promise<boolean> {
  if (typeof signatureHeader !== "string" || !signatureHeader.trim()) return false;
  const parsed = parseSignatureHeader(signatureHeader);
  if (!parsed) return false;

  const tolerance = options.toleranceSeconds ?? DEFAULT_WEBHOOK_TOLERANCE_SECONDS;
  if (tolerance > 0) {
    const rawNow = options.now ?? Math.floor(Date.now() / 1000);
    const nowSec = rawNow > 1e12 ? Math.floor(rawNow / 1000) : Math.floor(rawNow);
    if (Math.abs(nowSec - parsed.timestamp) > tolerance) return false;
  }

  const secrets = (typeof secret === "string" ? [secret] : secret).filter((s) => s.length > 0);
  if (secrets.length === 0) return false;

  const message = encoder.encode(`${parsed.timestamp}.${payload}`);
  for (const candidateSecret of secrets) {
    const key = await importHmacKey(candidateSecret, "verify");
    for (const sigHex of parsed.signatures) {
      const sigBytes = fromHex(sigHex);
      if (!sigBytes) continue;
      if (await crypto.subtle.verify("HMAC", key, sigBytes, message)) return true;
    }
  }
  return false;
}
