"use client";
import { useTranslation } from "./language";
import {
  RiArrowRightSLine,
  RiArrowRightUpLine,
  RiArrowUpDownLine,
  RiComputerLine,
  RiFileTextLine,
  RiGlobalLine,
  RiHome5Line,
  RiImageLine,
  RiLogoutBoxRLine,
  RiMenuLine,
  RiMoonLine,
  RiSearchLine,
  RiSettings3Line,
  RiSunLine,
  RiTeamLine,
  RiUserLine,
} from "@remixicon/react";
import { type ComponentType, Fragment, type ReactNode, useEffect, useState } from "react";
import { Avatar, AvatarFallback } from "../components/avatar";
import { Button } from "../components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../components/dropdown-menu";
import { Kbd } from "../components/kbd";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { Sheet, SheetContent, SheetTitle } from "../components/sheet";
import { cn } from "../lib/utils";
import { useAdmin } from "../shared/admin-context";
import type { ClientCollection } from "../shared/client-config";
import { AdminLink as Link, useAdminPathname, useAdminRouter } from "../shared/router";
import { adminRoutes } from "../shared/services";
import { BrandMark, useBrandName } from "./brand";
import { CommandPalette } from "./command-palette";
import { guardNavigation } from "./dirty-guard";
import { initials } from "./format";
import { type AdminTheme, useAdminRuntime, useRoleLabel } from "./runtime";
import { AvatarStack, dedupe, displayName, leavePresence, PersonAvatar, usePresence } from "./presence";
import { type Crumb, useShellBarContent } from "./shell-bar";
import type { PresencePeer } from "../../adapters/types";
import { GLOBALS_COLLECTION } from "../../core/types";

type Icon = ComponentType<{ className?: string }>;

export function collectionIcon(c: ClientCollection): Icon {
  return c.upload ? RiImageLine : RiFileTextLine;
}

/* -------------------------------------------------------------------------- sidebar */

function NavLink({ href, icon: Icon, children, active, onNavigate }: { href: string; icon: Icon; children: ReactNode; active: boolean; onNavigate?: () => void }) {
  return (
    <Link
      href={href}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      className={cn(
        "xe:group xe:flex xe:h-8 xe:items-center xe:gap-2.5 xe:rounded-md xe:px-2.5 xe:text-sm xe:transition-colors",
        active
          ? "xe:bg-sidebar-accent xe:font-medium xe:text-sidebar-accent-foreground"
          : "xe:text-sidebar-foreground xe:hover:bg-sidebar-accent/60 xe:hover:text-sidebar-accent-foreground",
      )}
    >
      <Icon className={cn("xe:size-4 xe:shrink-0", active ? "xe:text-foreground" : "xe:text-muted-foreground xe:group-hover:text-foreground")} />
      <span className="xe:truncate">{children}</span>
    </Link>
  );
}

function SidebarNav({ onNavigate }: { onNavigate?: () => void }) {
  const tr = useTranslation();
  const { basePath, collections, globals } = useAdmin();
  const pathname = useAdminPathname();
  const isActive = (href: string, exact = false) => (exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`));

  const groups = new Map<string, { key: string; href: string; icon: Icon; label: string; exact?: boolean }[]>();
  for (const c of collections) {
    const group = c.admin.group ?? (c.upload ? tr("shell.library") : tr("common.content"));
    groups.set(group, [
      ...(groups.get(group) ?? []),
      { key: `c:${c.slug}`, href: adminRoutes.list(basePath, c.slug), icon: collectionIcon(c), label: c.labels.plural },
    ]);
  }
  for (const g of globals) {
    const group = g.admin.group ?? tr("common.globals");
    groups.set(group, [
      ...(groups.get(group) ?? []),
      { key: `g:${g.slug}`, href: adminRoutes.global(basePath, g.slug), icon: RiGlobalLine, label: g.label, exact: true },
    ]);
  }

  return (
    <nav className="xe:flex xe:flex-1 xe:flex-col xe:gap-5 xe:overflow-y-auto xe:px-3 xe:pt-2 xe:pb-3" aria-label={tr("shell.main")}>
      <div className="xe:flex xe:flex-col xe:gap-px">
        <NavLink href={adminRoutes.dashboard(basePath)} icon={RiHome5Line} active={isActive(adminRoutes.dashboard(basePath), true)} onNavigate={onNavigate}>
          {tr("common.overview")}
        </NavLink>
      </div>
      {[...groups].map(([group, items]) => (
        <div key={group} className="xe:flex xe:flex-col xe:gap-px">
          <p className="xe:px-2.5 xe:pb-1.5 xe:text-xs xe:text-muted-foreground">{group}</p>
          {items.map((item) => (
            <NavLink key={item.key} href={item.href} icon={item.icon} active={isActive(item.href, item.exact)} onNavigate={onNavigate}>
              {item.label}
            </NavLink>
          ))}
        </div>
      ))}
      <div className="xe:mt-auto xe:flex xe:flex-col xe:gap-px">
        <NavLink href={adminRoutes.settings(basePath)} icon={RiSettings3Line} active={isActive(adminRoutes.settings(basePath))} onNavigate={onNavigate}>
          {tr("common.settings")}
        </NavLink>
      </div>
    </nav>
  );
}

/** Product and scope: the mark, the name, and the site this admin edits. */
function Brand() {
  const tr = useTranslation();
  const { basePath } = useAdmin();
  const brandName = useBrandName();
  const [host, setHost] = useState("");
  useEffect(() => setHost(window.location.host), []);
  return (
    <Link href={adminRoutes.dashboard(basePath)} className="xe:flex xe:min-w-0 xe:items-center xe:gap-2.5 xe:rounded-md xe:px-1.5 xe:py-1 xe:transition-colors xe:hover:bg-sidebar-accent/60">
      <BrandMark />
      <span className="xe:flex xe:min-w-0 xe:flex-col">
        <span className="xe:truncate xe:text-sm xe:font-semibold xe:leading-tight xe:tracking-[-0.01em]">{brandName}</span>
        <span className="xe:truncate xe:text-xs xe:leading-tight xe:text-muted-foreground" suppressHydrationWarning>{host || tr("common.content")}</span>
      </span>
    </Link>
  );
}

function SearchButton({ onOpen }: { onOpen: () => void }) {
  const tr = useTranslation();
  return (
    <button
      type="button"
      onClick={onOpen}
      className="xe:flex xe:h-8 xe:w-full xe:items-center xe:gap-2 xe:rounded-md xe:border xe:border-border xe:bg-background xe:px-2.5 xe:text-sm xe:text-muted-foreground xe:transition-colors xe:hover:border-input xe:hover:text-foreground"
    >
      <RiSearchLine className="xe:size-4" />
      <span className="xe:flex-1 xe:text-left">{tr("common.search")}</span>
      <Kbd className="xe:hidden xe:sm:inline-flex">⌘K</Kbd>
    </button>
  );
}

function UserMenu() {
  const tr = useTranslation();
  const { user, basePath } = useAdmin();
  const { theme, setTheme, run } = useAdminRuntime();
  const roleLabel = useRoleLabel();
  const router = useAdminRouter();

  async function signOut() {
    await leavePresence();
    await run({ type: "auth.logout" });
    router.replace(adminRoutes.login(basePath));
    router.refresh();
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            className="xe:flex xe:w-full xe:items-center xe:gap-2.5 xe:rounded-md xe:p-1.5 xe:text-left xe:transition-colors xe:hover:bg-sidebar-accent/60 xe:data-[popup-open]:bg-sidebar-accent"
          />
        }
      >
        <Avatar className="xe:size-7">
          <AvatarFallback className="xe:bg-brand-soft xe:text-[11px] xe:font-semibold xe:text-brand">{initials(user.name, user.email)}</AvatarFallback>
        </Avatar>
        <span className="xe:min-w-0 xe:flex-1">
          <span className="xe:block xe:truncate xe:text-[13px] xe:font-medium xe:leading-tight">{user.name || user.email}</span>
          <span className="xe:block xe:truncate xe:text-xs xe:leading-tight xe:text-muted-foreground">{roleLabel(user.role)}</span>
        </span>
        <RiArrowUpDownLine className="xe:size-3.5 xe:text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="xe:w-60">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="xe:font-normal">
            <span className="xe:block xe:text-sm xe:font-medium xe:text-foreground">{user.name || tr("shell.signedIn")}</span>
            <span className="xe:block xe:truncate xe:text-xs xe:text-muted-foreground">{user.email}</span>
          </DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => guardNavigation((replace) => (replace ? router.replace(adminRoutes.settings(basePath)) : router.push(adminRoutes.settings(basePath))))}>
          <RiUserLine /> {tr("shell.profileSecurity")}
        </DropdownMenuItem>
        {user.role === "admin" ? (
          <DropdownMenuItem onClick={() => guardNavigation((replace) => (replace ? router.replace(adminRoutes.settings(basePath, "team")) : router.push(adminRoutes.settings(basePath, "team"))))}>
            <RiTeamLine /> {tr("common.team")}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel>{tr("common.appearance")}</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={theme} onValueChange={(v) => setTheme(v as AdminTheme)}>
            <DropdownMenuRadioItem value="light">
              <RiSunLine /> {tr("shell.light")}
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="dark">
              <RiMoonLine /> {tr("shell.dark")}
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="system">
              <RiComputerLine /> {tr("common.system")}
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => guardNavigation(() => void signOut())}>
          <RiLogoutBoxRLine /> {tr("common.signOut")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SidebarContents({ onNavigate, onSearch }: { onNavigate?: () => void; onSearch: () => void }) {
  return (
    <>
      <div className="xe:flex xe:h-14 xe:items-center xe:px-3">
        <Brand />
      </div>
      <div className="xe:px-3 xe:pb-3">
        <SearchButton onOpen={onSearch} />
      </div>
      <SidebarNav onNavigate={onNavigate} />
      <div className="xe:px-3 xe:pb-3">
        <UserMenu />
      </div>
    </>
  );
}

/* -------------------------------------------------------------------------- top bar */

/** Teammates online right now, and what each is doing. Hidden when you're alone. */
function TeamPresence() {
  const tr = useTranslation();
  const { user, basePath, collections, globals } = useAdmin();
  const { snapshot } = usePresence();
  const pathname = useAdminPathname();
  // People on the open document/global are shown by the editor itself; list everyone else here.
  const [, docCollection, docId] = pathname.slice(`${basePath}/collections`.length).split("/");
  const [, globalSlug] = pathname.slice(`${basePath}/globals`.length).split("/");
  const onThisDoc = (p: PresencePeer) =>
    (pathname.startsWith(`${basePath}/collections/`) && !!docId && p.location?.collection === docCollection && p.location?.id === docId) ||
    (pathname.startsWith(`${basePath}/globals/`) && !!globalSlug && p.location?.collection === GLOBALS_COLLECTION && p.location?.id === globalSlug);
  const people = dedupe((snapshot?.peers ?? []).filter((p) => p.user.id !== user.id && !onThisDoc(p)));
  if (!people.length) return null;
  const where = (p: PresencePeer) => {
    if (p.location?.collection === GLOBALS_COLLECTION && p.location.id) {
      const g = globals.find((item) => item.slug === p.location!.id);
      if (g) return { label: tr(p.editing ? "presence.editingTitle" : "presence.viewingTitle", { title: g.label }), href: adminRoutes.global(basePath, g.slug) };
    }
    const c = p.location ? collections.find((col) => col.slug === p.location!.collection) : undefined;
    if (!p.location || !c) return { label: tr("common.overview"), href: adminRoutes.dashboard(basePath) };
    if (!p.location.id) return { label: tr("shell.browsing", { value: c.labels.plural.toLowerCase() }), href: adminRoutes.list(basePath, c.slug) };
    const title = p.location.title?.trim() || tr("shell.anUntitled", { value: c.labels.singular.toLowerCase() });
    return { label: tr(p.editing ? "presence.editingTitle" : "presence.viewingTitle", { title: title }), href: adminRoutes.edit(basePath, c.slug, p.location.id) };
  };
  return (
    <Popover>
      <PopoverTrigger
        render={<button type="button" aria-label={tr("shell.online", { length: people.length, value: people.length === 1 ? "teammate" : "teammates" })} className="xe:flex xe:h-8 xe:items-center xe:rounded-md xe:px-1.5 xe:transition-colors xe:hover:bg-sidebar-accent/60" />}
      >
        <AvatarStack peers={people} max={4} ringClass="xe:ring-frame" />
      </PopoverTrigger>
      <PopoverContent align="end" className="xe:w-80 xe:gap-1 xe:p-1.5">
        <p className="xe:px-2 xe:pt-1 xe:pb-1.5 xe:text-xs xe:text-muted-foreground">{tr("shell.onlineNow")}</p>
        <ul className="xe:flex xe:flex-col">
          {people.map((p) => {
            const w = where(p);
            return (
              <li key={p.user.id}>
                <Link href={w.href} className="xe:flex xe:items-center xe:gap-2.5 xe:rounded-md xe:px-2 xe:py-1.5 xe:transition-colors xe:hover:bg-muted">
                  <PersonAvatar user={p.user} editing={p.editing} />
                  <span className="xe:min-w-0 xe:flex-1">
                    <span className="xe:block xe:truncate xe:text-[13px] xe:font-medium">{displayName(p.user)}</span>
                    <span className="xe:block xe:truncate xe:text-xs xe:text-muted-foreground">{w.label}</span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

/** Where you are when a page doesn't say: derived from the route. */
function useDefaultCrumbs(): Crumb[] {
  const tr = useTranslation();
  const { basePath, collections, globals } = useAdmin();
  const pathname = useAdminPathname();
  if (pathname.startsWith(adminRoutes.settings(basePath))) return [{ label: tr("common.settings") }];
  const g = globals.find((item) => pathname === adminRoutes.global(basePath, item.slug));
  if (g) return [{ label: g.admin.group ?? tr("common.globals") }, { label: g.label }];
  const c = collections.find((col) => pathname.startsWith(adminRoutes.list(basePath, col.slug)));
  if (c) return [{ label: c.admin.group ?? (c.upload ? tr("shell.library") : tr("common.content")) }, { label: c.labels.plural }];
  return [{ label: tr("common.overview") }];
}

function Breadcrumbs({ crumbs }: { crumbs: Crumb[] }) {
  const tr = useTranslation();
  return (
    <nav aria-label={tr("shell.breadcrumb")} className="xe:flex xe:min-w-0 xe:items-center xe:gap-1 xe:text-sm">
      {crumbs.map((c, i) => {
        const last = i === crumbs.length - 1;
        return (
          <Fragment key={`${c.label}-${i}`}>
            {i > 0 ? <RiArrowRightSLine className="xe:hidden xe:size-4 xe:shrink-0 xe:text-muted-foreground/70 xe:sm:block" aria-hidden /> : null}
            {c.href && !last ? (
              <Link href={c.href} className="xe:hidden xe:shrink-0 xe:rounded-sm xe:px-1 xe:text-muted-foreground xe:transition-colors xe:hover:text-foreground xe:sm:inline">
                {c.label}
              </Link>
            ) : (
              <span aria-current={last ? "page" : undefined} className={cn("xe:truncate xe:px-1", last ? "xe:font-medium xe:text-foreground" : "xe:hidden xe:text-muted-foreground xe:sm:inline")}>
                {c.label}
              </span>
            )}
          </Fragment>
        );
      })}
    </nav>
  );
}

function TopBar({ onMenu }: { onMenu: () => void }) {
  const tr = useTranslation();
  const bar = useShellBarContent();
  const fallback = useDefaultCrumbs();
  const crumbs = bar?.crumbs?.length ? bar.crumbs : fallback;
  return (
    <header className="xe:sticky xe:top-0 xe:z-30 xe:flex xe:h-12 xe:shrink-0 xe:items-center xe:gap-3 xe:bg-frame xe:pr-3 xe:pl-2 xe:lg:static xe:lg:pr-4 xe:lg:pl-1">
      <Button variant="ghost" size="icon" className="xe:lg:hidden" onClick={onMenu} aria-label={tr("shell.openNavigation")}>
        <RiMenuLine />
      </Button>
      <div className="xe:min-w-0 xe:flex-1">
        <Breadcrumbs crumbs={crumbs} />
      </div>
      <div className="xe:flex xe:shrink-0 xe:items-center xe:gap-3">
        <TeamPresence />
        {bar?.status}
        {bar?.actions ?? (
          <a
            href="/"
            target="_blank"
            rel="noreferrer"
            className="xe:inline-flex xe:h-8 xe:items-center xe:gap-1 xe:rounded-md xe:px-2 xe:text-sm xe:text-muted-foreground xe:transition-colors xe:hover:bg-sidebar-accent/60 xe:hover:text-foreground"
          >
            {tr("shell.viewSite")}
            <RiArrowRightUpLine className="xe:size-4" />
          </a>
        )}
      </div>
    </header>
  );
}

/* -------------------------------------------------------------------------- shell */

/**
 * Signed-in layout. Desktop: a tinted frame (sidebar + 48px top bar, no rule between them) around a
 * white sheet inset 8px from the window's right and bottom edges; the sheet is the scroll container.
 * Phone and tablet: the frame folds away, the sheet is the screen, and the sidebar opens as a drawer.
 */
export function AdminShell({ children }: { children: ReactNode }) {
  const tr = useTranslation();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="xe:flex xe:min-h-dvh xe:bg-frame xe:lg:h-dvh xe:lg:overflow-hidden">
      <aside className="xe:hidden xe:w-[232px] xe:shrink-0 xe:flex-col xe:bg-sidebar xe:text-sidebar-foreground xe:lg:flex">
        <SidebarContents onSearch={() => setPaletteOpen(true)} />
      </aside>

      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <SheetContent side="left" className="xe:flex xe:w-72 xe:flex-col xe:gap-0 xe:bg-sidebar xe:p-0" showCloseButton={false}>
          <SheetTitle className="xe:sr-only">{tr("shell.navigation")}</SheetTitle>
          <SidebarContents onNavigate={() => setMobileOpen(false)} onSearch={() => { setMobileOpen(false); setPaletteOpen(true); }} />
        </SheetContent>
      </Sheet>

      <div className="xe:flex xe:min-w-0 xe:flex-1 xe:flex-col">
        <TopBar onMenu={() => setMobileOpen(true)} />
        <main
          id="xe-sheet"
          className="xe:flex-1 xe:bg-background xe:lg:mr-2 xe:lg:mb-2 xe:lg:overflow-y-auto xe:lg:rounded-[var(--radius-sheet)] xe:lg:border xe:lg:border-border xe:lg:[scrollbar-width:thin]"
        >
          <div className="xe:mx-auto xe:w-full xe:max-w-[1200px] xe:px-4 xe:pt-6 xe:pb-12 xe:sm:px-6 xe:lg:px-8 xe:lg:pt-7 xe:has-[[data-xe-full]]:max-w-none xe:has-[[data-xe-full]]:p-0">{children}</div>
        </main>
      </div>

      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
    </div>
  );
}
