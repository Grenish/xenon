/**
 * Auth flows behind the admin (#22): password reset, invites, sign-in providers and two-factor
 * authentication. Everything goes through BetterAuth; this module only adds Xenon's policy
 * (who may invite, invite lifetime, which URLs the emails point to).
 */
import { randomBytes } from "node:crypto";
import { authInternals, authProviders, inviteMarker } from "../auth";
import { inviteEmail, resolveMailer } from "../auth/mailer";
import { XenonError } from "../core/errors";
import { roleOptions } from "../core/roles";
import type { XenonConfig, XenonRole, XenonUser } from "../core/types";
import type { XenonAuth } from "../server/types";

// biome-ignore lint/suspicious/noExplicitAny: BetterAuth endpoints are called dynamically.
type AnyApi = Record<string, (args: Record<string, unknown>) => Promise<any>>;

/** How long an invite link works. */
export const INVITE_DAYS = 7;

/** What the sign-in screen offers. */
export interface AdminAuthOptions {
  /** `true` when password-reset emails can be sent (a mailer, or the dev console fallback). */
  passwordReset: boolean;
  /** Sign-in providers, in button order. */
  providers: { id: string; name: string }[];
}

export function adminAuthOptions(config: XenonConfig): AdminAuthOptions {
  return {
    passwordReset: resolveMailer(config) !== null,
    providers: authProviders(config).map(({ id, name }) => ({ id, name })),
  };
}

/** Two-factor settings the admin shell needs. */
export function twoFactorSettings(config: XenonConfig): { enabled: boolean; remindEveryDays: number | false } {
  const opt = config.auth?.twoFactor;
  if (opt === false) return { enabled: false, remindEveryDays: false };
  return { enabled: true, remindEveryDays: opt?.remindEveryDays ?? 7 };
}

/** The app's public origin: `auth.baseURL` / `XENON_URL`, else the request's. */
export function publicOrigin(config: XenonConfig, requestOrigin: string | undefined): string {
  const configured = config.auth?.baseURL ?? process.env.XENON_URL ?? process.env.BETTER_AUTH_URL;
  const origin = configured ? new URL(configured).origin : requestOrigin;
  if (!origin) throw new XenonError("BAD_REQUEST", "Can't tell this site's URL for the email link. Set `auth.baseURL` (or XENON_URL).");
  return origin;
}

/** A reset-password token (the BetterAuth format) that expires after `days`. */
async function createResetToken(auth: XenonAuth, userId: string, days: number): Promise<string> {
  const ctx = await authInternals(auth);
  const token = randomBytes(18).toString("base64url");
  await ctx.internalAdapter.createVerificationValue({
    identifier: `reset-password:${token}`,
    value: userId,
    expiresAt: new Date(Date.now() + days * 86_400_000),
  });
  return token;
}

/** Who a reset / invite token belongs to, or `null` when it's unknown or expired. */
export async function tokenOwner(auth: XenonAuth, token: string): Promise<{ id: string; email: string; name: string | null } | null> {
  if (!token) return null;
  const ctx = await authInternals(auth);
  const row = await ctx.internalAdapter.findVerificationValue(`reset-password:${token}`);
  if (!row || row.expiresAt.getTime() < Date.now()) return null;
  const user = await ctx.internalAdapter.findUserById(row.value);
  return user ? { id: user.id, email: user.email, name: user.name ?? null } : null;
}

/** Whether the token is an invite (its user still has a pending invite). */
export async function isInviteToken(auth: XenonAuth, userId: string): Promise<boolean> {
  const ctx = await authInternals(auth);
  const marker = await ctx.internalAdapter.findVerificationValue(inviteMarker(userId));
  return !!marker && marker.expiresAt.getTime() >= Date.now();
}

async function sendInvite(o: {
  config: XenonConfig;
  auth: XenonAuth;
  user: { id: string; email: string; name: string | null; role: string };
  inviter: XenonUser;
  origin: string | undefined;
}): Promise<void> {
  const mailer = resolveMailer(o.config);
  if (!mailer) throw new XenonError("BAD_REQUEST", "Email invites need a mailer (`auth.mailer`).");
  const ctx = await authInternals(o.auth);
  const expiresAt = new Date(Date.now() + INVITE_DAYS * 86_400_000);
  await ctx.internalAdapter.deleteVerificationByIdentifier(inviteMarker(o.user.id)).catch(() => {});
  await ctx.internalAdapter.createVerificationValue({ identifier: inviteMarker(o.user.id), value: o.user.id, expiresAt });
  const token = await createResetToken(o.auth, o.user.id, INVITE_DAYS);
  const origin = publicOrigin(o.config, o.origin);
  const url = `${origin}${o.config.admin.path}/accept-invite?token=${encodeURIComponent(token)}`;
  const role = roleOptions(o.config).find((r) => r.id === o.user.role)?.label ?? o.user.role;
  await mailer.send(
    inviteEmail({
      to: o.user.email,
      name: o.user.name,
      inviter: o.inviter.name || o.inviter.email || null,
      role: role.toLowerCase(),
      url,
      site: new URL(origin).host,
      days: INVITE_DAYS,
    }),
  );
}

/** Creates a team member and emails them a link to choose their password. */
export async function inviteUser(o: {
  config: XenonConfig;
  auth: XenonAuth;
  headers: Headers;
  inviter: XenonUser;
  origin: string | undefined;
  input: { name: string; email: string; role: XenonRole };
}): Promise<void> {
  if (!resolveMailer(o.config)) throw new XenonError("BAD_REQUEST", "Email invites need a mailer (`auth.mailer`).");
  const api = o.auth.api as unknown as AnyApi;
  // A random password nobody knows: the invitee replaces it through the link.
  const created = await api.createUser!({
    body: { name: o.input.name, email: o.input.email, password: randomBytes(32).toString("base64url"), role: o.input.role },
    headers: o.headers,
  });
  const user = (created as { user?: { id: string; email: string; name?: string | null } }).user;
  if (!user) throw new XenonError("BAD_REQUEST", "Couldn't create the account.");
  await sendInvite({ ...o, user: { id: user.id, email: user.email, name: user.name ?? null, role: o.input.role } });
}

/** Sends a fresh invite link to a member whose invite is still pending. */
export async function resendInvite(o: {
  config: XenonConfig;
  auth: XenonAuth;
  inviter: XenonUser;
  origin: string | undefined;
  userId: string;
  role: string;
}): Promise<void> {
  const ctx = await authInternals(o.auth);
  // Expired invites can be resent; accepted ones (marker removed) can't.
  if (!(await ctx.internalAdapter.findVerificationValue(inviteMarker(o.userId)))) {
    throw new XenonError("BAD_REQUEST", "This person already accepted their invite.");
  }
  const user = await ctx.internalAdapter.findUserById(o.userId);
  if (!user) throw new XenonError("NOT_FOUND", "This person is no longer on the team.");
  await sendInvite({ ...o, user: { id: user.id, email: user.email, name: user.name ?? null, role: o.role } });
}

/** Ids of users whose invite hasn't been accepted yet (expired ones included). */
export async function pendingInvites(auth: XenonAuth): Promise<Set<string>> {
  const ctx = (await authInternals(auth)) as unknown as {
    adapter: { findMany(args: { model: string; where: { field: string; operator?: string; value: unknown }[] }): Promise<{ value: string }[]> };
  };
  const rows = await ctx.adapter.findMany({ model: "verification", where: [{ field: "identifier", operator: "starts_with", value: "xenon-invite:" }] });
  return new Set(rows.map((r) => r.value));
}

/** Sets a new password from a reset or invite token; clears the pending invite. Returns the account's email. */
export async function completePasswordReset(auth: XenonAuth, token: string, password: string): Promise<string> {
  const owner = await tokenOwner(auth, token);
  if (!owner) throw new XenonError("BAD_REQUEST", "This link has expired or was already used. Ask for a new one.");
  const api = auth.api as unknown as AnyApi;
  await api.resetPassword!({ body: { token, newPassword: password } });
  const ctx = await authInternals(auth);
  await ctx.internalAdapter.deleteVerificationByIdentifier(inviteMarker(owner.id)).catch(() => {});
  return owner.email;
}

/** Turns off two-factor authentication for a user who lost their authenticator (admin action). */
export async function resetTwoFactor(auth: XenonAuth, userId: string): Promise<void> {
  const ctx = await authInternals(auth);
  await ctx.internalAdapter.updateUser(userId, { twoFactorEnabled: false });
  await ctx.adapter.deleteMany({ model: "twoFactor", where: [{ field: "userId", value: userId }] });
}

/** Starts a provider sign-in; returns the URL to send the browser to. */
export async function startProviderSignIn(o: {
  config: XenonConfig;
  auth: XenonAuth;
  headers: Headers;
  provider: string;
  call: (fn: (args: Record<string, unknown>) => Promise<unknown>, args: Record<string, unknown>) => Promise<unknown>;
}): Promise<string> {
  const known = authProviders(o.config).find((p) => p.id === o.provider);
  if (!known) throw new XenonError("BAD_REQUEST", "Unknown sign-in provider.");
  const api = o.auth.api as unknown as AnyApi;
  const callbackURL = o.config.admin.path;
  const errorCallbackURL = `${o.config.admin.path}/login`;
  const res = (known.kind === "social"
    ? await o.call(api.signInSocial!, { body: { provider: known.id, callbackURL, errorCallbackURL, disableRedirect: true }, headers: o.headers })
    : await o.call(api.signInWithOAuth2!, { body: { providerId: known.id, callbackURL, errorCallbackURL, disableRedirect: true }, headers: o.headers })) as { url?: string };
  if (!res?.url) throw new XenonError("BAD_REQUEST", "The sign-in provider didn't return a URL.");
  return res.url;
}
