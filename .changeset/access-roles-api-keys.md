---
"xenon-cms": minor
---

Access control: row-level, field-level, custom roles and database API keys (#19).

- Access functions now receive `{ user, id?, doc?, data? }` and can return a `Where` filter. Lists only return matching documents (the filter runs in the database), single documents that don't match read as not found, and `create` checks the filter against the submitted data. Populated relations respect the target's rules.
- Field-level `access: { read, create, update }` on any field, including fields nested in groups, arrays and blocks. Unreadable fields are removed from every response and can't be filtered or sorted on. Values the user can't set are ignored, so defaults or stored values are kept. The admin hides or locks those fields.
- Custom roles via `auth.roles`. They show up in the Team tab and on API keys. `user.role` can be typed strictly by augmenting `XenonRoles`.
- API keys in Settings → API keys (new `xenon_api_keys` table). Keys are hashed and shown once, have a role plus optional per-collection/global operation scopes and an optional expiry, can be revoked instantly, and record a throttled `lastUsedAt`. Local API: `createApiKey`, `listApiKeys`, `revokeApiKey`, `deleteApiKey`. Static `auth.apiKeys` still work and accept `scopes`. API keys can't manage the team or other keys.
- REST responses of collections with field-level access are never publicly cached. Files in upload collections with row-level read rules are served only when their document is readable.
- `getGlobal` with `populate` now runs `afterRead` hooks on populated documents.
- Read-only text, number, date, email, URL and textarea fields in the admin now look locked (muted surface), matching disabled selects. Previously only their label was greyed out.
