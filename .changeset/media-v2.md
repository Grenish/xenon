---
"xenon-cms": minor
---

Add Media v2 (#25): focal point picker (`focalX`/`focalY`) on upload documents, browser-generated LQIP `blurDataURL` placeholders with server validation, framework-agnostic responsive image/`srcset` helpers with Cloudflare Images, imgix, Vercel, and custom loaders (`xenon-cms`) plus a thin `next/image` loader (`xenon-cms/next` and client-safe `xenon-cms/next/image`), media reference tracking (`xenon.mediaReferences()`, `GET {api}/{collection}/{id}/references`, `doc.references` admin action, and delete-dialog warnings), and a drag-and-drop multi-file upload queue in `MediaPicker` and upload collection lists.
