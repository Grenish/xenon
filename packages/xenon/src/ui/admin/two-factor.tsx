"use client";
import { RiCheckLine, RiDownloadLine, RiFileCopyLine, RiShieldCheckLine } from "@remixicon/react";
import { type FormEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { renderSVG } from "uqr";
import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/dialog";
import { Field, FieldDescription, FieldLabel } from "../components/field";
import { Input } from "../components/input";
import { Spinner } from "../components/spinner";
import { useAdmin } from "../shared/admin-context";
import { useAdminRouter } from "../shared/router";
import { adminRoutes } from "../shared/services";
import { useAdminRuntime } from "./runtime";

type Step = { kind: "password"; intent: "enable" | "disable" | "codes" } | { kind: "scan"; totpURI: string; backupCodes: string[] } | { kind: "codes"; backupCodes: string[]; fresh: boolean };

/** The base32 secret inside an `otpauth://` URI, grouped for typing by hand. */
function manualKey(totpURI: string): string {
  try {
    const secret = new URL(totpURI).searchParams.get("secret") ?? "";
    return secret.replace(/(.{4})/g, "$1 ").trim();
  } catch {
    return "";
  }
}

function BackupCodes({ codes }: { codes: string[] }) {
  const [copied, setCopied] = useState(false);
  const text = codes.join("\n");
  return (
    <div className="xe:flex xe:flex-col xe:gap-3">
      <ul className="xe:grid xe:grid-cols-2 xe:gap-x-6 xe:gap-y-1.5 xe:rounded-lg xe:border xe:border-border xe:bg-muted/40 xe:p-4 xe:font-mono xe:text-sm">
        {codes.map((c) => <li key={c}>{c}</li>)}
      </ul>
      <div className="xe:flex xe:gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text);
              setCopied(true);
            } catch {
              toast.error("Couldn't copy. Select the codes and copy them by hand.");
            }
          }}
        >
          {copied ? <RiCheckLine data-icon="inline-start" /> : <RiFileCopyLine data-icon="inline-start" />}
          {copied ? "Copied" : "Copy"}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            const url = URL.createObjectURL(new Blob([`${text}\n`], { type: "text/plain" }));
            const a = document.createElement("a");
            a.href = url;
            a.download = "xenon-backup-codes.txt";
            a.click();
            URL.revokeObjectURL(url);
          }}
        >
          <RiDownloadLine data-icon="inline-start" />
          Download
        </Button>
      </div>
    </div>
  );
}

/** Profile & security → two-factor authentication: set up, new backup codes, turn off. */
export function TwoFactorSection({ section }: { section: (props: { title: string; description: ReactNode; children: ReactNode; footer?: ReactNode }) => ReactNode }) {
  const { user } = useAdmin();
  const { run } = useAdminRuntime();
  const router = useAdminRouter();
  const enabled = user.twoFactorEnabled === true;
  const [step, setStep] = useState<Step | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const qr = useMemo(
    () => (step?.kind === "scan" ? renderSVG(step.totpURI, { pixelSize: 4, border: 2, whiteColor: "#ffffff", blackColor: "#18181b" }) : ""),
    [step],
  );

  function open(intent: "enable" | "disable" | "codes") {
    setError(null);
    setStep({ kind: "password", intent });
  }

  function close() {
    if (step?.kind === "codes" && step.fresh) router.refresh();
    setStep(null);
  }

  async function submitPassword(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (step?.kind !== "password") return;
    const password = String(new FormData(e.currentTarget).get("password") ?? "");
    setPending(true);
    setError(null);
    if (step.intent === "enable") {
      const res = await run<{ totpURI: string; backupCodes: string[] }>({ type: "account.twoFactor.enable", password });
      setPending(false);
      if (!res.ok) return void setError(res.error.message);
      setStep({ kind: "scan", ...res.data });
    } else if (step.intent === "codes") {
      const res = await run<{ backupCodes: string[] }>({ type: "account.twoFactor.backupCodes", password });
      setPending(false);
      if (!res.ok) return void setError(res.error.message);
      setStep({ kind: "codes", backupCodes: res.data.backupCodes, fresh: false });
    } else {
      const res = await run({ type: "account.twoFactor.disable", password }, { refresh: true });
      setPending(false);
      if (!res.ok) return void setError(res.error.message);
      setStep(null);
      toast.success("Two-factor authentication is off.");
    }
  }

  async function confirmCode(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (step?.kind !== "scan") return;
    const code = String(new FormData(e.currentTarget).get("code") ?? "");
    setPending(true);
    setError(null);
    const res = await run({ type: "account.twoFactor.confirm", code });
    setPending(false);
    if (!res.ok) return void setError("That code didn't work. Check the time on your phone and try the newest code.");
    setStep({ kind: "codes", backupCodes: step.backupCodes, fresh: true });
  }

  const intentCopy = step?.kind === "password"
    ? step.intent === "enable"
      ? { title: "Set up two-factor authentication", body: "Confirm your password to continue.", action: "Continue" }
      : step.intent === "codes"
        ? { title: "New backup codes", body: "Confirm your password. Your old backup codes stop working.", action: "Create new codes" }
        : { title: "Turn off two-factor authentication?", body: "Confirm your password. Signing in will only need your password again.", action: "Turn off" }
    : null;

  return (
    <>
      {section({
        title: "Two-factor authentication",
        description: "A code from an authenticator app (1Password, Google Authenticator, Authy…) when you sign in with your password.",
        children: (
          <div className="xe:flex xe:items-center xe:gap-3">
            <RiShieldCheckLine className={enabled ? "xe:size-5 xe:text-success" : "xe:size-5 xe:text-muted-foreground"} aria-hidden />
            <p className="xe:flex-1 xe:text-sm">{enabled ? "On. You'll be asked for a code when you sign in with your password." : "Off. Your account is protected by your password only."}</p>
            <Badge variant={enabled ? "secondary" : "outline"}>{enabled ? "On" : "Off"}</Badge>
          </div>
        ),
        footer: enabled ? (
          <>
            <Button type="button" variant="outline" onClick={() => open("codes")}>New backup codes</Button>
            <Button type="button" variant="outline" onClick={() => open("disable")}>Turn off</Button>
          </>
        ) : (
          <Button type="button" onClick={() => open("enable")}>Set up</Button>
        ),
      })}

      <Dialog open={step !== null} onOpenChange={(o) => !o && close()}>
        <DialogContent className="xe:sm:max-w-md">
          {step?.kind === "password" && intentCopy ? (
            <form method="post" onSubmit={submitPassword}>
              <DialogHeader>
                <DialogTitle>{intentCopy.title}</DialogTitle>
                <DialogDescription>{intentCopy.body}</DialogDescription>
              </DialogHeader>
              <div className="xe:flex xe:flex-col xe:gap-3 xe:py-5">
                {error ? <p role="alert" className="xe:text-sm xe:text-destructive">{error}</p> : null}
                <Field>
                  <FieldLabel htmlFor="xe-2fa-password">Password</FieldLabel>
                  <Input id="xe-2fa-password" name="password" type="password" autoComplete="current-password" required autoFocus />
                </Field>
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={close}>Cancel</Button>
                <Button type="submit" variant={step.intent === "disable" ? "destructive" : "default"} disabled={pending}>
                  {pending && <Spinner className="xe:size-4" />}
                  {intentCopy.action}
                </Button>
              </DialogFooter>
            </form>
          ) : step?.kind === "scan" ? (
            <form method="post" onSubmit={confirmCode}>
              <DialogHeader>
                <DialogTitle>Scan with your authenticator app</DialogTitle>
                <DialogDescription>Then enter the 6-digit code it shows.</DialogDescription>
              </DialogHeader>
              <div className="xe:flex xe:flex-col xe:items-center xe:gap-4 xe:py-5">
                {/* biome-ignore lint/security/noDangerouslySetInnerHtml: SVG generated locally from the otpauth URI. */}
                <div className="xe:size-44 xe:shrink-0 xe:rounded-lg xe:border xe:border-border xe:bg-white xe:p-2 xe:[&>svg]:block xe:[&>svg]:size-full" role="img" aria-label="QR code for your authenticator app" dangerouslySetInnerHTML={{ __html: qr }} />
                <p className="xe:text-center xe:text-xs xe:text-muted-foreground">
                  Can't scan? Enter this key: <code className="xe:font-mono xe:text-foreground">{manualKey(step.totpURI)}</code>
                </p>
                {error ? <p role="alert" className="xe:self-stretch xe:text-sm xe:text-destructive">{error}</p> : null}
                <Field className="xe:self-stretch">
                  <FieldLabel htmlFor="xe-2fa-setup-code">Code</FieldLabel>
                  <Input id="xe-2fa-setup-code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7} required autoFocus className="xe:font-mono xe:tracking-widest" />
                </Field>
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={close}>Cancel</Button>
                <Button type="submit" disabled={pending}>{pending && <Spinner className="xe:size-4" />}Turn on</Button>
              </DialogFooter>
            </form>
          ) : step?.kind === "codes" ? (
            <>
              <DialogHeader>
                <DialogTitle>{step.fresh ? "Two-factor authentication is on" : "Your new backup codes"}</DialogTitle>
                <DialogDescription>
                  Save these backup codes somewhere safe. Each one signs you in once if you lose your phone. They won't be shown again.
                </DialogDescription>
              </DialogHeader>
              <div className="xe:py-5">
                <BackupCodes codes={step.backupCodes} />
              </div>
              <DialogFooter>
                <Button type="button" onClick={close}>I've saved them</Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

const SNOOZE_KEY = (userId: string) => `xenon-2fa-remind:${userId}`;
const SHOWN_KEY = "xenon-2fa-reminded";

/**
 * After signing in, reminds users without two-factor authentication to turn it on — never forces it.
 * "Later" snoozes the reminder for `remindEveryDays` (per browser); it shows at most once per tab session.
 */
export function TwoFactorReminder() {
  const { user, basePath } = useAdmin();
  const { auth } = useAdminRuntime();
  const router = useAdminRouter();
  const shown = useRef(false);
  const days = auth.remindEveryDays;

  useEffect(() => {
    if (shown.current || !auth.twoFactor || days === false || user.twoFactorEnabled) return;
    let snoozedUntil = 0;
    try {
      if (sessionStorage.getItem(SHOWN_KEY)) return;
      snoozedUntil = Number(localStorage.getItem(SNOOZE_KEY(user.id)) ?? 0);
    } catch {
      // Storage blocked: remind once per page load at most.
    }
    if (snoozedUntil > Date.now()) return;
    shown.current = true;
    const snooze = () => {
      try {
        localStorage.setItem(SNOOZE_KEY(user.id), String(Date.now() + days * 86_400_000));
      } catch {}
    };
    const timer = setTimeout(() => {
      try {
        sessionStorage.setItem(SHOWN_KEY, "1");
      } catch {}
      toast("Protect your account with two-factor authentication", {
        description: "It takes a minute with an authenticator app.",
        duration: 15_000,
        action: { label: "Set up", onClick: () => router.push(adminRoutes.settings(basePath)) },
        cancel: { label: "Later", onClick: snooze },
        onDismiss: snooze,
      });
    }, 1200);
    return () => clearTimeout(timer);
  }, [auth.twoFactor, days, user.id, user.twoFactorEnabled, basePath, router]);

  return null;
}
