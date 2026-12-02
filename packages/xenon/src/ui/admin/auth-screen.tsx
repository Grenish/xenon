"use client";
import { AdminLanguageSelect, useTranslation } from "./language";
import {
  RiArrowLeftLine,
  RiErrorWarningLine,
  RiEyeLine,
  RiEyeOffLine,
  RiGithubFill,
  RiGoogleFill,
  RiLoginBoxLine,
  RiMailSendLine,
  RiShieldKeyholeLine,
} from "@remixicon/react";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { Button } from "../components/button";
import { Checkbox } from "../components/checkbox";
import { Field, FieldDescription, FieldLabel } from "../components/field";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "../components/input-group";
import { Input } from "../components/input";
import { Spinner } from "../components/spinner";
import { AdminLink, useAdminRouter } from "../shared/router";
import { adminRoutes } from "../shared/services";
import { BrandTile, BrandWordmark } from "./brand";
import { useAdminBranding } from "../shared/admin-extensions";
import { useAdminRuntime } from "./runtime";

declare const __XENON_VERSION__: string;
const XENON_VERSION = typeof __XENON_VERSION__ === "string" ? __XENON_VERSION__ : "dev";

export type AuthMode = "login" | "setup" | "forgot" | "reset" | "invite";

export interface AuthScreenProps {
  mode: AuthMode;
  /** Sign-in providers and whether password reset is available. */
  options?: { passwordReset: boolean; providers: { id: string; name: string }[] };
  /** Emailed reset / invite token. */
  token?: string;
  /** Owner of `token`; `null` when the link expired or was used. */
  account?: { email: string; name: string | null } | null;
  /** Error code from a provider sign-in. */
  error?: string;
}

const PROVIDER_ERRORS: Record<string, string> = {
  signup_disabled: "auth.signup_disabled",
  account_not_linked: "auth.account_not_linked",
  access_denied: "auth.access_denied",
};

function providerError(code: string): string {
  return PROVIDER_ERRORS[code] ?? "auth.providerError";
}

const ProviderIcon = ({ id }: { id: string }) =>
  id === "github" ? <RiGithubFill /> : id === "google" ? <RiGoogleFill /> : <RiLoginBoxLine />;

/** Sign-in (with providers and two-factor), first-run setup, forgot password, and reset / invite links. */
export function AuthScreen({ mode, options, token, account, error: initialError }: AuthScreenProps) {
  const tr = useTranslation();
  const [host, setHost] = useState("");
  useEffect(() => setHost(window.location.host), []);
  const branding = useAdminBranding();
  const [twoFactor, setTwoFactor] = useState(false);

  let body: ReactNode;
  if (twoFactor) body = <TwoFactorStep onBack={() => setTwoFactor(false)} />;
  else if (mode === "setup") body = <PasswordSignIn setup onTwoFactor={() => setTwoFactor(true)} />;
  else if (mode === "forgot") body = <ForgotPassword />;
  else if (mode === "reset" || mode === "invite") {
    body = <ChoosePassword invite={mode === "invite"} token={token ?? ""} account={account ?? null} canRequestNew={options?.passwordReset === true} onTwoFactor={() => setTwoFactor(true)} />;
  } else {
    body = (
      <PasswordSignIn
        providers={options?.providers ?? []}
        passwordReset={options?.passwordReset === true}
        initialError={initialError ? tr(providerError(initialError)) : null}
        onTwoFactor={() => setTwoFactor(true)}
      />
    );
  }

  return (
    <div className="xe:flex xe:min-h-dvh xe:bg-frame">
      {/* The frame: the brand tile (Xenon's element tile unless white-labelled) and what this admin is for. */}
      <aside className="xe:hidden xe:w-[40%] xe:max-w-[560px] xe:flex-col xe:justify-between xe:p-10 xe:lg:flex">
        <BrandTile />
        <div className="xe:flex xe:flex-col xe:gap-3">
          <p className="xe:max-w-sm xe:text-[22px] xe:leading-[1.35] xe:font-medium xe:tracking-[-0.01em] xe:text-foreground">
            {tr("authScreen.writeReviewAndPublishTheContentBehind")} <span suppressHydrationWarning>{host || tr("authScreen.yourSite")}</span>.
          </p>
          {branding?.title ? (
            <p className="xe:text-sm xe:text-muted-foreground">{branding.title}</p>
          ) : (
            <p className="xe:text-sm xe:text-muted-foreground">Xenon{XENON_VERSION === "dev" ? "" : ` ${XENON_VERSION}`} {tr("authScreen.contentLivesInYourCodebaseEditsGoLiveWithoutA")}</p>
          )}
        </div>
      </aside>

      {/* The sheet. */}
      <div className="xe:flex xe:flex-1 xe:flex-col xe:bg-background xe:lg:my-2 xe:lg:mr-2 xe:lg:rounded-[var(--radius-sheet)] xe:lg:border xe:lg:border-border">
        <header className="xe:flex xe:h-16 xe:items-center xe:px-6 xe:lg:hidden">
          <BrandWordmark />
        </header>
        <main className="xe:mx-auto xe:flex xe:w-full xe:max-w-[23rem] xe:flex-1 xe:flex-col xe:justify-center xe:px-6 xe:pb-16 xe:lg:px-0">{body}<AdminLanguageSelect /></main>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- building blocks */

function Heading({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="xe:mb-8 xe:flex xe:flex-col xe:gap-2">
      <h1 className="xe:text-2xl xe:font-semibold xe:leading-tight xe:tracking-[-0.015em]">{title}</h1>
      {children ? <p className="xe:text-sm xe:text-muted-foreground">{children}</p> : null}
    </div>
  );
}

function ErrorNote({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="xe:flex xe:items-start xe:gap-2 xe:rounded-md xe:bg-pill-changed xe:px-3 xe:py-2.5 xe:text-sm xe:text-destructive xe:dark:bg-destructive/10">
      <RiErrorWarningLine className="xe:mt-0.5 xe:size-4 xe:shrink-0" />
      {children}
    </p>
  );
}

function PasswordInput({ id, name, autoComplete, minLength, describedBy, autoFocus }: { id: string; name: string; autoComplete: string; minLength?: number; describedBy?: string; autoFocus?: boolean }) {
  const tr = useTranslation();
  const [show, setShow] = useState(false);
  return (
    <InputGroup className="xe:h-10">
      <InputGroupInput id={id} name={name} type={show ? "text" : "password"} autoComplete={autoComplete} required minLength={minLength} aria-describedby={describedBy} autoFocus={autoFocus} />
      <InputGroupAddon align="inline-end">
        <InputGroupButton size="icon-xs" aria-label={show ? tr("authScreen.hidePassword") : tr("authScreen.showPassword")} aria-pressed={show} onClick={() => setShow((v) => !v)}>
          {show ? <RiEyeOffLine /> : <RiEyeLine />}
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  );
}

function useSignedIn() {
  const { basePath } = useAdminRuntime();
  const router = useAdminRouter();
  return () => {
    router.replace(adminRoutes.dashboard(basePath));
    router.refresh();
  };
}

/* ---------------------------------------------------------------- screens */

function PasswordSignIn({ setup = false, providers = [], passwordReset = false, initialError = null, onTwoFactor }: {
  setup?: boolean;
  providers?: { id: string; name: string }[];
  passwordReset?: boolean;
  initialError?: string | null;
  onTwoFactor: () => void;
}) {
  const tr = useTranslation();
  const { run, basePath } = useAdminRuntime();
  const signedIn = useSignedIn();
  const [error, setError] = useState<string | null>(initialError);
  const [pending, setPending] = useState<string | null>(null);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const get = (k: string) => String(form.get(k) ?? "");
    setPending("password");
    setError(null);
    const result = setup
      ? await run<null>({ type: "auth.setup", name: get("name"), email: get("email"), password: get("password") })
      : await run<{ twoFactor: boolean }>({ type: "auth.login", email: get("email"), password: get("password") });
    if (!result.ok) {
      setPending(null);
      setError(result.error.code === "INVALID_EMAIL_OR_PASSWORD" ? tr("authScreen.thatEmailAndPasswordDonTMatchPleaseTryAgain") : result.error.message);
      return;
    }
    if (result.data && (result.data as { twoFactor?: boolean }).twoFactor) {
      setPending(null);
      onTwoFactor();
      return;
    }
    signedIn();
  }

  async function withProvider(id: string) {
    setPending(id);
    setError(null);
    const result = await run<{ url: string }>({ type: "auth.provider", provider: id });
    if (!result.ok) {
      setPending(null);
      setError(result.error.message);
      return;
    }
    window.location.assign(result.data.url);
  }

  return (
    <>
      <Heading title={setup ? tr("authScreen.setUpYourWorkspace") : tr("authScreen.signIn")}>
        {setup ? tr("authScreen.createTheFirstAdminAccountYouCanInviteEditorsAfterwards") : providers.length ? tr("authScreen.useYourWorkAccountOrTheEmailAndPasswordYourAdmin") : tr("authScreen.useTheEmailAndPasswordYourAdminSetUpForYou")}
      </Heading>
      <div className="xe:flex xe:flex-col xe:gap-5">
        {error && <ErrorNote>{error}</ErrorNote>}
        {providers.length > 0 && (
          <>
            <div className="xe:flex xe:flex-col xe:gap-2">
              {providers.map((p) => (
                <Button key={p.id} type="button" variant="outline" className="xe:h-10 xe:w-full" disabled={pending !== null} onClick={() => void withProvider(p.id)}>
                  {pending === p.id ? <Spinner className="xe:size-4" /> : <ProviderIcon id={p.id} />}
                  {tr("authScreen.continueWith")} {p.name}
                </Button>
              ))}
            </div>
            <div className="xe:flex xe:items-center xe:gap-3 xe:text-xs xe:text-muted-foreground" aria-hidden="true">
              <span className="xe:h-px xe:flex-1 xe:bg-border" />
              {tr("authScreen.or")}
              <span className="xe:h-px xe:flex-1 xe:bg-border" />
            </div>
          </>
        )}
        <form method="post" onSubmit={onSubmit} className="xe:flex xe:flex-col xe:gap-5">
          {setup && (
            <Field>
              <FieldLabel htmlFor="xe-name">{tr("common.name")}</FieldLabel>
              <Input id="xe-name" name="name" autoComplete="name" required autoFocus className="xe:h-10" />
            </Field>
          )}
          <Field>
            <FieldLabel htmlFor="xe-email">{tr("common.email")}</FieldLabel>
            <Input id="xe-email" name="email" type="email" autoComplete="email" required autoFocus={!setup && providers.length === 0} className="xe:h-10" />
          </Field>
          <Field>
            <div className="xe:flex xe:items-center xe:justify-between">
              <FieldLabel htmlFor="xe-password">{tr("common.password")}</FieldLabel>
              {passwordReset && !setup && (
                <AdminLink href={`${basePath}/forgot-password`} className="xe:text-sm xe:text-muted-foreground xe:underline-offset-4 xe:hover:text-foreground xe:hover:underline">
                  {tr("authScreen.forgotPassword")}
                </AdminLink>
              )}
            </div>
            <PasswordInput id="xe-password" name="password" autoComplete={setup ? "new-password" : "current-password"} minLength={setup ? 8 : undefined} describedBy={setup ? "xe-password-hint" : undefined} />
            {setup && <FieldDescription id="xe-password-hint">{tr("authScreen.atLeast8Characters")}</FieldDescription>}
          </Field>
          <Button type="submit" className="xe:mt-1 xe:h-10 xe:w-full" disabled={pending !== null}>
            {pending === "password" && <Spinner className="xe:size-4" />}
            {pending === "password" ? (setup ? tr("authScreen.creatingAccount") : tr("authScreen.signingIn")) : setup ? tr("authScreen.createAdminAccount") : tr("authScreen.signIn")}
          </Button>
        </form>
      </div>
    </>
  );
}

function TwoFactorStep({ onBack }: { onBack: () => void }) {
  const tr = useTranslation();
  const { run } = useAdminRuntime();
  const signedIn = useSignedIn();
  const [backup, setBackup] = useState(false);
  const [trust, setTrust] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const code = String(new FormData(e.currentTarget).get("code") ?? "");
    setPending(true);
    setError(null);
    const result = await run({ type: "auth.verifyTwoFactor", code, method: backup ? "backup" : "totp", trustDevice: trust });
    if (!result.ok) {
      setPending(false);
      setError(/expired|session/i.test(result.error.message) ? tr("authScreen.thisSignInTimedOutGoBackAndSignInAgain") : tr("authScreen.thatCodeDidnTWorkCheckItAndTryAgain"));
      return;
    }
    signedIn();
  }

  return (
    <>
      <Heading title={tr("common.twoFactorAuthentication")}>
        {backup ? tr("authScreen.enterOneOfTheBackupCodesYouSavedWhenYouTurned") : tr("authScreen.enterThe6DigitCodeFromYourAuthenticatorApp")}
      </Heading>
      <form method="post" onSubmit={onSubmit} className="xe:flex xe:flex-col xe:gap-5">
        {error && <ErrorNote>{error}</ErrorNote>}
        <Field>
          <FieldLabel htmlFor="xe-2fa-code">{backup ? tr("authScreen.backupCode") : tr("common.code")}</FieldLabel>
          <Input
            key={backup ? "backup" : "totp"}
            id="xe-2fa-code"
            name="code"
            required
            autoFocus
            autoComplete="one-time-code"
            inputMode={backup ? "text" : "numeric"}
            pattern={backup ? undefined : "[0-9 ]{6,7}"}
            maxLength={backup ? 32 : 7}
            className="xe:h-10 xe:font-mono xe:tracking-widest"
          />
        </Field>
        <label className="xe:flex xe:items-center xe:gap-2 xe:text-sm">
          <Checkbox checked={trust} onCheckedChange={(v) => setTrust(v === true)} />
          {tr("authScreen.trustThisDeviceFor30Days")}
        </label>
        <Button type="submit" className="xe:h-10 xe:w-full" disabled={pending}>
          {pending && <Spinner className="xe:size-4" />}
          {tr("authScreen.verify")}
        </Button>
        <div className="xe:flex xe:items-center xe:justify-between xe:text-sm">
          <button type="button" className="xe:text-muted-foreground xe:underline-offset-4 xe:hover:text-foreground xe:hover:underline" onClick={onBack}>
            <RiArrowLeftLine className="xe:mr-1 xe:inline xe:size-4" />
            {tr("authScreen.back")}
          </button>
          <button type="button" className="xe:text-muted-foreground xe:underline-offset-4 xe:hover:text-foreground xe:hover:underline" onClick={() => { setBackup((v) => !v); setError(null); }}>
            {backup ? tr("authScreen.useYourAuthenticatorApp") : tr("authScreen.useABackupCode")}
          </button>
        </div>
      </form>
    </>
  );
}

function ForgotPassword() {
  const tr = useTranslation();
  const { run, basePath } = useAdminRuntime();
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const email = String(new FormData(e.currentTarget).get("email") ?? "");
    setPending(true);
    setError(null);
    const result = await run({ type: "auth.forgotPassword", email });
    setPending(false);
    if (!result.ok) return void setError(result.error.message);
    setSentTo(email);
  }

  const back = (
    <AdminLink href={adminRoutes.login(basePath)} className="xe:text-sm xe:text-muted-foreground xe:underline-offset-4 xe:hover:text-foreground xe:hover:underline">
      <RiArrowLeftLine className="xe:mr-1 xe:inline xe:size-4" />
      {tr("authScreen.backToSignIn")}
    </AdminLink>
  );

  if (sentTo) {
    return (
      <>
        <RiMailSendLine className="xe:mb-4 xe:size-8 xe:text-muted-foreground" aria-hidden="true" />
        <Heading title={tr("authScreen.checkYourEmail")}>
          {tr("authScreen.if")} {sentTo} {tr("authScreen.belongsToAnAccountALinkToChooseANewPassword")}
        </Heading>
        {back}
      </>
    );
  }
  return (
    <>
      <Heading title={tr("authScreen.resetYourPassword")}>{tr("authScreen.enterYourEmailAndWeLlSendYouALinkToChoose")}</Heading>
      <form method="post" onSubmit={onSubmit} className="xe:flex xe:flex-col xe:gap-5">
        {error && <ErrorNote>{error}</ErrorNote>}
        <Field>
          <FieldLabel htmlFor="xe-forgot-email">{tr("common.email")}</FieldLabel>
          <Input id="xe-forgot-email" name="email" type="email" autoComplete="email" required autoFocus className="xe:h-10" />
        </Field>
        <Button type="submit" className="xe:h-10 xe:w-full" disabled={pending}>
          {pending && <Spinner className="xe:size-4" />}
          {tr("authScreen.sendResetLink")}
        </Button>
        {back}
      </form>
    </>
  );
}

function ChoosePassword({ invite, token, account, canRequestNew, onTwoFactor }: {
  invite: boolean;
  token: string;
  account: { email: string; name: string | null } | null;
  canRequestNew: boolean;
  onTwoFactor: () => void;
}) {
  const tr = useTranslation();
  const { run, basePath } = useAdminRuntime();
  const signedIn = useSignedIn();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  if (!account) {
    return (
      <>
        <RiShieldKeyholeLine className="xe:mb-4 xe:size-8 xe:text-muted-foreground" aria-hidden="true" />
        <Heading title={tr("authScreen.thisLinkHasExpired")}>
          {invite
            ? tr("authScreen.inviteLinksWorkFor7DaysAndOnlyOnceAskAn")
            : tr("authScreen.resetLinksWorkForOneHourAndOnlyOnce")}
        </Heading>
        <div className="xe:flex xe:gap-4 xe:text-sm">
          {!invite && canRequestNew && (
            <AdminLink href={`${basePath}/forgot-password`} className="xe:font-medium xe:underline xe:underline-offset-4">{tr("authScreen.sendANewLink")}</AdminLink>
          )}
          <AdminLink href={adminRoutes.login(basePath)} className="xe:text-muted-foreground xe:underline-offset-4 xe:hover:text-foreground xe:hover:underline">{tr("authScreen.backToSignIn")}</AdminLink>
        </div>
      </>
    );
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const password = String(form.get("password") ?? "");
    if (password !== String(form.get("confirm") ?? "")) return void setError(tr("authScreen.theTwoPasswordsDonTMatch"));
    setPending(true);
    setError(null);
    const result = await run<{ twoFactor: boolean }>({ type: "auth.resetPassword", token, password });
    if (!result.ok) {
      setPending(false);
      setError(result.error.message);
      return;
    }
    if (result.data.twoFactor) {
      setPending(false);
      onTwoFactor();
      return;
    }
    signedIn();
  }

  return (
    <>
      <Heading title={invite ? tr("authScreen.welcome", { value: account.name ? `, ${account.name}` : "" }) : tr("authScreen.chooseANewPassword")}>
        {invite ? tr("authScreen.chooseAPasswordForToJoinTheTeam", { email: account.email }) : tr("authScreen.forYouLlBeSignedInRightAfter", { email: account.email })}
      </Heading>
      <form method="post" onSubmit={onSubmit} className="xe:flex xe:flex-col xe:gap-5">
        {error && <ErrorNote>{error}</ErrorNote>}
        {/* Lets password managers save the new password for the right account. */}
        <input type="email" name="username" value={account.email} autoComplete="username" readOnly hidden />
        <Field>
          <FieldLabel htmlFor="xe-new-password">{invite ? tr("common.password") : tr("common.newPassword")}</FieldLabel>
          <PasswordInput id="xe-new-password" name="password" autoComplete="new-password" minLength={8} describedBy="xe-new-password-hint" autoFocus />
          <FieldDescription id="xe-new-password-hint">{tr("authScreen.atLeast8Characters")}</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="xe-confirm-password">{tr("authScreen.confirmPassword")}</FieldLabel>
          <PasswordInput id="xe-confirm-password" name="confirm" autoComplete="new-password" minLength={8} />
        </Field>
        <Button type="submit" className="xe:h-10 xe:w-full" disabled={pending}>
          {pending && <Spinner className="xe:size-4" />}
          {invite ? tr("authScreen.joinTheTeam") : tr("authScreen.savePasswordAndSignIn")}
        </Button>
      </form>
    </>
  );
}
