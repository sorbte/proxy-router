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
- [Proxy authentication](#proxy-authentication)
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
| Service worker | `extension/src/background.js` | Owns the state, applies `chrome.proxy`, answers the message API, registers the auth listener, reconciles on wake-up |
| PAC and matching | `extension/src/lib/pac.js` | Pure functions: rule normalization, host matching, binding sorting, PAC generation, proxy validation |
| Routing | `extension/src/lib/route.js` | Pure function: resolves the effective route for a host and renders it as text |
| Proxy authentication | `extension/src/lib/auth.js` | Pure function: picks the account for a proxy 407 challenge, including challenges without a `challenger` |
| State | `extension/src/lib/state.js` | Defaults, normalization, migration, `chrome.storage.local` load/save |
| Backup | `extension/src/lib/backup.js` | Backup envelope, export payload, import parsing, format/schema/version checks, checksum |
| Serial queue | `extension/src/lib/serial.js` | Orders asynchronous work; keeps a cold-start reconcile behind a user action or vice versa |
| Formatting | `extension/src/lib/format.js` | UI strings for modes, accounts and protocols |
| Constants | `extension/src/lib/constants.js` | Modes, protocols, exit-IP probe endpoints |
| Popup | `extension/src/popup/` | Mode switch, current-site binding, current-page route, exit-IP check |
| Options | `extension/src/options/` | Accounts, site bindings, auto-mode allowlist, global/advanced |
| Shared styles | `extension/src/shared/` | Design tokens and the common component layer |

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

## Message API

All calls return a promise. Most resolve to `{ ok: true, state, ... }` or
`{ ok: false, error, state? }`; `TEST_EXIT` resolves to the check result instead of a state.
In the event of an unexpected exception the listener answers `{ ok: false, error }`; the UI
shows it in its error banner or toast.

| Type | Payload | Effect |
| --- | --- | --- |
| `GET_STATE` | — | Returns the normalized state plus diagnostics (`levelOfControl`, `needsPac`, binding and auth counts, current proxy value, PAC script and size when applicable) |
| `SET_MODE` | `{ mode }` | Global mode; rejected for Auto/Proxy when no account exists |
| `SET_ACCOUNT` | `{ account: { id?, name, scheme, host, port, username?, password? } }` | Creates or updates an account; the new id is returned as `accountId`; the first account becomes the default |
| `DELETE_ACCOUNT` | `{ accountId }` | Removes an account; its bindings fall back to the default account; deleting the last account resets the mode to `direct` |
| `SET_DEFAULT_ACCOUNT` | `{ accountId }` | Changes the default account |
| `SET_WHITELIST` | `{ whitelist: string[] }` | Replaces the auto-mode allowlist |
| `SET_BINDING` | `{ pattern, action: 'direct' \| 'proxy' \| 'none', accountId? }` | Adds, updates or removes (action `none`) one site binding |
| `DELETE_BINDING` | `{ pattern }` | Shorthand for `SET_BINDING` with action `none` |
| `SET_AUTO_OPTIONS` | `{ auto: { bypassLocal?: boolean } }` | Merges auto-mode options |
| `RESET_STATE` | — | Restores the default state (Direct, no accounts, no bindings, no rules) |
| `TEST_EXIT` | `{ host? }` | Runs an exit-IP check; with a host, through that page's route |
| `CHECK_UPDATE` | — | Queries the latest GitHub Release and returns `{ current, latest, hasUpdate, releaseUrl, notes }`; the UI shows the notes and opens the Release page when a newer version exists |
| `EXPORT_BACKUP` | `{ includeCredentials? }` | Builds a backup of the current configuration and returns `{ filename, text, counts, createdAt }`; the settings page writes the text to a file it downloads |
| `IMPORT_BACKUP` | `{ text }` | Re-runs the compatibility checks, stores a rollback snapshot, then replaces the configuration; returns `{ state, applied, warnings, counts, error?, code? }`. `applied: false` means the state was imported but `chrome.proxy` could not be applied |
| `GET_BACKUP_SNAPSHOT` | — | Returns the metadata of the one-slot rollback snapshot (`createdAt`, `extensionVersion`, `counts`, `mode`, `defaultAccountName`) or `null` |
| `RESTORE_BACKUP_SNAPSHOT` | — | Applies the rollback snapshot and clears it; returns `{ state, applied, counts }` |

`SET_MODE`, `SET_ACCOUNT`, `DELETE_ACCOUNT`, `SET_DEFAULT_ACCOUNT`, `SET_WHITELIST`,
`SET_BINDING`, `SET_AUTO_OPTIONS`, `RESET_STATE`, `IMPORT_BACKUP` and
`RESTORE_BACKUP_SNAPSHOT` are serialized through the queue, and so is `TEST_EXIT` when it
targets a site; a global probe (no host), `GET_STATE`, `EXPORT_BACKUP` and
`GET_BACKUP_SNAPSHOT` run directly. `GET_STATE` waits for the startup reconcile.

## Routing model

For every request the PAC resolves a directive in this order:

1. **Local / private hosts** → `DIRECT` when the bypass switch is on (the default). This
   covers `localhost`, `*.localhost`, `*.local`, `*.internal`, loopback, `10/8`, `172.16/12`,
   `192.168/16`, `169.254/16`, `0/8` and IPv6 loopback. In `fixed_servers` mode the same
   ranges are expressed through Chrome's native `bypassList`; turning the switch off adds
   `<-loopback>` so the loopback exemption is removed and those hosts are proxied too.
2. **Site bindings**, sorted by specificity: more non-wildcard labels first, then the total
   characters of those labels, then a non-wildcard pattern before a wildcard one, and glob
   patterns by their literal characters (`*keyword*` beats `*`). First match wins.
   `mail.example.com` therefore beats `example.com`, which beats `*.example.com` (a
   root-domain binding covers the domain and its subdomains, so it is preferred over a
   subdomain-only wildcard). A binding resolves to `DIRECT` or to a `PROXY` / `HTTPS` /
   `SOCKS5` directive for an account.
3. **Global mode**:
   - `direct` → `DIRECT`;
   - `proxy` → the default account;
   - `auto` → the default account if the host matches the allowlist, otherwise `DIRECT`.
4. Nothing matched → `DIRECT`.

Bindings are matched against the request host only:

| Rule | Matches |
| --- | --- |
| `example.com` | `example.com` and every subdomain |
| `.example.com` | Same as `example.com` |
| `*.example.com` | Subdomains only |
| `*keyword*` | Wildcard match on the whole host |
| `*` | Every host |
| `# comment` | Ignored (line starting with `#` or `//`) |
| `https://foo.com/path` | Host extracted as `foo.com` |

Quick-binding from the popup uses `bindingPatternForHost()`, which returns the registrable
domain (`eTLD+1`): `a.b.example.com` → `example.com`, `shop.example.co.uk` →
`example.co.uk`, `user.github.io` → `user.github.io` (the suffix table knows the common
two-label public suffixes and hosted suffixes). IPs, `localhost` and single-label hosts are
returned unchanged. A binding on `example.com` therefore covers all of its subdomains, which
is usually the intent when a site spreads its assets across sibling subdomains.

Auto-mode rules are normalized too: lowercase, scheme/path/port stripped, leading and
trailing dots stripped, de-duplicated. Non-ASCII rules are converted to Punycode; if they
cannot be converted (for example a wildcard containing non-ASCII characters) the rule is
dropped instead of emitting non-ASCII PAC data.

When no proxy account exists, `resolveRoute()` reports a direct route with reason
`no-account`, so the popup never claims that traffic is proxied when it is not.

## State model

One key in `chrome.storage.local`: `proxyRouterState`. Schema version 2:

```json
{
  "version": 2,
  "mode": "direct",
  "accounts": [],
  "defaultAccountId": "",
  "whitelist": [],
  "bindings": [],
  "auto": { "bypassLocal": true },
  "updatedAt": 0,
  "lastError": null
}
```

An account:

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

A binding:

```json
{ "pattern": "example.com", "action": "proxy", "accountId": "account-1" }
```

`accountId: "default"` means "whichever account is default"; it follows later default
changes.

Normalization on every read and write:

- unknown modes fall back to the stored/default mode; the allowed set is `auto`, `direct`,
  `proxy`;
- accounts with an unknown scheme, empty/invalid host or a port outside `1-65535` are
  dropped; `id` and `name` are filled in, ids are de-duplicated, names are capped at 40 and
  credentials at 128 / 256 characters;
- `username` present means the account participates in proxy authentication; a password
  without a username is discarded;
- the default account id is kept only if it still exists, otherwise the first account is
  used, otherwise it is an empty string;
- when no account survives normalization the mode collapses to `direct`, because Auto and
  Proxy have no usable route without an account;
- allowlist rules are normalized and de-duplicated;
- bindings are normalized, de-duplicated per pattern (last one wins), filtered to valid
  actions and existing accounts (or `default`), then sorted by specificity;
- `updatedAt` accepts only positive numbers and `lastError.message` is capped.

`version: 2` is the storage schema version and is independent of the extension version.

Migration from the earliest internal schema (`proxy: { scheme, host, port }`, no accounts)
is supported: a valid legacy proxy becomes one account named "默认账户", and the invalid
form is dropped, leaving no accounts.

A second key, `proxyRouterStateBackup`, holds the one-slot rollback snapshot used by the
backup import (see [Backup and restore](#backup-and-restore)). It stores a complete backup
envelope, not a bare state, so restoring it goes through the same validation path as an
imported file.

## Backup and restore

The settings page moves a complete configuration between profiles or machines through one
JSON file. Both directions are message types (`EXPORT_BACKUP`, `IMPORT_BACKUP`,
`GET_BACKUP_SNAPSHOT`, `RESTORE_BACKUP_SNAPSHOT`); the service worker remains the only writer
and applies an imported state through the same `commitDraft()` path as every other change.

The file is UTF-8 JSON with a stable envelope:

```json
{
  "app": "proxy-router",
  "kind": "backup",
  "format": "proxy-router-backup",
  "formatVersion": 1,
  "createdAt": 1765680000000,
  "extensionVersion": "1.2.0",
  "stateVersion": 2,
  "includesCredentials": true,
  "counts": { "accounts": 2, "authAccounts": 1, "bindings": 2, "rules": 2 },
  "checksum": { "algorithm": "sha256", "value": "…" },
  "payload": {
    "version": 2,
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
      }
    ],
    "defaultAccountId": "account-1",
    "whitelist": ["example.com"],
    "bindings": [{ "pattern": "example.com", "action": "proxy", "accountId": "default" }],
    "auto": { "bypassLocal": true }
  }
}
```

`payload` contains exactly the configuration fields of the stored state; the runtime fields
`updatedAt` and `lastError` are never exported and are re-created on import. `checksum` is the
SHA-256 of a canonical JSON serialization of `payload` (object keys sorted, arrays kept in
order), so the same configuration produces the same digest on any machine. Exporting without
credentials drops `username` and `password` from every account and sets
`includesCredentials: false`.

Compatibility checks run before anything is written:

| Check | Rule | Result |
| --- | --- | --- |
| Format | `format === "proxy-router-backup"` | otherwise `not-backup` |
| Format version | integer, at least 1 and not above `BACKUP_FORMAT_VERSION` (1) | newer → `format-too-new`: upgrade the extension first |
| Payload | object carrying `version` | missing or not an object → `missing-payload` / `schema-invalid` |
| Data version | integer, `1 … STATE_VERSION` (2) | newer → `schema-too-new`: upgrade first; older is migrated by `sanitizeState()` |
| Extension version | compared with the running `manifest.json` version | informational only: a newer producer warns because normalization drops unknown fields |
| Checksum | SHA-256 of the canonical payload | a mismatch or a missing checksum warns; the data is still imported after normalization |
| Size | the raw text must stay under 8 MB | `too-large` |

The settings page parses the selected file to show a preview — source version, data version,
export time, counts, the mode and default account it would restore, the checksum state — plus
one warning per anomaly: unrecognized mode, dropped accounts, invalid or merged bindings and
rules, a credential-free backup, an empty backup, older/newer versions. The worker parses the
file again when the import is confirmed; the preview is not trusted as a gate.

Import replaces the entire configuration: global mode, accounts, default account, site
bindings, allowlist and the advanced options. Before writing, the worker stores the current
configuration as a backup envelope under `proxyRouterStateBackup` in `chrome.storage.local`.
If that snapshot cannot be written the import is aborted, so an undo path always exists.
`RESTORE_BACKUP_SNAPSHOT` applies the snapshot once and then removes it; only the most recent
snapshot is kept.

Export and import perform no network requests. A backup exported with credentials contains
the proxy passwords in plain text: the file is written only where the user saves it, the
credentials checkbox can be cleared, and the settings page states that the file is plain
text.

## Applying the proxy configuration

`desiredProxyValue(state)` derives the `chrome.proxy` value:

| State | Value |
| --- | --- |
| no accounts | `{ mode: "direct" }` (Auto/Proxy have no usable route) |
| no bindings and mode `direct` | `{ mode: "direct" }` |
| no bindings and mode `proxy` | `fixed_servers` with the default account and a native bypass list for local/private ranges when the bypass switch is on |
| mode `auto`, or any binding | `pac_script` with the generated PAC |

After `chrome.proxy.settings.set`, the worker reads the value back. If it differs from the
expected value (by PAC `data`, or by `singleProxy` for `fixed_servers`) it sets it once more
and checks again; a second mismatch is reported as an error instead of being ignored. It
then reads `chrome.proxy.settings.get({ incognito: false })` and requires
`levelOfControl === "controlled_by_this_extension"`. Other extensions or an enterprise
policy leave the settings controllable-but-not-controlled; that becomes a visible error
instead of a silent no-op.

Every commit stores `lastError` (message, timestamp, mode) when application or verification
fails, and lets both UI pages refresh from `chrome.storage.onChanged`. The options page also
renders the `levelOfControl` text and reports the same error in a banner.

The toolbar state follows the **active tab's effective route**, not the global mode. The
action icon (auto / direct / proxy variants), badge (`A` / `D` / `P`, or `!` on failure) and
tooltip are recomputed when the state changes, when the active tab changes, and when a tab
finishes navigating. A site bound to Direct under a global Proxy mode shows the direct
icon/badge; a page that cannot be bound (`chrome://`, extension pages) falls back to the
global mode. These values are per tab, so two tabs with different bindings show different
toolbar states.

`reconcile()` runs on `onInstalled`, `onStartup` and on every service-worker start. It reads
the stored state (creating defaults when absent), applies it, refreshes the per-tab toolbar
state and caches it. Because MV3 service workers are recycled, this is what makes the
configuration self-healing after the worker is suspended.

All work — startup reconcile and user writes — goes through the serial queue. Without it, a
cold-start reconcile could read the old state and write the old PAC after a user saved a new
binding. The queue guarantees ordering, and the read-back verification catches the
remaining edge cases.

## PAC internals

`buildPacScript(config)` produces a self-contained script; nothing is fetched at runtime.

```js
var GLOBAL_MODE = "auto";          // auto | direct | proxy
var DEFAULT_DIRECTIVE = "PROXY proxy.example.com:3128";
var BINDINGS = [                   // pre-sorted, most specific first
  { t: "suffix", p: "mail.example.com", d: "HTTPS mail.example.com:443" },
  { t: "glob", p: "*.cdn.example", d: "DIRECT" }
];
var MATCH_ALL = false;             // allowlist contains "*"
var SUFFIX_RULES = ["example.com"];
var GLOB_RULES = ["*office*"];
var BYPASS_LOCAL = true;

function FindProxyForURL(url, host) {
  // lowercase host, strip IPv6 brackets and a trailing dot
  // local/private → DIRECT when BYPASS_LOCAL
  // binding match → its directive
  // global mode: direct / proxy / allowlist → DEFAULT_DIRECTIVE
  // otherwise DIRECT
}
```

Details:

- `PROXY` / `HTTPS` / `SOCKS5` map to `http` / `https` / `socks5` accounts; IPv6 account
  hosts are bracketed (`PROXY [::1]:8080`).
- Bindings and allowlist rules are compiled once; glob patterns are matched with a small
  `*` matcher rather than `shExpMatch`, so the behavior stays predictable across engines.
- Allowlist rules are split into suffix rules and wildcard rules for a fast path.
- The whole script is guaranteed to be pure ASCII: Chromium rejects PAC data containing
  non-ASCII characters, which would take proxy control away from the extension.
- A `try/catch` around the body returns `DIRECT` on any unexpected error; a broken script
  must never break browsing entirely.

## Proxy authentication

The extension registers one `chrome.webRequest.onAuthRequired` listener at top level (it
must exist when the worker is woken by an auth event) with `["asyncBlocking"]` for
`<all_urls>`, which requires the `webRequest` and `webRequestAuthProvider` permissions and
Chrome / Edge 120+.

The handler:

1. Ignores non-proxy challenges (`details.isProxy !== true`), so a site's own 401 is left to
   the browser.
2. Reads the challenger host and port. Chromium can omit them for HTTPS-proxy challenges
   (for example background requests made by the Edge / Chrome new-tab page); when that
   happens the handler uses the account the request is actually routed to, or the only
   credential-bearing account, instead of answering empty.
3. When the challenger is known, only accounts with the same host (and port, when provided)
   are considered; multiple matches prefer the request's actual route and then the default
   account.
4. Answers with `{ authCredentials: { username, password } }`; otherwise it answers `{}` and
   the browser's default behavior applies. It never answers with credentials for a challenge
   that names a different proxy.

HTTP and HTTPS proxies use Basic authentication; SOCKS5 uses its username/password method.
NTLM, Digest and Kerberos are not implemented. Credentials are only ever sent to the
configured proxy.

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

The interface is Simplified Chinese. Both pages share the same vintage-desktop component
layer and use `aria-checked` / `role="radio"` semantics for the segmented controls.

The settings window fills the viewport at a fixed height. Its main content area scrolls
internally, and long lists (accounts, site bindings, allowlist) are capped and scroll inside
their own box. The popup and the settings page share one hover-revealed overlay scrollbar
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
使用说明 (F1), 检查更新 (GitHub release check with release notes and a link to the Release
page) and 关于 (version and permissions summary).

- **Accounts** — list with the default radio, scheme chip, host:port and auth hint; inline
  editor with validation; empty state. The default account is always one of the configured
  accounts, so a separate "no default" warning would be unreachable and is not rendered.
- **Site bindings** — list with pattern, action chip, account chip and effective account;
  manual add form (account select disabled for Direct); confirmation on delete.
- **Allowlist** — rule rows with match type, bulk add with live "will add / skip" feedback
  and duplicate detection, `.txt` / `.csv` import, `.txt` export, per-rule delete with
  confirmation, empty state, export disabled when empty.
- **Global & advanced** — mode cards (Auto/Proxy disabled while no account exists), local
  bypass switch, PAC preview, restore-defaults confirmation.
- **Backup & restore** — export card with the account/binding/rule counts and a
  "include credentials" checkbox; import card with file picker, compatibility preview,
  warnings, and an overwrite confirmation; a snapshot card showing the state saved before
  the last import with a one-shot 撤销导入 action.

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
| `webRequest` | Receive `onAuthRequired` events |
| `webRequestAuthProvider` | Allowed to supply proxy credentials (Chrome/Edge 120+) |
| `http://*/*`, `https://*/*` | Host access required by `webRequest` for proxy auth challenges |

`minimum_chrome_version` is `120`. The extension does not request `nativeMessaging`,
`debugger`, `cookies`, `history` or `<all_urls>` web access beyond HTTP(S).

## Installation and updates

Chrome / Edge derive the ID of an unpacked extension from the folder it was loaded from, and
`chrome.storage.local` is keyed by that ID. Loading a new version from a **different**
folder therefore creates a new extension with empty storage — the usual reason accounts,
site bindings and allowlist entries appear to be lost after an update.

The supported workflow keeps one **stable folder**:

1. First install: `scripts/install.ps1` (Windows) or `scripts/install.sh` (Linux / macOS)
   creates the folder (`%LOCALAPPDATA%\ProxyRouter` or
   `${XDG_DATA_HOME:-$HOME/.local/share}/proxy-router`), downloads the latest release (or
   uses a local zip with `-Source` / `--source`) and verifies its SHA256. Load that folder
   once with **Load unpacked**.
2. Later updates: run the same script. It replaces the files inside the same folder and
   tells you to click **Reload** in `chrome://extensions`. The folder path — and therefore
   the extension ID and stored data — does not change.

Do not remove/uninstall the extension when updating: uninstall clears its local storage.
If the extension was previously loaded from another folder, pass that folder to the first
run (`-InstallDir` / `--dir`) so its data is preserved.

Manual update: extract the release zip over the folder that is already loaded and click
Reload. The release assets (`proxy-router-extension-v<version>.zip` and `SHA256SUMS.txt`)
are published at <https://github.com/sorbte/proxy-router/releases>.

The options page also has an in-app check: **Help → Check for updates**. It calls the GitHub
release API only when clicked, compares the latest tag with the running version and shows
the release notes plus a link to the Release page; when the installed version is current it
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
| Proxy auth is rejected (407) | No account matches the challenger host and port, or the credentials are wrong | Check the account's host, port, username and password; the match is exact |
| A proxy login dialog appears on the browser's new-tab page although credentials are configured | Browser-UI requests can challenge without a `challenger`, or cannot be intercepted by extensions at all | Update to 1.1.2+; if it persists, add a Direct site binding for the browser service domain shown in the dialog (for example `bing.com`, `msn.cn`) |
| Exit-IP check fails | Probe endpoints unreachable through that route, or the network blocks them | Check the proxy and connectivity; failure text lists every attempted endpoint |
| `npm run pack` fails with a version mismatch | `manifest.json` and `package.json` versions differ | Set both to the same version |

## Known limitations

- Basic authentication only for HTTP/HTTPS proxies; SOCKS5 username/password only. No NTLM,
  Digest or Kerberos.
- Site rules are host-based. Paths, methods and content types are not part of the model.
- Chromium applies PAC per request for new connections; long-lived connections keep their
  original route until closed.
- The exit-IP check needs the public probe services; restricted networks make it fail even
  when the proxy works.
- Proxy credentials are stored in plain text in `chrome.storage.local` and are readable by
  anyone with access to the profile. They are sent only to the configured proxy that issues an
  authentication challenge, and they leave the extension only in a backup file the user
  exports with credentials enabled. Such a file is plain text and should be handled like a
  password.
- The registrable-domain heuristic used by popup quick-binding relies on a built-in list of
  common public suffixes, not the full Public Suffix List. An unlisted multi-label suffix
  can make a quick-binding broader than intended; bind the exact host in the settings page
  when that matters.
- Incognito windows require the user to enable **Allow in incognito** on the extension
  details page; the extension configures the regular proxy scope, so incognito traffic
  follows that configuration only after the permission is granted.
- Chrome / Edge only. The extension relies on Chromium's `chrome.proxy`; Firefox's proxy
  model and PAC behavior differ.
- The test proxy server under `server/` is a development aid, not a production service. It
  has no rate limiting and should run behind a source allowlist.
