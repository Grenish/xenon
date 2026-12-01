/** DOM ids shared by `createAdminHandler`'s HTML shell and the SPA entry. */
export const DATA_ELEMENT_ID = "xenon-admin-data";
export const ROOT_ELEMENT_ID = "xenon-admin";
/** Admin sub-path that serves the SPA's static assets: `{admin}/_xenon/{file}`. */
export const ASSET_SEGMENT = "_xenon";

/** One prebuilt SPA asset in the `xenon-cms/admin-assets` manifest. */
export interface AdminAssetFile {
  type: string;
  /** Strong ETag (content hash). */
  etag: string;
  /** Body size in bytes. */
  size: number;
  /** `text` bodies load as-is; `base64` bodies are decoded to bytes once. */
  encoding: "text" | "base64";
  /** Loads the body (its own module chunk, so unrequested assets are never parsed). */
  load: () => Promise<string>;
}

/** The generated `xenon-cms/admin-assets` manifest. */
export interface AdminAssetBundle {
  /** File name of the entry script (content-hashed). */
  script: string;
  /** File name of the stylesheet (content-hashed). */
  style: string;
  files: Record<string, AdminAssetFile>;
}
