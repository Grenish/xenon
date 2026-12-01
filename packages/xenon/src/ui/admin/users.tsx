"use client";
import { RiDeleteBinLine, RiKeyLine, RiMailSendLine, RiMoreLine, RiShieldKeyholeLine, RiUserAddLine } from "@remixicon/react";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../components/alert-dialog";
import { Avatar, AvatarFallback } from "../components/avatar";
import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  DropdownMenuGroup,
  DropdownMenuLabel,
} from "../components/dropdown-menu";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "../components/field";
import { Input } from "../components/input";
import { Spinner } from "../components/spinner";
import { useAdmin } from "../shared/admin-context";
import type { AdminUserInfo } from "../shared/services";
import { initials, timeAgo } from "./format";
import { useAdminRuntime } from "./runtime";

type Role = AdminUserInfo["role"];
export type TeamMember = AdminUserInfo & { createdAt: string };

/** `"an admin"`, `"an editor"`, `"a reviewer"`. */
function withArticle(label: string): string {
  const lower = label.toLowerCase();
  return `${/^[aeiou]/.test(lower) ? "an" : "a"} ${lower}`;
}

export function UsersView({ users }: { users: TeamMember[] }) {
  const { user: me } = useAdmin();
  const { run, roles, auth } = useAdminRuntime();
  // With a mailer, new members get an email invite and choose their own password.
  const [byEmail, setByEmail] = useState(auth.email);
  const roleLabel = (id: string) => roles.find((r) => r.id === id)?.label ?? id;
  // Editor first in the invite dialog (the usual choice), admin last.
  const inviteRoles = [...roles.filter((r) => r.id !== "admin"), ...roles.filter((r) => r.id === "admin")];
  const [inviteOpen, setInviteOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [role, setRole] = useState<Role>("editor");
  const [passwordFor, setPasswordFor] = useState<TeamMember | null>(null);
  const [removing, setRemoving] = useState<TeamMember | null>(null);
  const [resettingTwoFactor, setResettingTwoFactor] = useState<TeamMember | null>(null);

  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setPending(true);
    const name = String(form.get("name"));
    const email = String(form.get("email"));
    const res = byEmail
      ? await run({ type: "users.invite", name, email, role }, { refresh: true })
      : await run({ type: "users.create", name, email, password: String(form.get("password")), role }, { refresh: true });
    setPending(false);
    if (!res.ok) return void toast.error(res.error.message);
    toast.success(byEmail ? `Invite sent to ${email}.` : "Team member added. Share their password with them securely.");
    setInviteOpen(false);
  }

  async function resendInvite(u: TeamMember) {
    const res = await run({ type: "users.resendInvite", userId: u.id }, { refresh: true });
    if (res.ok) toast.success(`New invite sent to ${u.email}.`);
    else toast.error(res.error.message);
  }

  async function resetTwoFactor() {
    if (!resettingTwoFactor) return;
    const res = await run({ type: "users.resetTwoFactor", userId: resettingTwoFactor.id }, { refresh: true });
    if (res.ok) toast.success(`Two-factor authentication is off for ${resettingTwoFactor.name || resettingTwoFactor.email}.`);
    else toast.error(res.error.message);
    setResettingTwoFactor(null);
  }

  async function changeRole(u: TeamMember, next: Role) {
    const res = await run({ type: "users.setRole", userId: u.id, role: next }, { refresh: true });
    if (res.ok) toast.success(`${u.name || u.email} is now ${withArticle(roleLabel(next))}.`);
    else toast.error(res.error.message);
  }

  async function setPassword(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!passwordFor) return;
    const form = new FormData(e.currentTarget);
    setPending(true);
    const res = await run({ type: "users.setPassword", userId: passwordFor.id, password: String(form.get("password")) });
    setPending(false);
    if (!res.ok) return void toast.error(res.error.message);
    toast.success("Password updated.");
    setPasswordFor(null);
  }

  async function remove() {
    if (!removing) return;
    const res = await run({ type: "users.remove", userId: removing.id }, { refresh: true });
    if (res.ok) toast.success("Team member removed.");
    else toast.error(res.error.message);
    setRemoving(null);
  }

  return (
    <section className="xe:rounded-lg xe:border xe:border-border xe:bg-card">
      <header className="xe:flex xe:flex-wrap xe:items-start xe:justify-between xe:gap-4 xe:border-b xe:border-border xe:px-6 xe:py-5">
        <div className="xe:flex xe:flex-col xe:gap-1">
          <h2 className="xe:text-[15px] xe:font-semibold">Team</h2>
          <p className="xe:text-sm xe:text-muted-foreground">
            {users.length === 1 ? "1 person" : `${users.length} people`} can sign in. Admins manage the team; {roles.length > 2 ? "other roles" : "editors"} work on content.
          </p>
        </div>
        <Button onClick={() => setInviteOpen(true)}>
          <RiUserAddLine data-icon="inline-start" /> Add member
        </Button>
      </header>

      <div className="xe:divide-y xe:divide-border">
        {users.map((u) => (
          <div key={u.id} className="xe:flex xe:items-center xe:gap-4 xe:px-6 xe:py-3.5">
            <Avatar className="xe:size-9">
              <AvatarFallback className="xe:bg-brand-soft xe:text-xs xe:font-semibold xe:text-brand">{initials(u.name, u.email)}</AvatarFallback>
            </Avatar>
            <div className="xe:min-w-0 xe:flex-1">
              <p className="xe:truncate xe:font-medium">
                {u.name || u.email} {u.id === me.id && <span className="xe:text-sm xe:font-normal xe:text-muted-foreground">(you)</span>}
              </p>
              <p className="xe:truncate xe:text-sm xe:text-muted-foreground">
                {u.email} · {u.invited ? `invited ${timeAgo(u.createdAt)}` : `joined ${timeAgo(u.createdAt)}`}
              </p>
            </div>
            {u.invited ? <Badge variant="outline">Invite pending</Badge> : null}
            {u.twoFactorEnabled ? <Badge variant="outline" title="Two-factor authentication is on">2FA</Badge> : null}
            <Badge variant={u.role === "admin" ? "outline" : "secondary"}>{roleLabel(u.role)}</Badge>
            {u.id !== me.id && (
              <DropdownMenu>
                <DropdownMenuTrigger render={<Button variant="ghost" size="icon" aria-label={`Options for ${u.email}`} />}>
                  <RiMoreLine />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="xe:w-56">
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>Role</DropdownMenuLabel>
                    <DropdownMenuRadioGroup value={u.role} onValueChange={(v) => changeRole(u, v as Role)}>
                      {roles.map((r) => (
                        <DropdownMenuRadioItem key={r.id} value={r.id}>{r.label}</DropdownMenuRadioItem>
                      ))}
                    </DropdownMenuRadioGroup>
                  </DropdownMenuGroup>
                  <DropdownMenuSeparator />
                  {u.invited && auth.email ? (
                    <DropdownMenuItem onClick={() => void resendInvite(u)}>
                      <RiMailSendLine /> Resend invite
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuItem onClick={() => setPasswordFor(u)}>
                    <RiKeyLine /> Set new password
                  </DropdownMenuItem>
                  {u.twoFactorEnabled ? (
                    <DropdownMenuItem onClick={() => setResettingTwoFactor(u)}>
                      <RiShieldKeyholeLine /> Reset two-factor
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuItem variant="destructive" onClick={() => setRemoving(u)}>
                    <RiDeleteBinLine /> Remove from team
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        ))}
      </div>

      <Dialog open={inviteOpen} onOpenChange={setInviteOpen}>
        <DialogContent className="xe:sm:max-w-md">
          <form method="post" onSubmit={create}>
            <DialogHeader>
              <DialogTitle>{byEmail ? "Invite a team member" : "Add a team member"}</DialogTitle>
              <DialogDescription>
                {byEmail ? "They'll get an email with a link to choose their password. It works for 7 days." : "They can sign in right away with the email and password you set."}
              </DialogDescription>
            </DialogHeader>
            <FieldGroup className="xe:py-5">
              <Field>
                <FieldLabel htmlFor="xe-u-name">Name</FieldLabel>
                <Input id="xe-u-name" name="name" required autoFocus />
              </Field>
              <Field>
                <FieldLabel htmlFor="xe-u-email">Email</FieldLabel>
                <Input id="xe-u-email" name="email" type="email" required />
              </Field>
              {byEmail ? null : (
                <Field>
                  <FieldLabel htmlFor="xe-u-password">Temporary password</FieldLabel>
                  <Input id="xe-u-password" name="password" type="text" minLength={8} required autoComplete="off" />
                  <FieldDescription>At least 8 characters. They can change it from their account page.</FieldDescription>
                </Field>
              )}
              <Field>
                <FieldLabel>Role</FieldLabel>
                <div className="xe:grid xe:grid-cols-2 xe:gap-2" role="radiogroup">
                  {inviteRoles.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      role="radio"
                      aria-checked={role === r.id}
                      onClick={() => setRole(r.id)}
                      className="xe:rounded-lg xe:border xe:border-input xe:p-3 xe:text-left xe:transition-colors xe:hover:bg-muted/60 xe:aria-checked:border-primary xe:aria-checked:bg-accent xe:aria-checked:ring-1 xe:aria-checked:ring-primary"
                    >
                      <span className="xe:block xe:text-sm xe:font-medium">{r.label}</span>
                      {r.description ? <span className="xe:block xe:text-xs xe:text-muted-foreground">{r.description}</span> : null}
                    </button>
                  ))}
                </div>
              </Field>
              {auth.email ? (
                <button
                  type="button"
                  className="xe:self-start xe:text-sm xe:text-muted-foreground xe:underline-offset-4 xe:hover:text-foreground xe:hover:underline"
                  onClick={() => setByEmail((v) => !v)}
                >
                  {byEmail ? "Set a temporary password instead" : "Send an email invite instead"}
                </button>
              ) : null}
            </FieldGroup>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setInviteOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={pending}>
                {pending && <Spinner className="xe:size-4" />} {byEmail ? "Send invite" : "Add member"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={!!passwordFor} onOpenChange={(o) => !o && setPasswordFor(null)}>
        <DialogContent className="xe:sm:max-w-md">
          <form method="post" onSubmit={setPassword}>
            <DialogHeader>
              <DialogTitle>Set a new password</DialogTitle>
              <DialogDescription>For {passwordFor?.email}.</DialogDescription>
            </DialogHeader>
            <FieldGroup className="xe:py-5">
              <Field>
                <FieldLabel htmlFor="xe-u-newpass">New password</FieldLabel>
                <Input id="xe-u-newpass" name="password" type="text" minLength={8} required autoFocus autoComplete="off" />
              </Field>
            </FieldGroup>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setPasswordFor(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={pending}>
                Save password
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!resettingTwoFactor} onOpenChange={(o) => !o && setResettingTwoFactor(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reset two-factor for {resettingTwoFactor?.name || resettingTwoFactor?.email}?</AlertDialogTitle>
            <AlertDialogDescription>
              Use this when they've lost their authenticator and backup codes. They'll sign in with their password only until they set it up again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={resetTwoFactor}>
              Reset two-factor
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {removing?.name || removing?.email}?</AlertDialogTitle>
            <AlertDialogDescription>They'll lose access immediately. Their content stays.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={remove}>
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
