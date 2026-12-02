"use client";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AdminRouteData, AdminShellPayload } from "../../http/admin-loader";
import { type AdminRouter, createHistoryRouter } from "../shared/router";
import type { AdminComponents } from "../shared/admin-extensions";
import { AdminRoot } from "./root";
import { AdminRouteView } from "./route-view";
import { type AdminAction, fetchAdminData } from "./runtime";

export interface AdminAppProps {
  /** Payload for the current URL (from `loadAdminData`, e.g. inlined by `createAdminHandler`). */
  initialData: AdminRouteData;
  /** Public URL of the Xenon HTTP handler (`createHandler`), e.g. `"/api/xenon"`. */
  apiPath: string;
  /** Optional action transport. Defaults to HTTP `POST {apiPath}/_admin/action`. */
  action?: AdminAction;
  /**
   * Optional host router. When omitted, a History API router is used and the app loads `/_admin/data` for every
   * navigation itself. With a host router, the host loads data (e.g. in a route loader) and passes each new
   * payload as `initialData`.
   */
  router?: AdminRouter;
  /** Rendered while there is no shell yet (e.g. an initial `redirect` payload is being followed). */
  fallback?: ReactNode;
  /** Custom field inputs by key, for fields with `admin.component` (#27). */
  components?: AdminComponents;
}

const MAX_REDIRECTS = 5;

function currentHref(): string {
  return window.location.pathname + window.location.search;
}

function fallbackShell(apiPath: string): AdminShellPayload {
  return {
    theme: "system",
    basePath: "",
    apiPath,
    collections: [],
    globals: [],
    user: null,
    presenceToken: null,
    presignedUploads: false,
  };
}

/**
 * Self-contained client admin: `<AdminRoot>` + `<AdminRouteView>` driven by `GET {api}/_admin/data`.
 * Re-loads data on every navigation, Back/Forward and `router.refresh()`, follows `redirect` payloads and keeps the
 * previous view on screen while the next one loads. Used by the mounted SPA (`createAdminHandler`) and React hosts.
 */
export function AdminApp({ initialData, apiPath, action, router: hostRouter, fallback = null, components }: AdminAppProps): ReactNode {
  const [data, setData] = useState<AdminRouteData>(initialData);
  const loadedHref = useRef<string | null>(null);
  const inflight = useRef<AbortController | null>(null);
  const routerRef = useRef<AdminRouter | null>(null);
  // Set while the app itself rewrites the URL after a server redirect, so that replace doesn't trigger a load.
  const silent = useRef(false);

  const basePath = initialData.kind !== "redirect" ? initialData.shell?.basePath : undefined;
  const dataApiPath = (initialData.kind !== "redirect" ? initialData.shell?.apiPath : undefined) ?? apiPath;

  const load = useCallback(
    async (redirects = 0): Promise<void> => {
      inflight.current?.abort();
      const controller = new AbortController();
      inflight.current = controller;
      const href = currentHref();
      let next: AdminRouteData;
      try {
        next = await fetchAdminData(dataApiPath, window.location.pathname, window.location.search, { signal: controller.signal });
      } catch {
        // Aborted, offline or a server error: keep the current view; the next navigation or refresh retries.
        return;
      }
      if (controller.signal.aborted) return;
      if (next.kind === "redirect") {
        if (redirects >= MAX_REDIRECTS) return;
        silent.current = true;
        try {
          // Through the router so pathname subscribers (sidebar, palette) see the new URL.
          routerRef.current?.replace(next.to, { scroll: false });
        } finally {
          silent.current = false;
        }
        return load(redirects + 1);
      }
      inflight.current = null;
      loadedHref.current = href;
      setData(next);
    },
    [dataApiPath],
  );

  // Host-driven mode: the host passes a fresh payload per navigation.
  useEffect(() => {
    if (hostRouter) setData(initialData);
  }, [hostRouter, initialData]);

  const router = useMemo<AdminRouter>(
    () =>
      hostRouter ??
      createHistoryRouter({
        basePath,
        onNavigate: () => {
          if (!silent.current) void load();
        },
        onRefresh: () => void load(),
      }),
    [hostRouter, basePath, load],
  );
  routerRef.current = router;

  useEffect(() => {
    if (hostRouter) return;
    if (initialData.kind === "redirect") {
      silent.current = true;
      try {
        router.replace(initialData.to, { scroll: false });
      } finally {
        silent.current = false;
      }
      void load(1);
    } else {
      loadedHref.current = currentHref();
    }
    // Back/Forward. Deferred so listeners that undo the pop (the editor's unsaved-changes guard) run first.
    const onPop = () => {
      setTimeout(() => {
        if (currentHref() !== loadedHref.current) void load();
      }, 0);
    };
    window.addEventListener("popstate", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
      inflight.current?.abort();
    };
    // `initialData` only seeds the first render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostRouter, router, load]);

  if (data.kind === "redirect") return fallback;
  const shell = data.shell ?? fallbackShell(dataApiPath);

  return (
    <AdminRoot
      localization={shell.localization}
      translations={shell.translations}
      theme={shell.theme}
      basePath={shell.basePath}
      apiPath={shell.apiPath}
      action={action}
      router={router}
      collections={shell.collections}
      globals={shell.globals}
      user={shell.user}
      presenceToken={shell.presenceToken}
      presignedUploads={shell.presignedUploads}
      roles={shell.roles}
      apiKeys={shell.apiKeys}
      auth={shell.auth}
      branding={shell.branding}
      components={components}
      ai={shell.ai}
    >
      <AdminRouteView data={data} />
    </AdminRoot>
  );
}
