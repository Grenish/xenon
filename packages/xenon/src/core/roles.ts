import type { XenonConfig, XenonRole } from "./types";

export interface RoleOption {
  id: XenonRole;
  label: string;
  description?: string;
}

const BUILT_IN: Record<"admin" | "editor", { label: string; description: string }> = {
  admin: { label: "Admin", description: "Full access, including the team, API keys and settings." },
  editor: { label: "Editor", description: "Works on content." },
};

function titleCase(name: string): string {
  return name.replace(/[-_]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

/** Every role a user or API key can have: `admin`, `editor`, then `auth.roles` in config order. */
export function roleOptions(config: Pick<XenonConfig, "auth">): RoleOption[] {
  const custom = config.auth?.roles ?? {};
  const out: RoleOption[] = (["admin", "editor"] as const).map((id) => ({
    id,
    label: custom[id]?.label ?? BUILT_IN[id].label,
    description: custom[id]?.description ?? BUILT_IN[id].description,
  }));
  for (const [id, options] of Object.entries(custom)) {
    if (id === "admin" || id === "editor") continue;
    out.push({ id, label: options.label ?? titleCase(id), ...(options.description ? { description: options.description } : {}) });
  }
  return out;
}

/** Whether `role` is `admin`, `editor` or one of `auth.roles`. */
export function isKnownRole(config: Pick<XenonConfig, "auth">, role: unknown): role is XenonRole {
  if (typeof role !== "string") return false;
  if (role === "admin" || role === "editor") return true;
  const custom = config.auth?.roles;
  return !!custom && Object.hasOwn(custom, role);
}
