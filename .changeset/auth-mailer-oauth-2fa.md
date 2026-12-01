---
"xenon-cms": minor
---

Sign-in and security (#22), all on BetterAuth:

- **Email:** `auth.mailer` sends password-reset and invite emails. It ships with `resendMailer` (fetch-based, Workers-friendly) and `smtpMailer` (wraps any nodemailer-style transport) from `xenon-cms/server`. Without a mailer, email features are hidden in production and printed to the server log in development.
- **Password reset:** a "Forgot password?" link on the sign-in screen. The emailed link works for 1 hour, signs you in, and signs out your other sessions.
- **Invites:** with a mailer, Team → Add member emails an invite. The new member chooses their own password (the link works for 7 days) and can have any role, custom roles included. The Team list shows "Invite pending", with "Resend invite".
- **Sign-in providers:** `auth.providers` adds GitHub, Google and generic OpenID Connect (`oidc: [{ id, name, discoveryUrl, … }]`). Existing members are linked by provider-verified email. `auth.autoProvision: { domains, role }` lets a company domain join without invites.
- **Two-factor authentication (TOTP + backup codes):** optional for every user, under Profile & security, with QR setup and "Trust this device". It is never forced: users without it get a snoozable reminder after signing in (`auth.twoFactor.remindEveryDays`, default 7). Admins can "Reset two-factor" for someone who lost their phone, and `auth.twoFactor: false` turns the feature off.
- New dependency: `uqr`, a tiny zero-dependency QR code generator used by the admin.
