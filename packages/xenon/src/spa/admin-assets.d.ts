// Generated at build time (`scripts/embed-admin-assets.ts` → dist/admin-assets.js). Typed here for `tsc`;
// keep in sync with `AdminAssetBundle` in ./constants.ts.
declare module "xenon-cms/admin-assets" {
  const bundle: {
    script: string;
    style: string;
    files: Record<string, { type: string; etag: string; size: number; encoding: "text" | "base64"; load: () => Promise<string> }>;
  };
  export default bundle;
}
