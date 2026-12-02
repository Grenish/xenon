import "xenon-cms/styles.css";
import config from "@/xenon.config";
import { AdminPage, type AdminActionInput, type AdminPageProps, adminMetadata, runAdminAction } from "xenon-cms/next";
import { ColorPicker } from "./color-picker";

// Uses the branding from `config.admin` (title, icon).
export const metadata = adminMetadata(config);

// Custom admin inputs by key, for fields with `admin: { component }`.
const components = { "color-picker": ColorPicker };

async function action(input: AdminActionInput) {
  "use server";
  return runAdminAction(config, input);
}

export default function Page(props: Pick<AdminPageProps, "params" | "searchParams">) {
  return <AdminPage config={config} action={action} components={components} {...props} />;
}
