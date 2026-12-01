import { afterEach, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { memoryAdapter } from "../../src/adapters/memory";
import { xenonAuthOptions } from "../../src/auth";
import { resendMailer, smtpMailer } from "../../src/auth/mailer";
import type { XenonEmail, XenonMailer } from "../../src/core/types";
import { type AdminActionInput, dispatchAdminActionWithHeaders } from "../../src/http/admin-action";
import { loadAdminData } from "../../src/http/admin-loader";
import { defineCollection, defineConfig, text } from "../../src/index";
import { createXenon } from "../../src/server/xenon";

const SECRET = "auth-polish-test-secret-0123456789-abcdefghijklmnopqrstuvwxyz";
const posts = defineCollection({ slug: "posts", fields: { title: text() } });

function captureMailer(): XenonMailer & { sent: XenonEmail[] } {
  const sent: XenonEmail[] = [];
  return { sent, async send(email) { sent.push(email); } };
}

function setup(extra: Partial<Parameters<typeof defineConfig>[0]["auth"]> = {}, mailer: XenonMailer | null = captureMailer()) {
  const config = defineConfig({
    collections: [posts],
    db: memoryAdapter(),
    auth: { secret: SECRET, baseURL: "http://localhost:3000", roles: { author: { label: "Author" } }, ...(mailer ? { mailer } : {}), ...extra },
  });
  const xenon = createXenon(config);
  return { config, xenon, mailer: mailer as (XenonMailer & { sent: XenonEmail[] }) | null };
}

type Result<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string } };

/** A browser-like cookie jar around the admin action dispatcher. */
function browser(s: ReturnType<typeof setup>) {
  const jar = new Map<string, string>();
  const headers = () => new Headers({ cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "), origin: "http://localhost:3000" });
  return {
    jar,
    headers,
    async act<T = unknown>(input: AdminActionInput): Promise<Result<T>> {
      const res = await dispatchAdminActionWithHeaders(s.config, input, headers(), { xenon: s.xenon, captureHeaders: true });
      for (const c of res.headers?.getSetCookie() ?? []) {
        const [pair, ...attrs] = c.split(";");
        const [name, ...v] = pair!.split("=");
        const expired = attrs.some((a) => /max-age=0/i.test(a.trim()));
        if (expired || v.join("=") === "") jar.delete(name!.trim());
        else jar.set(name!.trim(), v.join("="));
      }
      return res.result as Result<T>;
    },
    load(segments: string[], query: Record<string, string> = {}) {
      return loadAdminData({ config: s.config, xenon: s.xenon, segments, query: new URLSearchParams(query), headers: headers() });
    },
  };
}

async function adminBrowser(s: ReturnType<typeof setup>) {
  const b = browser(s);
  const r = await b.act({ type: "auth.setup", name: "Ada", email: "ada@example.com", password: "password123" });
  if (!r.ok) throw new Error(r.error.message);
  return b;
}

const tokenOf = (url: string) => new URL(url).searchParams.get("token")!;

/** RFC 6238 TOTP (SHA-1, 6 digits, 30 s) for a base32 secret. */
function totp(secret: string, at = Date.now()): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of secret.replace(/=+$/, "").toUpperCase()) bits += alphabet.indexOf(ch).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => Number.parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const h = createHmac("sha1", key).update(counter).digest();
  const o = h[h.length - 1]! & 0xf;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000)).padStart(6, "0");
}

const savedEnv = process.env.NODE_ENV;
afterEach(() => {
  if (savedEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = savedEnv;
});

describe("password reset (#22)", () => {
  test("forgot password emails a link to the admin's reset page; the token signs you in once", async () => {
    const s = setup();
    await adminBrowser(s);
    const visitor = browser(s);
    const login = await visitor.load(["login"]);
    if (login.kind !== "auth") throw new Error(login.kind);
    expect(login.options?.passwordReset).toBe(true);

    expect((await visitor.act({ type: "auth.forgotPassword", email: "ada@example.com" })).ok).toBe(true);
    expect((await visitor.act({ type: "auth.forgotPassword", email: "nobody@example.com" })).ok).toBe(true);
    expect(s.mailer!.sent).toHaveLength(1);
    const email = s.mailer!.sent[0]!;
    expect(email).toMatchObject({ kind: "password-reset", to: "ada@example.com", subject: "Reset your localhost:3000 password" });
    expect(email.url).toStartWith("http://localhost:3000/admin/reset-password?token=");
    expect(email.html).toContain(email.url.replace(/&/g, "&amp;"));

    const page = await visitor.load(["reset-password"], { token: tokenOf(email.url) });
    if (page.kind !== "auth") throw new Error(page.kind);
    expect(page.mode).toBe("reset");
    expect(page.account).toEqual({ email: "ada@example.com", name: "Ada" });

    const reset = await visitor.act<{ twoFactor: boolean }>({ type: "auth.resetPassword", token: tokenOf(email.url), password: "new-password-456" });
    expect(reset).toEqual({ ok: true, data: { twoFactor: false } });
    expect((await visitor.load([])).kind).toBe("dashboard");

    const again = await browser(s).act({ type: "auth.resetPassword", token: tokenOf(email.url), password: "another-pass-789" });
    expect(!again.ok && again.error.message).toContain("expired");
    const used = await browser(s).load(["reset-password"], { token: tokenOf(email.url) });
    expect(used.kind === "auth" && used.account).toBeNull();
    expect((await browser(s).act({ type: "auth.login", email: "ada@example.com", password: "password123" })).ok).toBe(false);
    expect((await browser(s).act({ type: "auth.login", email: "ada@example.com", password: "new-password-456" })).ok).toBe(true);
  });

  test("without a mailer in production, reset and email invites are unavailable", async () => {
    const s = setup({}, null);
    const admin = await adminBrowser(s);
    process.env.NODE_ENV = "production";
    const visitor = browser(s);
    const login = await visitor.load(["login"]);
    expect(login.kind === "auth" && login.options?.passwordReset).toBe(false);
    expect((await visitor.load(["forgot-password"])).kind).toBe("redirect");
    const forgot = await visitor.act({ type: "auth.forgotPassword", email: "ada@example.com" });
    expect(!forgot.ok && forgot.error.code).toBe("BAD_REQUEST");
    const invite = await admin.act({ type: "users.invite", name: "Al", email: "al@example.com", role: "editor" });
    expect(!invite.ok && invite.error.code).toBe("BAD_REQUEST");
    const shell = await admin.load([]);
    expect(shell.kind === "dashboard" && shell.shell.auth?.email).toBe(false);
  });
});

describe("invites (#22)", () => {
  test("an admin invites with a custom role; the invitee picks a password and is signed in; the invite is no longer pending", async () => {
    const s = setup();
    const admin = await adminBrowser(s);
    expect((await admin.act({ type: "users.invite", name: "Al", email: "al@example.com", role: "author" })).ok).toBe(true);
    const email = s.mailer!.sent.at(-1)!;
    expect(email).toMatchObject({ kind: "invite", to: "al@example.com" });
    expect(email.text).toContain("as an author");
    expect(email.url).toStartWith("http://localhost:3000/admin/accept-invite?token=");

    const list = await admin.act<{ email: string; invited: boolean; id: string; role: string }[]>({ type: "users.list" });
    const al = list.ok ? list.data.find((u) => u.email === "al@example.com")! : null;
    expect(al).toMatchObject({ invited: true, role: "author" });

    // Resending replaces the link.
    expect((await admin.act({ type: "users.resendInvite", userId: al!.id })).ok).toBe(true);
    const fresh = s.mailer!.sent.at(-1)!;
    expect(tokenOf(fresh.url)).not.toBe(tokenOf(email.url));

    const invitee = browser(s);
    const page = await invitee.load(["accept-invite"], { token: tokenOf(fresh.url) });
    expect(page.kind === "auth" && page.mode).toBe("invite");
    expect(page.kind === "auth" && page.account).toEqual({ email: "al@example.com", name: "Al" });
    expect((await invitee.act({ type: "auth.resetPassword", token: tokenOf(fresh.url), password: "al-password-1" })).ok).toBe(true);
    const dash = await invitee.load([]);
    expect(dash.kind === "dashboard" && dash.shell.user?.role).toBe("author");

    const after = await admin.act<{ email: string; invited: boolean }[]>({ type: "users.list" });
    expect(after.ok && after.data.find((u) => u.email === "al@example.com")?.invited).toBe(false);
    const resend = await admin.act({ type: "users.resendInvite", userId: al!.id });
    expect(!resend.ok && resend.error.message).toContain("already accepted");
    // Non-admins can't invite.
    const denied = await invitee.act({ type: "users.invite", name: "Bo", email: "bo@example.com", role: "admin" });
    expect(!denied.ok && denied.error.code).toBe("FORBIDDEN");
  });

  test("invite links last 7 days, reset links 1 hour", async () => {
    const s = setup();
    const admin = await adminBrowser(s);
    await admin.act({ type: "users.invite", name: "Al", email: "al@example.com", role: "editor" });
    const auth = (await s.xenon.getAuth())!;
    const ctx = await (auth as unknown as { $context: Promise<{ internalAdapter: { findVerificationValue(id: string): Promise<{ expiresAt: Date } | null> } }> }).$context;
    const invite = await ctx.internalAdapter.findVerificationValue(`reset-password:${tokenOf(s.mailer!.sent.at(-1)!.url)}`);
    const days = (invite!.expiresAt.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThanOrEqual(7);
    await browser(s).act({ type: "auth.forgotPassword", email: "ada@example.com" });
    const reset = await ctx.internalAdapter.findVerificationValue(`reset-password:${tokenOf(s.mailer!.sent.at(-1)!.url)}`);
    expect((reset!.expiresAt.getTime() - Date.now()) / 3_600_000).toBeLessThanOrEqual(1);
  });
});

describe("two-factor authentication (#22)", () => {
  test("set up with a TOTP app, then sign-in asks for a code; backup codes work once; admins can reset it", async () => {
    const s = setup();
    const admin = await adminBrowser(s);
    await admin.act({ type: "users.create", name: "Ed", email: "ed@example.com", password: "ed-password-1", role: "editor" });
    const ed = browser(s);
    expect(await ed.act({ type: "auth.login", email: "ed@example.com", password: "ed-password-1" })).toEqual({ ok: true, data: { twoFactor: false } });

    const before = await ed.load([]);
    expect(before.kind === "dashboard" && before.shell.auth).toEqual({ email: true, twoFactor: true, remindEveryDays: 7 });
    expect(before.kind === "dashboard" && before.shell.user?.twoFactorEnabled).toBeUndefined();

    const wrong = await ed.act({ type: "account.twoFactor.enable", password: "nope-nope-nope" });
    expect(wrong.ok).toBe(false);
    const enabled = await ed.act<{ totpURI: string; backupCodes: string[] }>({ type: "account.twoFactor.enable", password: "ed-password-1" });
    if (!enabled.ok) throw new Error(enabled.error.message);
    expect(enabled.data.totpURI).toStartWith("otpauth://totp/");
    expect(enabled.data.backupCodes.length).toBeGreaterThanOrEqual(8);
    const secret = new URL(enabled.data.totpURI).searchParams.get("secret")!;
    expect((await ed.act({ type: "account.twoFactor.confirm", code: "000000" === totp(secret) ? "111111" : "000000" })).ok).toBe(false);
    expect((await ed.act({ type: "account.twoFactor.confirm", code: totp(secret) })).ok).toBe(true);
    const after = await ed.load([]);
    expect(after.kind === "dashboard" && after.shell.user?.twoFactorEnabled).toBe(true);

    // A fresh sign-in needs the code.
    const fresh = browser(s);
    expect(await fresh.act({ type: "auth.login", email: "ed@example.com", password: "ed-password-1" })).toEqual({ ok: true, data: { twoFactor: true } });
    expect((await fresh.load([])).kind).toBe("redirect");
    expect((await fresh.act({ type: "auth.verifyTwoFactor", code: "12345" })).ok).toBe(false);
    expect((await fresh.act({ type: "auth.verifyTwoFactor", code: totp(secret) })).ok).toBe(true);
    expect((await fresh.load([])).kind).toBe("dashboard");

    // Backup code, once.
    const code = enabled.data.backupCodes[0]!;
    const viaBackup = browser(s);
    await viaBackup.act({ type: "auth.login", email: "ed@example.com", password: "ed-password-1" });
    expect((await viaBackup.act({ type: "auth.verifyTwoFactor", code, method: "backup" })).ok).toBe(true);
    const reuse = browser(s);
    await reuse.act({ type: "auth.login", email: "ed@example.com", password: "ed-password-1" });
    expect((await reuse.act({ type: "auth.verifyTwoFactor", code, method: "backup" })).ok).toBe(false);

    // The team list shows it; an admin can reset it.
    const list = await admin.act<{ email: string; twoFactorEnabled: boolean; id: string }[]>({ type: "users.list" });
    const edRow = list.ok ? list.data.find((u) => u.email === "ed@example.com")! : null;
    expect(edRow?.twoFactorEnabled).toBe(true);
    expect((await admin.act({ type: "users.resetTwoFactor", userId: edRow!.id })).ok).toBe(true);
    expect(await browser(s).act({ type: "auth.login", email: "ed@example.com", password: "ed-password-1" })).toEqual({ ok: true, data: { twoFactor: false } });
  });

  test("turning it off needs the password; `twoFactor: false` removes the feature; reminders are configurable", async () => {
    const s = setup({ twoFactor: { remindEveryDays: 30, issuer: "Acme CMS" } });
    const admin = await adminBrowser(s);
    const enabled = await admin.act<{ totpURI: string }>({ type: "account.twoFactor.enable", password: "password123" });
    if (!enabled.ok) throw new Error(enabled.error.message);
    expect(decodeURIComponent(enabled.data.totpURI)).toContain("Acme CMS");
    await admin.act({ type: "account.twoFactor.confirm", code: totp(new URL(enabled.data.totpURI).searchParams.get("secret")!) });
    expect((await admin.act({ type: "account.twoFactor.disable", password: "wrong-password" })).ok).toBe(false);
    expect((await admin.act({ type: "account.twoFactor.disable", password: "password123" })).ok).toBe(true);
    const shell = await admin.load([]);
    expect(shell.kind === "dashboard" && shell.shell.auth?.remindEveryDays).toBe(30);

    const off = setup({ twoFactor: false });
    const offAdmin = await adminBrowser(off);
    const dash = await offAdmin.load([]);
    expect(dash.kind === "dashboard" && dash.shell.auth?.twoFactor).toBe(false);
    expect((await offAdmin.act({ type: "account.twoFactor.enable", password: "password123" })).ok).toBe(false);
  });
});

describe("sign-in providers (#22)", () => {
  const providers = {
    github: { clientId: "gh-id", clientSecret: "gh-secret" },
    oidc: [{ id: "okta", name: "Okta", discoveryUrl: "https://acme.okta.example/.well-known/openid-configuration", clientId: "okta-id", clientSecret: "okta-secret" }],
  };

  test("the login screen lists providers and explains provider errors; starting GitHub returns its authorize URL", async () => {
    const s = setup({ providers });
    await adminBrowser(s);
    const visitor = browser(s);
    const login = await visitor.load(["login"], { error: "signup_disabled" });
    if (login.kind !== "auth") throw new Error(login.kind);
    expect(login.options?.providers).toEqual([{ id: "github", name: "GitHub" }, { id: "okta", name: "Okta" }]);
    expect(login.error).toBe("signup_disabled");
    const started = await visitor.act<{ url: string }>({ type: "auth.provider", provider: "github" });
    if (!started.ok) throw new Error(started.error.message);
    const url = new URL(started.data.url);
    expect(url.host).toBe("github.com");
    expect(url.searchParams.get("client_id")).toBe("gh-id");
    expect(url.searchParams.get("redirect_uri")).toBe("http://localhost:3000/api/xenon/auth/callback/github");
    const unknown = await visitor.act({ type: "auth.provider", provider: "myspace" });
    expect(!unknown.ok && unknown.error.code).toBe("BAD_REQUEST");
  });

  test("new accounts from providers: only provider-verified emails on auto-provision domains, with its role", async () => {
    const gate = (cfg: ReturnType<typeof setup>["config"]) => xenonAuthOptions(cfg).user!.validateUserInfo!;
    const oauth = (email: string, verified: boolean) => [
      { user: { email, emailVerified: verified }, source: { action: "create-user" as const, method: "oauth" as const, oauth: { providerId: "github" } } },
      {} as never,
    ] as const;

    const closed = setup({ providers }).config;
    expect(await gate(closed)(...oauth("al@acme.com", true))).toMatchObject({ error: "signup_disabled" });
    // Linking / signing in existing users and admin-created users aren't gated.
    expect(await gate(closed)({ user: { email: "al@acme.com" }, source: { action: "link-account", method: "oauth" } }, {} as never)).toBeUndefined();
    expect(await gate(closed)({ user: { email: "al@acme.com" }, source: { action: "create-user", method: "admin" } }, {} as never)).toBeUndefined();

    const open = setup({ providers, autoProvision: { domains: ["Acme.com"], role: "author" } }).config;
    expect(await gate(open)(...oauth("al@acme.com", true))).toBeUndefined();
    expect(await gate(open)(...oauth("al@ACME.COM", true))).toBeUndefined();
    expect(await gate(open)(...oauth("al@acme.com", false))).toMatchObject({ error: "signup_disabled" });
    expect(await gate(open)(...oauth("al@evil-acme.com", true))).toMatchObject({ error: "signup_disabled" });

    const hook = xenonAuthOptions(open).databaseHooks!.user!.create!.before!;
    expect(await hook({ email: "al@acme.com" } as never, {} as never)).toEqual({ data: { email: "al@acme.com", role: "author" } } as never);
    expect(await hook({ email: "ada@acme.com", role: "admin" } as never, {} as never)).toBeUndefined();
    // GitHub/Google only allow implicit sign-up when auto-provision is on.
    expect((xenonAuthOptions(closed).socialProviders as { github: { disableImplicitSignUp: boolean } }).github.disableImplicitSignUp).toBe(true);
    expect((xenonAuthOptions(open).socialProviders as { github: { disableImplicitSignUp: boolean } }).github.disableImplicitSignUp).toBe(false);
  });
});

describe("mailers (#22)", () => {
  const email: XenonEmail = { kind: "invite", to: "al@example.com", subject: "Hi", text: "t", html: "<p>h</p>", url: "https://x.dev/a" };

  test("resendMailer posts to Resend and surfaces failures", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const ok = resendMailer({ apiKey: "re_123", from: "Xenon <cms@acme.com>", fetch: (async (url: string, init: RequestInit) => { calls.push({ url, init }); return new Response("{}"); }) as typeof fetch });
    await ok.send(email);
    expect(calls[0]!.url).toBe("https://api.resend.com/emails");
    expect(new Headers(calls[0]!.init.headers).get("authorization")).toBe("Bearer re_123");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ from: "Xenon <cms@acme.com>", to: ["al@example.com"], subject: "Hi", html: "<p>h</p>", text: "t" });
    const bad = resendMailer({ apiKey: "x", from: "a@b.c", fetch: (async () => new Response("nope", { status: 422 })) as unknown as typeof fetch });
    await expect(bad.send(email)).rejects.toThrow("422");
  });

  test("smtpMailer hands the message to a nodemailer-style transport", async () => {
    const sent: unknown[] = [];
    await smtpMailer({ sendMail: async (m) => void sent.push(m) }, { from: "cms@acme.com" }).send(email);
    expect(sent).toEqual([{ from: "cms@acme.com", to: "al@example.com", subject: "Hi", text: "t", html: "<p>h</p>" }]);
  });
});
