# proxy-router — manual

Everything the README does not spell out: how the pieces fit together, the routing model,
the stored state, the message API, how the proxy configuration is applied and verified, the
authentication and exit-IP paths, permissions, and how to troubleshoot it.

- [Architecture](#architecture)
- [Message API](#message-api)
- [Routing model](#routing-model)
- [State model](#state-model)
- [Backup and restore](#backup-and-restore)
- [Applying the proxy configuration](#applying-the-proxy-configuration)
- [PAC internals](#pac-internals)
- [Proxy authentication and failure handling](#proxy-authentication-and-failure-handling)
- [Exit IP check](#exit-ip-check)
- [User interface](#user-interface)
- [Permissions](#permissions)
- [Installation and updates](#installation-and-updates)
- [Troubleshooting](#troubleshooting)
- [Known limitations](#known-limitations)

## Architecture

The extension has one writer and two read/write clients:

| Part | File | Role |
| --- | --- | --- |
| Service worker | `extension/src/background.js` | Owns the state, applies `chrome.proxy`, answers the message API, registers the auth/retry listeners, reconciles on wake-up, warms the session proxy-auth cache |
| PAC and matching | `extension/src/lib/pac.js` | Pure functions: rule normalization, host matching, binding sorting, PAC generation, proxy validation |
| Routing | `extension/src/lib/route.js` | Pure function: resolves the effective route for a host and renders it as text |
| Proxy authentication | `extension/src/lib/auth.js` | Pure functions: picks the account for a proxy 407 challenge (including challenges without a `challenger`) and decides credentials / cancel / pass-through for a challenge |
| State | `extension/src/lib/state.js` | Defaults, normalization, migration, `chrome.storage.local` load/save |
| Backup | `extension/src/lib/backup.js` | Backup envelope, export payload, import parsing, format/schema/version checks, checksum |
| Auto-list text format | `extension/src/lib/autoRules.js` | v2 `.txt` formatting/parsing for the direct/proxy lists and merge semantics |
| Serial queue | `extension/src/lib/serial.js` | Orders asynchronous work; keeps a cold-start reconcile behind a user action or vice versa |
| Formatting | `extension/src/lib/format.js` | Locale-aware UI strings for modes, accounts and protocols |
| Localization | `extension/src/shared/i18n.js`, `i18n-messages-*.js`, `extension/_locales/` | English / Simplified Chinese runtime and dictionaries, locale preference, manifest name and description |
| Constants | `extension/src/lib/constants.js` | Modes, protocols, exit-IP probe endpoints |
| Popup | `extension/src/popup/` | Mode switch, current-site binding, current-page route, exit-IP check |
| Options | `extension/src/options/` | Accounts (SOCKS5 no-auth state), site bindings, dual auto lists, global/PAC view, backup/restore |
| Shared styles | `extension/src/shared/` | Design tokens and the common component layer alongside the i18n modules |

Data flow:

```
popup / options ──chrome.runtime.sendMessage──▶ service worker
                                                  │
                                     sanitize ────┼──▶ chrome.storage.local
                                                  │
                                      apply ──────┼──▶ chrome.proxy
                                                  │
                                   read back ─────┘   verify + badge
```

`chrome.storage.onChanged` also refreshes both UI pages, so a change made from one view is
visible in the other without polling. There is no separate state broadcast; a change
notification carries no payload, and a view that needs the full state asks for it with
`GET_STATE`.

The service worker is the only component that writes `proxyRouterState` and the only one
that calls `chrome.proxy.settings.set`. UI pages never write storage directly. All writes
are serialized by a single promise queue: `commit()` reads the latest state (forcing a
reload from storage), applies a mutator to a structured clone, then calls `commitDraft()`,
which normalizes, applies, stores and updates the badge.

UI pages keep the language preference in their shared extension-origin `localStorage`
(`proxyRouterLocale`) and notify the service worker with `SET_UI_LOCALE`; the worker stores
the resolved locale separately as `proxyRouterUiLocale` for the toolbar title. That UI
preference is not part of `proxyRouterState`, is not serialized by the state write queue
and is never included in backups.

## Message API

All calls return a promise. Most resolve to `{ ok: true, state, ... }` or
`{ ok: false, error, state? }`; `TEST_EXIT` resolves to the check result instead of a state.
In the event of an unexpected exception the listener answers `{ ok: false, error }`; the UI
shows it in its error banner or toast.

| Type | Payload | Effect |
| --- | --- | --- |
| `SET_UI_LOCALE` | `{ locale: 'zh-CN' \| 'en' }` | Stores the resolved interface locale in `proxyRouterUiLocale` and refreshes toolbar titles; not part of proxy state or backups |
| `GET_STATE` | — | Returns the normalized state plus diagnostics (`levelOfControl`, `needsPac`, binding and auth counts, current proxy value, PAC script and size when applicable) |
| `SET_MODE` | `{ mode }` | Global mode; rejected for Auto/Proxy when no account exists |
| `SET_ACCOUNT` | `{ account: { id?, scheme, host, port, username?, password? } }` | Creates or updates an account; the new id is returned as `accountId`; the first account becomes the default. Username/password are kept only for HTTP/HTTPS; a SOCKS5 account discards them |
| `DELETE_ACCOUNT` | `{ accountId }` | Removes an account; its bindings fall back to the default account; deleting the last account resets the mode to `direct` |
| `SET_DEFAULT_ACCOUNT` | `{ accountId }` | Changes the default account |
| `SET_AUTO_RULES` | `{ auto: { direct: string[], proxy: string[] } }` | Replaces both auto-mode lists atomically; same normalized rule cannot be in both (direct wins); `unmatched` is preserved |
| `SET_AUTO_UNMATCHED` | `{ unmatched: 'direct' \| 'proxy' }` | Sets the fallback for hosts that match neither auto list |
| `SET_BINDING` | `{ pattern, action: 'direct' \| 'proxy' \| 'none', accountId? }` | Adds, updates or removes (action `none`) one site binding |
| `DELETE_BINDING` | `{ pattern }` | Shorthand for `SET_BINDING` with action `none` |
| `RESET_STATE` | — | Restores the default state (Direct, no accounts, no bindings, proxy list empty, editable local entries in the direct list, unmatched Direct) |
| `TEST_EXIT` | `{ host? }` | Runs an exit-IP check; with a host, through that page's route |
| `CHECK_UPDATE` | — | Queries the latest GitHub Release and returns `{ current, latest, hasUpdate, releaseUrl, notes }`; when a newer version exists the UI shows the notes and an 打开 Release 页面 button, which opens the Release page in a new tab only when clicked |
| `EXPORT_BACKUP` | `{ includeCredentials? }` | Builds a backup of the current configuration and returns `{ filename, text, counts, createdAt }`; the settings page writes the text to a file it downloads |
| `IMPORT_BACKUP` | `{ text }` | Re-runs the compatibility checks, stores a rollback snapshot, then replaces the configuration; returns `{ state, applied, warnings, counts, error?, code? }`. `applied: false` means the state was imported but `chrome.proxy` could not be applied |
| `GET_BACKUP_SNAPSHOT` | — | Returns the metadata of the one-slot rollback snapshot (`createdAt`, `extensionVersion`, `counts`, `mode`, `defaultAccountName`) or `null` |
| `RESTORE_BACKUP_SNAPSHOT` | — | Applies the rollback snapshot and clears it; returns `{ state, applied, counts }` |

`SET_MODE`, `SET_ACCOUNT`, `DELETE_ACCOUNT`, `SET_DEFAULT_ACCOUNT`, `SET_AUTO_RULES`,
`SET_AUTO_UNMATCHED`, `SET_BINDING`, `RESET_STATE`, `IMPORT_BACKUP` and
`RESTORE_BACKUP_SNAPSHOT` are serialized through the queue, and so is `TEST_EXIT` when it
targets a site; a global probe (no host), `GET_STATE`, `EXPORT_BACKUP` and
`GET_BACKUP_SNAPSHOT` run directly. `GET_STATE` waits for the startup reconcile.

## Routing model

For every request the PAC resolves a directive in this order:

1. **Site bindings**, sorted by specificity. More non-wildcard labels first, then more
   literal characters, then non-wildcard patterns before wildcard ones, then more literal
   characters in the whole pattern. First match wins; `mail.example.com` beats
   `example.com`, which beats `*.example.com`, which beats `*keyword*`, which beats `*`.
   A root-domain binding covers the domain and its subdomains. A binding resolves to
   `DIRECT` or to a `PROXY` / `HTTPS` / `SOCKS5` directive for its selected account
   (`default` follows the current default account).
2. **Global mode**:
   - `direct` → `DIRECT`;
   - `proxy` → the default account's directive for every non-bound host. There is no
     hard-coded local/private exception here; `fixed_servers` includes `<-loopback>` so
     Chromium's implicit loopback bypass is disabled too;
   - `auto` → evaluate rules from both the direct and proxy lists. For each list the most
     specific matching rule is selected, then the two winners are compared by specificity.
     A direct winner returns `DIRECT`; a proxy winner returns the default account's
     directive. If two matching rules have equal specificity, Direct wins. Normalized
     identical rules cannot be in both lists (Direct wins during normalization and the UI
     moves the rule instead of duplicating it).
   - If no rule matches in Auto mode, `auto.unmatched` chooses the fallback: `direct` →
     `DIRECT`, `proxy` → the default account. The fallback applies only in Auto mode.
3. No usable proxy account: any proxy intent degrades to `DIRECT` with reason `no-account`
   in `resolveRoute()`, so the popup and badges never claim traffic is proxied when it is
   not.

There is no hard-coded local range check in `resolveRoute()` or in the generated PAC.
New states and migrated states with the old bypass on receive the editable direct-list
defaults:

```text
localhost, *.local, *.internal, ::1,
127.0.0.0/8, 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 169.254.0.0/16, 0.0.0.0/8
```

The user may delete or move any of them. Global `direct` and `proxy` modes ignore the auto
lists entirely; a direct site binding remains available when one specific host must stay
direct under global proxy.

Rules match these forms (host only; scheme/path/port are stripped during normalization):

| Rule | Matches |
| --- | --- |
| `example.com` | `example.com` and every subdomain |
| `.example.com` | Same as `example.com` |
| `*.example.com` | Subdomains only (not the root domain) |
| `*keyword*` | Wildcard match on the whole host |
| `*` | Every host |
| `192.168.0.0/16` | IPv4 CIDR (the rule is canonicalized to its network address; longer prefix = more specific) |
| `::1`, `2001:db8::1` | Exact IPv6 address; compressed/expanded forms are compared canonically |
| `# comment` / `// comment` | Ignored |
| `https://foo.com/path` | Host extracted as `foo.com` |
| `[::1]:8080` | `::1` (port dropped) |
| `中文.com` | Converted to Punycode `xn--fiq228c.com` |

Specificity uses the same `bindingSpecificity` scoring for hostname/glob rules. An IPv4
CIDR scores `1,500,000 + prefix × 1000 + 1`, so a longer prefix wins; one-label wildcard
rules score lower, while hostname rules with two or more literal labels (such as
`*.google.com` or `192.0.2.1`) score higher. `ruleSpecificity()` exposes this ordering for
routing, bindings and PAC sorting. `^` and other regex syntax are not supported.

Auto rules are normalized by `normalizeAutoRules()`: lowercase, URLs reduced to their host,
leading/trailing dots and redundant rules removed, invalid syntax rejected by
`isValidRuleText()`, non-ASCII rules converted to Punycode (a wildcard containing non-ASCII
characters cannot be converted and is dropped), and CIDR rules canonicalized (for example
`192.168.1.5/24` becomes `192.168.1.0/24`). Malformed CIDR-looking inputs such as
`192.168.1.5/024` are rejected rather than truncated to a host. Exact IPv6 rules are
canonicalized to one compressed spelling (`0:0:0:0:0:0:0:1` → `::1`,
`::ffff:192.0.2.1` → `::ffff:c000:201`), so different spellings of the same address are one
rule for deduplication, conflicts, merging, bindings and specificity. Binding input is
validated with the same `isValidRuleText()` check. Lists preserve user order in storage;
matching and PAC generation sort by specificity. A rule appearing in both lists is kept
only in the direct list.

Quick-binding from the popup uses `bindingPatternForHost()`, which returns the registrable
domain (`eTLD+1`): `a.b.example.com` → `example.com`, `shop.example.co.uk` →
`example.co.uk`, `user.github.io` → `user.github.io` (a built-in common suffix table covers
common two-label suffixes and hosted suffixes). IP literals, `localhost` and single-label
hosts are returned unchanged.

## State model

The live configuration and interface locale use two keys in `chrome.storage.local`:
`proxyRouterState` (the configuration below) and `proxyRouterUiLocale` (the resolved
interface language mirrored for toolbar titles: `zh-CN` or `en`). An optional one-slot
rollback snapshot uses `proxyRouterStateBackup` while an imported configuration can still
be undone (see Backup and restore). Only `proxyRouterState` is backup data; schema version 3:

```json
{
  "version": 3,
  "mode": "direct",
  "accounts": [],
  "defaultAccountId": "",
  "bindings": [],
  "auto": {
    "unmatched": "direct",
    "direct": [
      "localhost", "*.local", "*.internal", "::1",
      "127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12",
      "192.168.0.0/16", "169.254.0.0/16", "0.0.0.0/8"
    ],
    "proxy": []
  },
  "updatedAt": 0,
  "lastError": null
}
```

The `auto` object has `unmatched` (`direct` or `proxy`), the direct and proxy rule arrays.
`whitelist` and `auto.bypassLocal` no longer exist in v3.

An authenticated HTTP / HTTPS account:

```json
{
  "id": "account-1",
  "name": "Office proxy",
  "scheme": "http",
  "host": "proxy.example.com",
  "port": 3128,
  "username": "user",
  "password": "secret"
}
```

A SOCKS5 account is stored without `username` or `password` (Chromium's SOCKS5 client
supports the no-authentication method only; see Known limitations).

A binding:

```json
{ "pattern": "example.com", "action": "proxy", "accountId": "account-1" }
```

`accountId: "default"` means "whichever account is default"; it follows later default
changes. A binding can still point a single host or CIDR direct while global mode is Proxy.

Normalization on every read and write:

- unknown modes fall back to the stored/default mode; the allowed set is `auto`, `direct`,
  `proxy`;
- accounts with an unknown scheme, empty/invalid host or a port outside `1-65535` are
  dropped; `id` and `name` are filled in, ids are de-duplicated, names are capped at 40 and
  credentials at 128 / 256 characters;
- for HTTP / HTTPS accounts a non-empty `username` marks authentication and a password is
  allowed to be empty; a password without a username is discarded;
- for `scheme: "socks5"` a username and password are always discarded, even if old storage,
  a crafted backup or a `SET_ACCOUNT` message supplies them;
- the default account id is kept only if it still exists, otherwise the first account is
  used, otherwise it is an empty string;
- when no account survives normalization, the mode collapses to `direct`, because Auto and
  Proxy have no usable route without an account;
- auto lists are normalized through `normalizeAutoRules()` (see Routing model), validated
  and de-duplicated; a rule present in both lists stays only in the direct list; in v3 the
  lists keep their user order (matching/PAC sort by specificity);
- bindings are normalized, de-duplicated per pattern (last one wins), filtered to valid
  actions and existing accounts (or `default`), then sorted by `ruleSpecificity()`;
- `updatedAt` accepts only positive numbers and `lastError.message` is capped at 500.

`version: 3` is the storage schema version and is independent of the extension version
(2.1.0).

### Local migration (one-way)

`sanitizeState()` keeps local storage upgrading smoothly; this migration path is not used
by backup or rules-file import, which are strict (see Backup and restore):

- the earliest internal schema (`proxy: { scheme, host, port }`, no accounts) still yields
  one account named `默认账户` when valid;
- old v1 / v2 auto storage (`whitelist` plus `auto.bypassLocal`) becomes:
  - `auto.unmatched = "direct"` (the old behavior for unmatched hosts);
  - `auto.proxy` = the normalized old `whitelist`;
  - `auto.direct` = `LOCAL_DIRECT_RULES` when the old `bypassLocal` was `true` (or absent),
    otherwise an empty list (the old explicit local-through-proxy choice is preserved);
- if a stored object already has the v3 `auto.direct` / `auto.proxy` arrays, they are
  normalized as written; an intentionally empty direct list is not re-seeded;
- `reconcile()` saves the migrated state once when the stored object is not v3/new-shape.

A second key, `proxyRouterStateBackup`, holds the one-slot rollback snapshot used by the
backup import (see [Backup and restore](#backup-and-restore)). It stores a complete backup
envelope, not a bare state, so restoring it goes through the same validation path as an
imported file. A snapshot written by an older extension is rejected by the same strict
version checks and reported as unavailable.
## Backup and restore

The settings page moves a complete configuration between profiles or machines through one
JSON file. Both directions are message types (`EXPORT_BACKUP`, `IMPORT_BACKUP`,
`GET_BACKUP_SNAPSHOT`, `RESTORE_BACKUP_SNAPSHOT`); the service worker remains the only writer
and applies an imported state through the same `commitDraft()` path as every other change.

**Import / export is deliberately not backward compatible since 2.0.0.** The format version and
the data schema version are exact matches, not ranges. Old 1.x backup files are rejected with
`format-too-old` or `schema-too-old`; newer files are rejected with `format-too-new` or
`schema-too-new` and ask the user to upgrade. Local-storage migration is separate and never
runs on an imported payload.

The file is UTF-8 JSON with a stable v2 envelope:

```json
{
  "app": "proxy-router",
  "kind": "backup",
  "format": "proxy-router-backup",
  "formatVersion": 2,
  "createdAt": 1765680000000,
  "extensionVersion": "2.1.0",
  "stateVersion": 3,
  "includesCredentials": true,
  "counts": {
    "accounts": 2,
    "authAccounts": 1,
    "bindings": 1,
    "rules": 4,
    "directRules": 2,
    "proxyRules": 2
  },
  "checksum": { "algorithm": "sha256", "value": "…" },
  "payload": {
    "version": 3,
    "mode": "auto",
    "accounts": [
      {
        "id": "account-1",
        "name": "Office proxy",
        "scheme": "http",
        "host": "proxy.example.com",
        "port": 3128,
        "username": "user",
        "password": "secret"
      },
      {
        "id": "account-2",
        "name": "SOCKS5",
        "scheme": "socks5",
        "host": "proxy.example.net",
        "port": 1080
      }
    ],
    "defaultAccountId": "account-1",
    "bindings": [{ "pattern": "example.com", "action": "proxy", "accountId": "default" }],
    "auto": {
      "unmatched": "proxy",
      "direct": ["localhost", "192.168.0.0/16"],
      "proxy": ["example.com", "*.google.com"]
    }
  }
}
```

`payload` contains exactly the configuration fields of the stored state; the runtime fields
`updatedAt` and `lastError` are never exported and are re-created on import. `counts.rules` is
the sum of `directRules` and `proxyRules` (the direct list, the proxy list, or both may be
empty). `checksum` is the SHA-256 of the canonical JSON of `payload` (keys sorted, arrays keep
their order). Export writes the envelope pretty-printed with a trailing newline; the proposed
filename is `proxy-router-backup-v<extensionVersion>-<yyyyMMdd-HHmm>.json`.

"包含凭据" defaults to on. It only affects HTTP / HTTPS accounts that have a username: their
username and password are written in plain text. SOCKS5 accounts carry no credentials to
export; normalization strips any supplied ones. Turning the checkbox off omits username and
password from every account, and importing such a backup requires re-entering credentials for
authenticated HTTP / HTTPS accounts.

Checks run before anything is written:

| Check | Rule | On failure |
| --- | --- | --- |
| JSON / size | valid UTF-8 JSON up to 8 MB | `not-json` / `too-large` |
| Envelope | object with `app`, `format`, `kind` markers | `not-backup` |
| Format version | integer, **exactly 2** | invalid → `format-invalid`; newer → `format-too-new` (upgrade first); older → `format-too-old` (old backups not compatible) |
| Payload + schema version | `payload.version` integer, **exactly 3**, `accounts` / `bindings` arrays, and `auto` with `unmatched` (`direct` / `proxy`) plus `direct` / `proxy` arrays; legacy migration fields are rejected | missing payload → `missing-payload`; missing/invalid version or invalid v3 shape/legacy fields → `schema-invalid`; newer → `schema-too-new` (upgrade first); older → `schema-too-old` (old backups not compatible) |
| Checksum | SHA-256 of canonical payload when present | missing/mismatch only adds a warning (`checksum-missing` / `checksum-mismatch`); import continues |
| Extension version | `extensionVersion` compared with the running manifest only for display/warnings | newer/older only adds `extension-newer` / `extension-older`; it does not gate because format and schema already match |

After those checks, `sanitizeState(payload)` validates content and the parser reports what
changed rather than silently dropping it: invalid accounts (`accounts-dropped`), invalid or
duplicate bindings (`bindings-dropped`), invalid/duplicate/conflicting auto rules
(`rules-dropped`), an unknown mode (`mode-invalid`), SOCKS5 credentials supplied in a v3
payload (`socks5-credentials-dropped`), a credential-free export (`no-credentials`), and a
completely empty configuration (`empty-backup`). A checksum mismatch does not block import.
The imported payload is sanitized with `allowLegacyMigration: false`: a v3 payload carrying
legacy `proxy`, `whitelist` or `auto.bypassLocal` fields is rejected as `schema-invalid`
instead of creating an account or seeding defaults. `accounts` and `bindings` must be arrays,
and `auto.unmatched` must be `direct` or `proxy`.

Before writing, the worker stores the current configuration as a complete backup envelope
under `proxyRouterStateBackup` in `chrome.storage.local`; it is a one-slot snapshot. The
snapshot also records its extension version and counts and is re-validated through the same
strict parser when restored, so restoring fails cleanly if the schema is no longer supported.
`RESTORE_BACKUP_SNAPSHOT` applies the snapshot once and then removes it; only the most recent
import can be undone. The snapshot contains credentials when the pre-import state had them,
in the same local storage as the live configuration; it is removed after a successful undo
and is never uploaded.

Export and import perform no network requests. A backup exported with credentials contains
those HTTP / HTTPS passwords in plain text and should be handled like a password.

## Applying the proxy configuration

`desiredProxyValue(state)` derives the `chrome.proxy` value:

| State | Value |
| --- | --- |
| no accounts | `{ mode: "direct" }` (Auto/Proxy have no usable route) |
| no bindings and mode `direct` | `{ mode: "direct" }` |
| no bindings and mode `proxy` | `fixed_servers` with the default account and `bypassList: ["<-loopback>"]`; no local/private ranges are added and Chromium's implicit loopback bypass is disabled |
| mode `auto`, or any binding | `pac_script` with the generated PAC |

After `chrome.proxy.settings.set`, the worker reads the value back. If it differs from the
expected value (by PAC `data`, or by `singleProxy` and bypass list for `fixed_servers`) it
sets it once more and checks again; a second mismatch is reported as an error instead of
being ignored. It then reads `chrome.proxy.settings.get({ incognito: false })` and requires
`levelOfControl === "controlled_by_this_extension"`. Other extensions or an enterprise
policy leave the settings controllable-but-not-controlled; that becomes a visible error
instead of a silent no-op.

Every commit stores `lastError` (message, timestamp, mode) when application or verification
fails, and lets both UI pages refresh from `chrome.storage.onChanged`. The options page also
renders the `levelOfControl` text and reports the same error in a banner. On `reconcile()`,
a one-time shape upgrade from old local storage is saved even when the proxy value itself
did not change.

The toolbar state follows the **active tab's effective route**, not the global mode. The
action icon (auto / direct / proxy variants), badge (`A` / `D` / `P`, or `!` on failure) and
tooltip are recomputed when the state changes, when the active tab changes, and when a tab
finishes navigating. A site bound to Direct under a global Proxy mode shows the direct
icon/badge; a page that cannot be bound (`chrome://`, extension pages) falls back to the
global mode. These values are per tab, so two tabs with different bindings show different
toolbar states. `describeRoute()` explains the exact reason: a binding, an auto direct or
proxy rule with its pattern, an unmatched auto fallback, or the global mode.

`reconcile()` runs on `onInstalled`, `onStartup` and on every service-worker start. It reads
the stored state (creating defaults when absent, migrating old local schemas and saving the
v3 shape), applies it, refreshes the per-tab toolbar state and caches it. Because MV3 service
workers are recycled, this is what makes the configuration self-healing after the worker is
suspended.

All work — startup reconcile and user writes — goes through the serial queue. Without it, a
cold-start reconcile could read the old state and write the old PAC after a user saved a new
binding. The queue guarantees ordering, and the read-back verification catches the
remaining edge cases.

## PAC internals

`buildPacScript(config)` produces a self-contained script; nothing is fetched at runtime.
`config` contains `mode`, `accounts`, `defaultAccountId`, `bindings` and `auto`
(`unmatched`, `direct`, `proxy`).

```js
var GLOBAL_MODE = "auto";          // auto | direct | proxy
var DEFAULT_DIRECTIVE = "PROXY proxy.example.com:3128";
var AUTO_DEFAULT_DIRECTIVE = "DIRECT"; // or DEFAULT_DIRECTIVE when unmatched = "proxy"
var BINDINGS = [                   // pre-sorted, most specific first
  { t: "suffix", p: "mail.example.com", d: "HTTPS mail.example.com:443" },
  { t: "glob", p: "*.cdn.example", d: "DIRECT" },
  { t: "cidr", p: "192.168.0.0/16", d: "DIRECT" }
];
var AUTO_RULES = [                 // both lists merged, sorted by specificity, Direct wins ties
  { t: "suffix", p: "login.example.com", d: "DIRECT" },
  { t: "suffix", p: "example.com", d: "PROXY proxy.example.com:3128" },
  { t: "ipv6", p: "0000:…:0001", d: "DIRECT" }
];

function FindProxyForURL(url, host) {
  // lowercase host, strip IPv6 brackets and a trailing dot
  // binding match → its directive (bindings always win)
  // global direct → DIRECT; global proxy → DEFAULT_DIRECTIVE
  // auto: first matching AUTO_RULES entry → its directive
  // otherwise AUTO_DEFAULT_DIRECTIVE
}
```

Details:

- `PROXY` / `HTTPS` / `SOCKS5` map to `http` / `https` / `socks5` accounts; IPv6 account
  hosts are bracketed (`PROXY [::1]:8080`).
- Compiled rule types are `suffix` (domain / IP root and subdomains), `glob` (`*` matcher),
  `cidr` (IPv4 CIDR) and `ipv6` (exact IPv6 stored as its canonical 8-group key). A small
  `*` matcher is used instead of `shExpMatch`, so behavior stays predictable across PAC
  engines. Exact IPv6 input is canonicalized with a small pure helper; IPv4 CIDR is matched
  numerically against the prefix length.
- Bindings and both auto lists use the same specificity ordering (`ruleSpecificity`). A
  Direct rule wins when two different rules have equal specificity. Auto proxy rules always
  return the default account directive; use a site binding to send one host to a different
  account.
- `AUTO_RULES` is built from the combined direct and proxy lists; proxy action compiles to
  the default account directive and direct action to `DIRECT`. The fallback comes from
  `auto.unmatched`; it is only consulted when `GLOBAL_MODE === "auto"`.
- There is no `MATCH_ALL`, `SUFFIX_RULES`, `GLOB_RULES`, `BYPASS_LOCAL` or hard-coded local
  check. Localhost / private networking is ordinary editable rules in the direct list.
- The whole script is guaranteed to be pure ASCII: Chromium rejects PAC data containing
  non-ASCII characters, which would take proxy control away from the extension. IDN rules
  are converted to Punycode; a wildcard containing non-ASCII characters is dropped.
- A `try/catch` around the body returns `DIRECT` on any unexpected error; a broken script
  must never break browsing entirely.
## Proxy authentication and failure handling

The extension registers one `chrome.webRequest.onAuthRequired` listener at top level (it
must exist when the worker is woken by an auth event) with `["asyncBlocking"]` for
`<all_urls>`, which requires the `webRequest` and `webRequestAuthProvider` permissions and
Chrome / Edge 120+. It also registers non-blocking `onBeforeRequest`, `onCompleted` and
`onErrorOccurred` observers for HTTP(S) URLs, plus a `tabs.onRemoved` cleanup listener.

The auth handler:

1. Delegates non-proxy challenges (`details.isProxy !== true`) back to the browser
   (`{}`), so a site's own 401 keeps the browser's native login dialog. The rest of this
   section applies only to `details.isProxy === true`.
2. Reads the challenger host and port. Chromium can omit them for HTTPS-proxy challenges
   (for example background requests made by the Edge / Chrome new-tab page); when that
   happens the handler uses the account the request is actually routed to, or the only
   credential-bearing account.
3. When the challenger is known, only accounts with the same host (and port, when provided)
   are considered; multiple matches prefer the request's actual route and then the default
   account. It never answers with credentials for a challenge that names a different proxy.
4. Supports Basic challenges only. For the first challenge of a `requestId` it answers with
   `{ authCredentials: { username, password } }` exactly once. If the same `requestId` is
   challenged again (the credentials were rejected), no account matches, or `scheme` is not
   `basic`, it returns `{ cancel: true }` and records a proxy failure. It never returns `{}`
   for a proxy challenge, so the browser's proxy login dialog is not shown.
5. A proxy failure is retried **on the same route**: the affected tab reloads the same URL
   after 300, 800 and 1500 ms. The initial attempt plus three retries makes four attempts.
   `chrome.proxy.settings` and the stored state are not modified, and there is no fallback to
   direct — a failed proxy request is never repeated with the user's real IP.
6. A main-frame `onErrorOccurred` with `ERR_PROXY_CONNECTION_FAILED`,
   `ERR_TUNNEL_CONNECTION_FAILED`, `ERR_PROXY_AUTH_REQUESTED`,
   `ERR_INVALID_AUTH_CREDENTIALS` or `ERR_TOO_MANY_RETRIES` counts as a proxy failure too.
   A main-frame response of HTTP 502, 503 or 504 while the effective route is a proxy also
   counts. Site-level 401s and ordinary origin/network errors do not.
7. After the fourth failure the extension stops retrying and leaves the browser's default
   error page in place (for example HTTP ERROR 407 after the cancelled proxy challenge).
   No custom page is opened and there is no extension-provided retry button; reloading the
   tab starts a new four-attempt cycle.

### Proxy-auth cache warm-up

Chromium does not deliver proxy challenges for browser-level requests (browser UI and
Edge's built-in new-tab page) to extension `webRequest` listeners. A cold browser session
can therefore show Edge's native proxy login dialog on startup even when an authenticated
proxy account is configured.

After a successful `reconcile` or state commit, the worker schedules one warm-up request
when the effective route for `proxy-auth-warmup.invalid` is a proxy account with a
non-empty username. The service worker itself fetches
`http://proxy-auth-warmup.invalid/_proxy_router_warmup` with `cache: 'no-store'`,
`credentials: 'omit'` and a 4-second timeout. That request triggers a normal `407` →
`onAuthRequired` flow; supplying the credentials once makes Chromium cache them for the
browser session, so subsequent browser-level requests are authenticated from the cache
without a prompt or a switch to direct. The reserved `.invalid` host is never a real
site. Direct routes and accounts without a username skip the warm-up; a warm-up failure
is logged and leaves the regular retry counters untouched because the request has
`tabId: -1`. Warm-ups are deduplicated per state revision / account while the worker is
alive and are not allowed to overlap.

Retry counts live in the service worker's memory, keyed by tab and top-level URL. A
main-frame `onBeforeRequest` starts a fresh attempt (a user reload resets the count; the
extension's own reload keeps it); a main-frame `onCompleted` with a status other than 407
clears it; closing the tab or navigating away clears it. Concurrent auth/error events for
one attempt are counted once. If the worker is restarted the counters are lost (the three
retry delays are 300, 800 and 1500 ms, totalling 2.6 s).

HTTP and HTTPS proxy accounts use Basic authentication. Chromium's SOCKS5 client only
offers the no-authentication method (greeting `[0x05, 0x01, 0x00]`), so SOCKS5 accounts
cannot answer a username / password challenge: they are stored without credentials, the
credential fields are hidden, old stored credentials are stripped, and no SOCKS5
credentials are ever sent. Use an HTTP / HTTPS account when proxy authentication is
required. NTLM, Digest and Kerberos are not implemented. Credentials are only ever sent to
the configured proxy.

## Exit IP check

`TEST_EXIT` with a host resolves that host's effective route first. It then builds a
temporary PAC identical to the user's configuration plus forced bindings for every probe
hostname, so the probes use exactly the page's route (Direct, or the bound account). The
temporary value is applied, the probes are fetched in order with an 8-second timeout each,
and the previous configuration is restored in a `finally` block — including when the check
fails. The whole check is serialized, so a user action cannot land between the temporary and
restored values.

Probe endpoints, in order: `https://ipinfo.io/ip`, `https://icanhazip.com`,
`https://ifconfig.me/ip`, `http://ip-api.com/json/?fields=query`. The first successful
response that contains an IP wins. The result reports the IP, the endpoint label, elapsed
time and, on failure, the per-endpoint errors.

The check is a snapshot, not a background monitor: it changes the proxy configuration only
for the duration of the request and puts it back. Pages that keep existing connections do
not observe the temporary change.

## User interface

The interface is available in **English** and **Simplified Chinese**. The default
preference is `auto`: the Chromium UI language (`chrome.i18n.getUILanguage()`, falling back
to `navigator.languages`) selects Simplified Chinese when it starts with `zh` and English
for every other locale. Users can override this under **Global & advanced →
Interface language** (`Auto (follow browser)` / `简体中文` / `English`); both pages read the
shared `localStorage` key `proxyRouterLocale` and reload when it changes. On load each page
resolves the locale, sets `<html lang>` and sends `SET_UI_LOCALE` to the service worker,
which stores `proxyRouterUiLocale` and uses the same language for the toolbar title.
Extension name and description are localized by Chromium through `_locales/en` and
`_locales/zh_CN` (`default_locale: "en"`).

Localization is implemented in `extension/src/shared/i18n.js` with the static-markup table
in `i18n-messages-static.js` and runtime/dictionary entries in `i18n-messages-app.js`.
Chinese source strings are the dictionary keys; `t()` returns English in `en` mode and the
original Chinese otherwise, and `applyStaticI18n()` translates static text nodes and
`placeholder` / `title` / `aria-label` / `alt` attributes on load. Backend errors produced
by the service worker are localized where displayed with `localizeText()`; a missing key
falls back to the Chinese source so the UI remains usable. Both pages share the same
vintage-desktop component layer and use `aria-checked` / `role="radio"` semantics for the
segmented controls.

Generated fallback names for unnamed accounts and legacy `默认账户` names also follow the
runtime locale (`Account 1` / `账户 1`, `Default account` / `默认账户`); names already
stored in `proxyRouterState` remain user data and are never rewritten when the interface
language changes.

The settings window fills the viewport at a fixed height. Its main content area scrolls
internally, and long lists (accounts, site bindings, direct and proxy auto lists) are capped
and scroll inside their own box. The popup and the settings page share one hover-revealed overlay scrollbar
(`extension/src/shared/scrollbar.js`), so every scrollable surface behaves the same.

Popup (toolbar icon):

- title bar with the current page route badge (global mode when the page cannot be bound)
  and version;
- global mode segmented control (Auto / Direct / Proxy), keyboard-navigable with arrow keys,
  Home and End;
- current-site card: the active tab's host, No binding / Direct / Proxy, an account
  selector shown only for Proxy (`Default` first), a hint explaining what the binding will
  cover, and a "current effective route" readout;
- current-page route card: route description, capability summary, and the exit-IP check
  button with its result line;
- empty state when no account exists (with a shortcut to the options page), and a disabled
  site card on non-HTTP(S) pages;
- a custom minimal scrollbar that appears on hover/scroll.

Options page: one page, five views, hash-routed (`#accounts`, `#sites`, `#rules`,
`#general`, `#backup`) and reachable from the vintage menu bar (File / Edit / View / Help) as
well. The File menu also carries the backup export and import entries. The Help menu contains
Help (`使用说明`, F1), Check for updates (`检查更新`, GitHub release check with release notes
and a link to the Release page) and About (`关于`, version and permissions summary).

- **Accounts** — list with the default radio, scheme chip, host:port and auth hint (SOCKS5
  rows say `仅无认证` / "no authentication only"); inline editor with validation; empty state. Choosing SOCKS5 hides the
  username / password fields, shows a notice explaining Chromium's no-auth limitation and a
  compatible save action row, and never sends credentials. Choosing HTTP / HTTPS restores the
  optional Basic credential fields. The default account is always one of the configured
  accounts, so a separate "no default" warning would be unreachable and is not rendered.
- **Site bindings** — list with pattern, action chip, account chip and effective account;
  manual add form (account select disabled for Direct); confirmation on delete.
- **Auto-mode lists** — an unmatched-domain selector (Direct / Proxy, default Direct) with
  a descriptive note and current badge; side-by-side direct and proxy list cards with rule
  counts, match-type chips (root and subdomains / subdomains only / wildcard / exact address / CIDR; `根域及子域` / `仅子域` / `通配符` / `精确地址`), per-row move
  to the other list and delete with confirmation, and a note that proxy rules use the
  default account. The bulk add row has a direct / proxy target selector, live
  "will add / move / skip duplicate" feedback, import and export buttons. Rule import
  accepts only the v2 text format (`# Proxy Router auto rules v2`, `[direct]`, `[proxy]`);
  the header must be the first non-blank line, later blank / `#` / `//` comment lines are
  ignored, files are capped at 1 MB, and legacy plain files or other formats show an
  inline reason in the rules feedback banner.
- **Global & advanced** — interface language selector (Auto / 简体中文 / English), mode
  cards (Auto/Proxy disabled while no account exists), a summary of the current auto
  counts / fallback / binding count, PAC preview, a note that the old local-network bypass
  switch moved to editable direct-list defaults, and restore-defaults confirmation.
- **Backup & restore** — export card with account / binding / dual-list counts and an
  "include credentials" checkbox (SOCKS5 carries none); import card with file picker,
  strict v2/v3 compatibility preview, warnings, and an overwrite confirmation; a snapshot
  card showing the state saved before the last import with a one-shot Undo import
  (`撤销导入`) action.

Version strings in the title bar, status bar and About dialog are filled from
`chrome.runtime.getManifest()`, so they follow `manifest.json` automatically.

The pages build rows with DOM nodes and `textContent`; the few HTML strings that are
assembled (account option lists) escape the interpolated values.

## Permissions

| Permission | Why it is needed |
| --- | --- |
| `proxy` | Read and write the browser proxy configuration |
| `storage` | Persist the state in `chrome.storage.local` |
| `tabs` | Read the active tab's URL to show the current site and its route |
| `webRequest` | Receive `onAuthRequired`; observe main-frame request start/completion/errors for retry counting |
| `webRequestAuthProvider` | Allowed to supply proxy credentials (Chrome/Edge 120+) |
| `http://*/*`, `https://*/*` | Host access required by `webRequest` for proxy auth challenges and for the service-worker warm-up fetch |

`minimum_chrome_version` is `120`. The extension does not request `nativeMessaging`,
`debugger`, `cookies`, `history` or `<all_urls>` web access beyond HTTP(S).

## Installation and updates

Chrome / Edge derive the ID of an unpacked extension from the folder it was loaded from, and
`chrome.storage.local` is keyed by that ID. Loading a new version from a **different**
folder therefore creates a new extension with empty storage — the usual reason accounts,
site bindings and auto rules appear to be lost after an update.

The supported workflow keeps one **stable folder**:

1. First install: `scripts/install.ps1` (Windows) or `scripts/install.sh` (Linux / macOS)
   creates the folder (`%LOCALAPPDATA%\ProxyRouter` or
   `${XDG_DATA_HOME:-$HOME/.local/share}/proxy-router`), downloads the latest release (or
   uses a local zip with `-Source` / `--source`) and verifies its SHA256 against
   `SHA256SUMS.txt`. An offline package must have `SHA256SUMS.txt` next to it; missing
   manifest or missing matching entry fails closed. Load that folder once with **Load
   unpacked**.
2. Later updates: run the same script. It replaces the files inside the same folder and
   tells you to click **Reload** in `chrome://extensions`. The folder path — and therefore
   the extension ID and stored data — does not change.

Do not remove/uninstall the extension when updating: uninstall clears its local storage.
If the extension was previously loaded from another folder, pass that folder to the first
run (`-InstallDir` / `--dir`) so its data is preserved.

Updating from 1.x to 2.0.0 or newer keeps the folder and extension ID, so accounts, bindings and
the old whitelist are migrated once in local storage to schema v3 (see State model).
Backup files and auto-rule text files are **not** migrated: export fresh v2 backups and
auto-list files after updating. Do not downgrade after using schema v3 unless you have a
compatible backup.

Manual update: extract the release zip over the folder that is already loaded and click
Reload. The release assets (`proxy-router-extension-v<version>.zip` and `SHA256SUMS.txt`)
are published at <https://github.com/sorbte/proxy-router/releases>.

The options page also has an in-app check: **Help → Check for updates**. It calls the GitHub
release API only when clicked, compares the latest tag with the running version and shows
the release notes plus an 打开 Release 页面 button when a newer version exists; clicking
the button opens the Release page in a new tab. When the installed version is current it
only says so. Chrome / Edge do not let an unpacked extension replace its own files, so the
update package is downloaded from the Release page and applied with the same stable-folder
scripts (or by extracting it over the loaded folder) and a Reload; stored data is preserved.

## Troubleshooting

| Symptom | Likely cause | Action |
| --- | --- | --- |
| Badge shows `!`, popup reports "代理设置未被本扩展接管" | Another proxy extension or an enterprise policy controls the setting | Disable the conflicting extension or policy; the extension keeps retrying on every wake-up |
| Popup says "还没有配置代理账户" | Fresh install, or all accounts were deleted | Open settings and add an account; the global mode becomes meaningful again |
| Site card is disabled | The active page is not `http(s)` (`chrome://`, `edge://`, extension pages, new tab) | Switch to a normal page; the global mode still works |
| HTTPS proxy fails immediately | The proxy certificate is not trusted by the browser | Use a certificate from a trust chain the browser accepts, or use an HTTP / SOCKS5 account |
| Proxy connection errors after switching | Proxy host/port wrong or the proxy is down | Check the account, then use the exit-IP check to confirm the route |
| Popup keeps showing the old route | A page keeps an already-open connection | Reload the page |
| Proxy auth is rejected (407) | No account matches the challenger host and port, or the credentials are wrong | The extension cancels the challenge, retries the same route three times and then leaves the browser's default error page (HTTP ERROR 407). Fix the account's host, port, username and password, then reload; it does not fall back to direct. A SOCKS5 account cannot answer username/password challenges: use HTTP or HTTPS instead |
| SOCKS5 proxy asks for a username/password or fails authentication | Chromium's SOCKS5 client does not support username/password authentication (no-auth only) | Use a no-auth SOCKS5 proxy, or recreate the proxy as an HTTP / HTTPS account with Basic credentials; SOCKS5 credential fields are intentionally absent and any old credentials are stripped |
| A local / private host unexpectedly goes through the proxy in Auto or Proxy mode | The old local-bypass switch was removed. Auto mode uses the editable direct list for local rules; global Proxy ignores it | In Auto mode add/edit the host or IPv4 CIDR in 自动模式清单 → 直连, or add a direct site binding. In global Proxy add a direct site binding; Direct mode ignores both auto lists |
| An unmatched host goes direct although you expected the proxy | Auto mode's unmatched fallback is Direct by default | In 自动模式清单 choose 未匹配域名 → 代理 · 默认账户, or add a matching proxy rule; the fallback does not apply in global Direct/Proxy modes |
| Importing an old backup is rejected (`format-too-old` or `schema-too-old`) | 2.1.0 accepts only v2 backup envelopes with payload version 3; old backups are not migrated | Import the old backup with the older extension, upgrade to 2.0.0 or newer, then export a fresh v2 backup |
| Importing an old rules `.txt` is rejected | The auto-list file format changed: the v2 header plus `[direct]` / `[proxy]` sections are required; plain/CSV lists are unsupported | Recreate the files in the new format or export a fresh file from 自动模式清单 |
| Newer backup rejected (`format-too-new` / `schema-too-new`) | The file came from a newer extension version | Update Proxy Router first; the extension deliberately refuses unknown newer schemas |
| A proxy login dialog appears on the browser's new-tab page although credentials are configured | Browser-level requests (browser UI and the built-in new-tab page) are not visible to extension `webRequest`; the session auth cache stays cold if the credentials were rejected or the warm-up has not run | Make sure the account has a valid username and password and the new-tab route is the intended authenticated proxy, then reload the extension or restart the browser so the warm-up can run. The extension never adds a direct fallback automatically |
| After a proxy failure the tab shows the browser's default error page (for example HTTP ERROR 407 or ERR_PROXY_CONNECTION_FAILED) instead of the site | Proxy authentication was rejected or the proxy connection failed; the extension retried the same route three times and did not fall back to direct | Check the proxy account and server, then reload the page. Restoring access by going direct is intentionally not automatic |
| Exit-IP check fails | Probe endpoints unreachable through that route, or the network blocks them | Check the proxy and connectivity; failure text lists every attempted endpoint |
| `npm run pack` fails with a version mismatch | `manifest.json` and `package.json` versions differ | Set both to the same version |

## Known limitations

- HTTP / HTTPS proxy authentication is Basic only. Chromium's SOCKS5 client supports only
  the no-authentication method, so SOCKS5 accounts cannot use username/password
  authentication; inherently unauthenticated SOCKS5 credentials are stripped and never
  sent. No NTLM, Digest or Kerberos.
- Proxy authentication failures are retried only on the same route (three times) and then
  leave the browser's default error page; no automatic direct fallback is performed.
  Site-level 401 dialogs are left to the browser. Retry counters live only in the service
  worker's memory.
- Chromium does not expose browser-level requests (for example Edge's built-in new-tab
  page) to extension `webRequest` listeners. The session proxy-auth cache warm-up avoids
  the startup dialog when the configured credentials are accepted, but those requests
  cannot themselves be intercepted or retried by the extension.
- Site rules, auto rules and bindings are host-based (domain, wildcard, IPv4 CIDR or exact
  IPv6). IPv6 CIDR is not supported. Paths, methods and content types are not part of the
  model.
- The unmatched fallback (`auto.unmatched`) is used only in Auto mode. Global Direct and
  Proxy ignore both auto lists. Global Proxy routes loopback and private addresses through
  the proxy unless a direct site binding overrides them; Auto direct behavior for local
  addresses comes from editable direct-list rules.
- Backup import/export is not backward compatible: 2.1.0 only accepts formatVersion 2 and
  payload version 3. Auto-list text import/export likewise only accepts the new `[direct]` /
  `[proxy]` v2 format. Local-storage migration from older versions does not change this.
- Chromium applies PAC per request for new connections; long-lived connections keep their
  original route until closed.
- The exit-IP check needs the public probe services; restricted networks make it fail even
  when the proxy works.
- HTTP / HTTPS proxy credentials are stored in plain text in `chrome.storage.local` and are
  readable by anyone with access to the profile. SOCKS5 accounts store no credentials. They
  are sent only to the configured proxy that issues an authentication challenge, and they
  leave the extension only in a backup file the user exports with credentials enabled. Such
  a file is plain text and should be handled like a password.
- The registrable-domain heuristic used by popup quick-binding relies on a built-in list of
  common public suffixes, not the full Public Suffix List. An unlisted multi-label suffix
  can make a quick-binding broader than intended; bind the exact host in the settings page
  when that matters.
- Incognito windows require the user to enable **Allow in incognito** on the extension
  details page; the extension configures the regular proxy scope, so incognito traffic
  follows that configuration only after the permission is granted.
- The interface supports English and Simplified Chinese only. A browser UI language
  starting with `zh` selects Simplified Chinese (including variants such as `zh-Hant`);
  every other browser UI language falls back to English. The in-app language selector
  controls the popup, options page and toolbar title; the extension name and description
  shown in browser UI are localized through `_locales` according to the browser's UI
  language instead.
- Chrome / Edge only. The extension relies on Chromium's `chrome.proxy`; Firefox's proxy
  model and PAC behavior differ.
- The test proxy server under `server/` is a development aid, not a production service. It
  has no rate limiting and should run behind a source allowlist.
