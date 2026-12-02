"use client";

/*
 * Custom admin field components and branding (#27). The config names a component by key
 * (`admin: { component: "color-picker" }`); the host registers the React component under that key
 * on the client (`<AdminPage components>` in Next.js, `mountAdmin({ components })` for the mounted
 * admin). Branding comes from `config.admin` through the shell payload.
 */
import { type ComponentType, createContext, type ReactNode, useContext, useMemo } from "react";
import type { FieldInputProps } from "../form/field-types";
import type { AdminBranding } from "./client-config";

/** A custom field input. It gets the same props as the built-in inputs. */
export type AdminFieldComponent = ComponentType<FieldInputProps>;

/** Custom field inputs by key, e.g. `{ "color-picker": ColorPicker }`. */
export type AdminComponents = Readonly<Record<string, AdminFieldComponent>>;

export type { AdminBranding };

interface AdminExtensions {
  components: AdminComponents;
  branding: AdminBranding | null;
}

const NONE: AdminComponents = {};
const Context = createContext<AdminExtensions>({ components: NONE, branding: null });

export function AdminExtensionsProvider({ components, branding, children }: { components?: AdminComponents; branding?: AdminBranding | null; children: ReactNode }) {
  const value = useMemo(() => ({ components: components ?? NONE, branding: branding ?? null }), [components, branding]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useAdminBranding(): AdminBranding | null {
  return useContext(Context).branding;
}

const warned = new Set<string>();

/**
 * The custom component registered under `key`, or `null` (built-in input). An unknown key falls back
 * to the built-in input and warns once in the browser console.
 */
export function useFieldComponent(key: string | undefined): AdminFieldComponent | null {
  const { components } = useContext(Context);
  if (!key) return null;
  const component = Object.hasOwn(components, key) ? components[key] : undefined;
  if (component) return component;
  if (!warned.has(key)) {
    warned.add(key);
    console.warn(
      `[xenon] No admin component is registered as "${key}"; showing the built-in input. Register it with <AdminPage components={{ "${key}": MyInput }} /> or mountAdmin({ components }).`,
    );
  }
  return null;
}
