/**
 * Email for auth flows (#22): password resets and team invites. Xenon renders the message; a
 * `XenonMailer` delivers it. No email SDK is bundled: `resendMailer` uses `fetch`, `smtpMailer`
 * wraps any nodemailer-style transport you pass in.
 */
import type { XenonConfig, XenonEmail, XenonMailer } from "../core/types";

/** Whether email features are available: a configured mailer, or the console fallback outside production. */
export function resolveMailer(config: Pick<XenonConfig, "auth">): XenonMailer | null {
  if (config.auth?.mailer) return config.auth.mailer;
  return process.env.NODE_ENV === "production" ? null : consoleMailer();
}

/** Prints emails to the server log (the development fallback when no mailer is configured). */
export function consoleMailer(): XenonMailer {
  return {
    async send(email) {
      console.info(`[xenon] Email (no mailer configured; printed in development only)\n  To: ${email.to}\n  Subject: ${email.subject}\n  Link: ${email.url}`);
    },
  };
}

/** Sends through Resend's HTTP API with `fetch` (works on every runtime, Workers included). */
export function resendMailer(options: { apiKey: string; from: string; replyTo?: string; fetch?: typeof fetch }): XenonMailer {
  const doFetch = options.fetch ?? fetch;
  return {
    async send(email) {
      const res = await doFetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { authorization: `Bearer ${options.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          from: options.from,
          to: [email.to],
          subject: email.subject,
          html: email.html,
          text: email.text,
          ...(options.replyTo ? { reply_to: options.replyTo } : {}),
        }),
      });
      if (!res.ok) throw new Error(`[xenon] Resend rejected the email (${res.status}): ${await res.text().catch(() => "")}`);
    },
  };
}

/** A nodemailer-compatible transport (`nodemailer.createTransport(...)`). */
export interface SmtpTransport {
  sendMail(message: { from: string; to: string; subject: string; text: string; html: string }): Promise<unknown>;
}

/** Sends through SMTP with a transport you create, e.g. `smtpMailer(nodemailer.createTransport(url), { from })`. */
export function smtpMailer(transport: SmtpTransport, options: { from: string }): XenonMailer {
  return {
    async send(email) {
      await transport.sendMail({ from: options.from, to: email.to, subject: email.subject, text: email.text, html: email.html });
    },
  };
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function render(o: { title: string; lines: string[]; action: string; url: string; footer: string }): { html: string; text: string } {
  const text = [o.title, "", ...o.lines, "", `${o.action}: ${o.url}`, "", o.footer].join("\n");
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f6f6f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#18181b">
<table role="presentation" width="100%" style="max-width:480px;margin:0 auto;background:#fff;border:1px solid #e4e4e7;border-radius:12px"><tr><td style="padding:28px">
<h1 style="margin:0 0 12px;font-size:18px">${escapeHtml(o.title)}</h1>
${o.lines.map((l) => `<p style="margin:0 0 12px;font-size:14px;line-height:1.5">${escapeHtml(l)}</p>`).join("")}
<p style="margin:20px 0"><a href="${escapeHtml(o.url)}" style="display:inline-block;padding:10px 16px;background:#18181b;color:#fff;border-radius:8px;text-decoration:none;font-size:14px">${escapeHtml(o.action)}</a></p>
<p style="margin:0;font-size:12px;color:#71717a;line-height:1.5">${escapeHtml(o.footer)}<br>${escapeHtml(o.url)}</p>
</td></tr></table></body></html>`;
  return { html, text };
}

export function passwordResetEmail(o: { to: string; name?: string | null; url: string; site: string }): XenonEmail {
  const { html, text } = render({
    title: "Reset your password",
    lines: [`Hi${o.name ? ` ${o.name}` : ""},`, `Someone asked to reset the password for your ${o.site} admin account. The link works for one hour.`],
    action: "Choose a new password",
    url: o.url,
    footer: "If you didn't ask for this, you can ignore this email: your password stays the same.",
  });
  return { kind: "password-reset", to: o.to, subject: `Reset your ${o.site} password`, html, text, url: o.url };
}

export function inviteEmail(o: { to: string; name?: string | null; inviter?: string | null; role: string; url: string; site: string; days: number }): XenonEmail {
  const { html, text } = render({
    title: `You're invited to ${o.site}`,
    lines: [
      `Hi${o.name ? ` ${o.name}` : ""},`,
      `${o.inviter ?? "An admin"} added you to the ${o.site} admin as ${/^[aeiou]/i.test(o.role) ? "an" : "a"} ${o.role}. Choose a password to get started.`,
      `The link works for ${o.days} days.`,
    ],
    action: "Accept invite",
    url: o.url,
    footer: "If you weren't expecting this, you can ignore this email.",
  });
  return { kind: "invite", to: o.to, subject: `You're invited to ${o.site}`, html, text, url: o.url };
}
