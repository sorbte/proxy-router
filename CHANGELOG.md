# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.1.0] - 2026-12-17

### Added

- **English and Simplified Chinese interface.** The popup, settings page, confirmations,
  toasts, validation errors, backup / rules feedback and toolbar titles now follow a shared
  interface language. On first use the extension follows the browser UI language (`zh*` →
  Simplified Chinese, every other locale → English).
- **Language selector.** **Global & advanced → Interface language** offers Auto
  (follow browser), 简体中文 and English. The choice is stored locally under
  `proxyRouterLocale` in the extension pages and mirrored by the service worker as
  `proxyRouterUiLocale` for toolbar titles; it is not part of proxy state or backups.
- **Localized manifest metadata.** `_locales/en` and `_locales/zh_CN` localize the
  extension name and description shown by Chrome / Edge.
- **Shared i18n runtime.** `extension/src/shared/i18n.js` with static-markup and runtime
  dictionaries provides `t()`, `localizeText()` and static DOM translation for both UI
  pages; pure library helpers (`format`, `route`, backup and rules parsers) follow the same
  runtime locale while keeping Simplified Chinese as the source / fallback language.

### Changed

- Toolbar painting now updates badge text, badge color, icon and title independently, so a
  failure in one `chrome.action` call cannot skip the localized title or the other updates.
- English copy is available across all five settings views, dialogs, empty states, bulk
  rule editing, backup preview / import / undo, popup states and exit-IP result messages.
- Generated fallback names for new unnamed accounts and legacy default accounts follow the
  active interface language; account names already stored in state are left unchanged as
  user data when the language changes.
- Version 2.1.0. No new permissions or outbound requests; the backup format (v2), data
  schema (v3), local-storage migration and no-auth-only SOCKS5 behavior are unchanged.

## [2.0.0] - 2026-12-17

### Added

- **Auto mode with direct and proxy rule lists.** Auto now keeps two editable lists:
  direct rules return `DIRECT`, proxy rules use the default account, and unmatched hosts
  follow a new selector (`auto.unmatched`, default **Direct**). Site bindings remain the
  highest priority. Across both lists the most specific matching rule wins
  (`login.example.com` direct over `example.com` proxy; longer IPv4 CIDR prefix over a
  shorter one; wildcard `*` as the last resort); equal specificity makes Direct win. A
  normalized rule can live in only one list: adding it to the other moves it.
- **CIDR and IPv6 rule support.** Auto rules, site bindings and the matching helpers accept
  IPv4 CIDR (canonicalized to the network address) and exact IPv6 addresses (compressed,
  expanded, bracketed and IPv4-mapped forms are canonicalized to one compressed spelling so
  they cannot bypass conflict detection or specificity), alongside domains,
  `*.example.com`, `*keyword*` and `*`.
- **Editable local/private defaults.** New states and migrated states where the old local
  bypass was on (the default / absent value) start with `localhost`, `*.local`, `*.internal`,
  `::1` and the private/loopback IPv4 ranges in the direct list; an explicit old
  `bypassLocal: false` keeps the direct list empty, as before. Every entry is ordinary
  user-editable data: edit, move or delete it in the auto rules page.
- **New auto-rules text format (v2).** Auto lists export and import via `.txt` using the
  ASCII header `# Proxy Router auto rules v2` and `[direct]` / `[proxy]` sections. Import
  validates the whole file first, merges rules into the current lists, moves rules named in
  the other section, skips duplicates, and reports added / moved / duplicate counts. Legacy
  plain-text and `.csv` lists are rejected with an explicit message.
- **Dual-list settings UI.** The 自动模式清单 page now shows the unmatched fallback
  selector, side-by-side direct and proxy lists with counts and match-type chips, per-row
  move / delete, batch add to a chosen list with live add / move / duplicate feedback,
  import / export and a format explanation. The global/advanced page shows an auto summary
  and explains that the local bypass moved to the editable list.
- **SOCKS5 no-auth UI.** Selecting SOCKS5 hides the username / password fields and shows a
  notice plus its own action row explaining that Chromium / Edge supports only no-auth
  SOCKS5; switching back to HTTP / HTTPS restores the Basic credential fields. Account
  rows mark SOCKS5 as 仅无认证.
- **Stricter validation and rule-operation safety.** Bindings are validated with the same
  rule grammar as auto rules (invalid `*:*`, malformed CIDR and whitespace inputs are
  rejected instead of being stored or compiled differently from routing). Rule writes are
  serialized and ignored until the initial state has loaded, preventing stale full-list
  writes from clearing or overwriting rules. Exit-IP results preserve the auto rule action
  and unmatched fallback in their route description. The auto-list parser/bulk input
  accepts `#` and `//` comments and caps text files at 1 MB.
- **Proxy-auth cache warm-up for browser-level requests.** Chromium does not deliver
  proxy challenges from browser UI or Edge's built-in new-tab page to `webRequest`
  listeners, so a cold session could still show Edge's native proxy login dialog. After
  applying proxy state, the service worker now sends one `GET` to the reserved host
  `proxy-auth-warmup.invalid` through the proxy when that route has an account with a
  username. Supplying credentials through the normal challenge flow fills Chromium's
  session auth cache for later browser-level requests without switching to direct.
  Direct routes and accounts without a username skip the warm-up.

### Changed

- **Breaking: backup format v2 / state schema v3 with strict import.** Backups now contain
  the `auto` direct/proxy lists and unmatched fallback; counts include direct and proxy
  rule counts. Export/import accepts only `formatVersion: 2` and payload `version: 3`.
  The `app`, `kind` and `format` envelope markers and numeric versions are required;
  `accounts` / `bindings` arrays and `auto.unmatched` / `direct` / `proxy` must have the
  v3 types. A v3 payload containing legacy `proxy`, `whitelist` or `auto.bypassLocal`
  fields is rejected (`schema-invalid`); imports never run the local-storage migration.
  Old 1.x backups and v1/v2 payloads are rejected (`format-too-old` / `schema-too-old`),
  and unknown newer files report `format-too-new` / `schema-too-new`; there is no
  import-time migration.
- **Local storage schema v3 with one-time migration.** The stored state replaces
  `whitelist` and `auto.bypassLocal` with `auto.unmatched`, `auto.direct` and `auto.proxy`.
  Existing local `chrome.storage.local` state is migrated once: the old whitelist becomes
  the proxy list, old `bypassLocal !== false` seeds the default direct list (an explicit
  `bypassLocal: false` leaves the direct list empty), and unmatched defaults to Direct.
  Backup and rules-file imports deliberately do not use this local migration.
- **Global modes no longer hard-code local/private bypasses.** `isLocalHost`/`bypassLocal`
  special routing was removed from routing and generated PAC. Global Proxy uses
  `fixed_servers` with `bypassList: ["<-loopback>"]`, so loopback and private addresses are
  proxied unless a direct site binding overrides them. Local rules in Auto come solely from
  the editable direct list.
- **Breaking: SOCKS5 is no-auth only.** Chromium's SOCKS5 client only offers the
  no-authentication method, so SOCKS5 accounts no longer store, display or send username /
  password credentials; stale credentials in state or imported backups are stripped, and
  docs/UI no longer claim SOCKS5 authentication. HTTP / HTTPS accounts keep optional Basic
  username / password.
- **Import strictness.** The backup parser and the auto-rules parser reject legacy content
  instead of silently migrating or merging it. Extension version differences remain
  informational warnings; checksum mismatch only warns.
- **Version 2.0.0.** Manifest, package metadata and docs are aligned with the breaking
  dual-list, SOCKS5 no-auth and strict import changes.
- **Installers fail closed on checksums.** The update scripts require a matching
  `SHA256SUMS.txt` entry and refuse to install when the manifest or entry is missing
  (including offline packages, which need `SHA256SUMS.txt` next to the zip).
- **Proxy authentication no longer opens the browser login dialog.** A proxy 407 challenge
  is answered with credentials once per `requestId`; a second challenge for the same
  request (rejected credentials), a missing account or a non-Basic scheme cancels the
  request instead of leaving it to the browser prompt. Site-level 401 challenges are still
  handed to the browser and keep its native login dialog.
- **Same-route retries instead of a proxy login dialog.** A failed proxy request is retried
  on the same route up to three times (300 / 800 / 1500 ms; four attempts including the
  original). Proxy authentication failures, proxy connection errors and HTTP 502/503/504
  received through the proxy all follow this path. After the fourth attempt the extension
  stops and leaves the browser's default error page; no custom page is shown. The extension
  does not switch to direct, change bindings, or otherwise retry with the user's real IP.

### Removed

- Stored `whitelist`, `auto.bypassLocal`, `SET_WHITELIST` and `SET_AUTO_OPTIONS` message
  types, the local bypass checkbox in 全局与高级, and legacy `.csv` / plain rules import.
- SOCKS5 username / password fields, credential storage / export and SOCKS5 proxy-auth
  support claims.

### Security

- SOCKS5 credentials from old storage or crafted backups are discarded; no SOCKS5
  credentials are written to state or sent. Backup export contains credentials only for
  HTTP / HTTPS accounts and only while the include-credentials option is enabled; files
  with credentials remain plain text.

## [1.2.0] - 2026-12-14

### Added

- **Configuration backup and restore.** Settings → 备份与恢复 exports every proxy account
  (HTTP / HTTPS credentials are optional; the SOCKS5 fields exposed in that release were
  non-functional with Chromium's no-auth SOCKS5 client and were removed in 2.0.0), every site binding, the auto-mode
  allowlist, the global mode and the advanced options into a single UTF-8 JSON file, and
  imports it back on another machine. The file records the backup format version, the data
  schema version and the extension version that produced it, and carries a SHA-256 checksum of
  the configuration.
- **Import compatibility checks.** Before anything is written, the importer verifies the
  format marker, the backup format version and the data version. A file from a newer format or
  a newer data schema is refused with an explanation (update the extension first); older data
  is migrated through the normal normalization path; a different extension version is
  reported as a warning; a checksum mismatch, a credential-free backup, dropped invalid
  accounts, merged bindings and rules, or an empty backup each produce a warning instead of a
  silent write. The settings page previews the selected file — source version, data version,
  export time, counts, the mode and default account it would restore, checksum state — before
  the overwrite confirmation.
  *Superseded in 2.0.0:* backup compatibility is strict — legacy backups are rejected and
  only local `chrome.storage.local` state is migrated.
- **Import rollback.** The configuration being replaced is saved as a one-slot snapshot in
  `chrome.storage.local`; 撤销导入 restores it once and then clears it. If the snapshot cannot
  be written, the import is cancelled, so an undo path always exists.
- **Backup entries in the menu bar.** 文件 → 导出配置备份… / 导入配置备份…, and a 备份与恢复
  view in the sidebar and the 视图 menu.

### Changed

- Version 1.2.0.
- Documentation: the README, the manual and the security notes now state that proxy
  credentials are written into a backup file when the user exports one with credentials
  enabled, instead of claiming credentials are never exported.

### Security

- A backup exported with credentials contains the proxy passwords in plain text. The settings
  page says so, the checkbox can produce a credential-free copy, the file is written only
  where the user saves it, and neither direction performs a network request.

## [1.1.2] - 2026-12-12

### Fixed

- **Proxy authentication when the challenge omits `challenger`.** Chromium can omit the
  challenger host or port for HTTPS-proxy 407 challenges (for example background requests
  made by the Edge / Chrome new-tab page). The auth handler used to answer empty in that
  case, so the browser showed its own proxy login dialog even though an account with a
  username and password was configured. It now falls back to the account the request is
  actually routed to, or the only credential-bearing account, and only refuses when a
  challenge names a different proxy (credentials are never sent to an unknown proxy).

## [1.1.1] - 2026-12-12

### Changed

- **Update dialog simplified.** When a newer release exists it shows only “发现新版本 vX”
  (the current/latest comparison row was removed), the release notes in a fixed-height
  160 px area with the shared hover/scroll overlay scrollbar, and an “打开 Release 页面”
  action. When the installed version is current it shows “已是最新版本 vX” with a check
  icon and a plain Close button; the version comparison, notes, hint and Release button are
  hidden.
- The release notes are shown as plain text from the GitHub Release `body`; the area scrolls
  internally and keeps its height fixed.
- The “打开 Release 页面” button is only shown when an update is available.

### Removed

- The in-dialog “下载更新包” button. The update package is downloaded from the GitHub
  Release page instead.

## [1.1.0] - 2026-12-12

### Added

- **In-app update check.** Settings → Help → Check for updates queries the latest GitHub
  Release only when clicked, compares it with the running version, shows the release notes
  and can download the update package in one click. Chrome / Edge still do not allow an
  unpacked extension to replace its own files, so the downloaded package is applied with the
  install/update scripts (or by extracting it over the loaded folder) and a Reload; the
  extension ID and `chrome.storage.local` data are preserved.

### Changed

- Version 1.1.0. The update check is the only additional outbound request, and it runs only
  on the user's click.

## [1.0.1] - 2026-12-11

### Fixed

- **Options page height and scrolling.** The settings window now fills the viewport at a fixed
  height instead of growing with its content, and the main content area scrolls internally.
  Account, site-binding and allowlist lists are capped and scroll within their own box, so a
  long allowlist keeps the add/import/export controls in view and the status bar stays put.
- **Unified scrollbars.** The popup's hover-revealed overlay scrollbar is now shared by the
  popup, the settings content area, the three lists and the PAC preview, so every scrollable
  surface on both pages behaves and looks the same.
- The PAC preview height now follows the window height (`clamp`) instead of a fixed 176 px.
- **Toolbar icon follows the current tab.** The action icon, badge (`A` / `D` / `P`), tooltip
  and the popup's title badge now reflect the active tab's effective route — site binding
  first, global mode only when the page cannot be bound — instead of always showing the
  global mode. A site bound to Proxy under a global Direct mode now shows the proxy icon and
  badge. Mode-specific icon variants (auto / direct / proxy) were added.

### Changed

- The icon generator is now a dependency-free Node script (`scripts/make_icons.mjs`,
  `npm run icons`) instead of the previous Pillow-based Python script.

### Added

- **Stable-folder updates.** `scripts/install.ps1` (Windows) and `scripts/install.sh`
  (Linux / macOS) install the extension into a fixed folder and update it later from the
  latest GitHub release or from an offline package, verifying SHA256. Files are replaced in
  place, so the extension ID and `chrome.storage.local` data survive the update; only a
  Reload in `chrome://extensions` is needed. The README and manual document the workflow,
  including how to point the first run at an existing install folder to keep its data.

## [1.0.0] - 2026-12-11

First public release. Versioning restarts at 1.0.0 for the open-source repository; the
earlier internal development builds are not published.

### Added

- **Global three-state switch.** Auto, Direct and Proxy, applied immediately through
  `chrome.proxy` from the popup.
- **Multiple proxy accounts.** Any number of HTTP, HTTPS (TLS) and SOCKS5 accounts, one of
  them the default. Optional username/password for HTTP / HTTPS accounts. (SOCKS5 credential
  fields in that release did not work with Chromium's no-auth-only SOCKS5 client and were
  removed in 2.0.0.)
- **Per-site bindings.** A domain can be bound to Direct or to a specific account; a
  binding overrides the global mode. Quick-binding in the popup binds the registrable
  domain (with a built-in table of common public suffixes), so sibling subdomains inherit
  the route.
- **Auto-mode allowlist.** Rules for domains that should use the default account while
  everything else stays direct, with bulk add, `.txt` / `.csv` import, `.txt` export,
  duplicate detection and an empty state.
- **Local/private bypass in every mode.** Auto and bound routes honour it in the PAC script;
  Proxy mode carries an equivalent list in Chrome's native `fixed_servers` bypass list.
- **Zero-account guards.** A fresh install and any state without accounts fall back to
  Direct; Auto/Proxy mode and Proxy bindings are refused until an account exists, and
  deleting the last account resets the mode to Direct.
- **Current-page route and exit IP check.** The popup explains the page's effective route
  and can measure its real egress by temporarily routing the probe through the same route,
  then restoring the previous configuration.
- **Proxy authentication.** Basic authentication for HTTP / HTTPS proxies, answered through
  `chrome.webRequest.onAuthRequired` when the browser reports a proxy challenge. (SOCKS5
  authentication was listed here originally but Chromium does not support it; see 2.0.0.)
- **Self-healing configuration.** The service worker re-applies the proxy settings on
  install/update, browser startup and every wake-up, reads the value back, retries once,
  checks `levelOfControl`, and surfaces failures in the popup and options page.
- **Race-free writes.** A serial queue plus read-back verification keeps a cold-start
  reconcile from overwriting a binding that was just saved.
- **Options page.** A single page with four views (accounts, site bindings, allowlist,
  global/advanced), including a PAC preview and restore-defaults.
- **Test proxy server.** A single-file Python server for HTTP / HTTPS / SOCKS5, plus an
  origin `/ip` endpoint, ACME webroot and optional Basic-auth proxy.
- **CI.** A GitHub Actions job that syntax-checks the JavaScript, Python and shell sources,
  builds the extension and verifies the packaged output.
- **Documentation.** English and Chinese READMEs, a full manual, contributing and security
  policies, and the MIT license.

### Changed

- A fresh install ships **no proxy account** and starts in Direct mode. Proxy accounts are
  added by the user; nothing is preconfigured, and no server address is hard-coded.
- Exit IP checks use public IP-echo services only; the bundled test endpoint was removed.
- Version reset to **1.0.0** for the public repository.

### Security

- State, including proxy credentials, stays in `chrome.storage.local`; nothing is synced,
  uploaded or collected. Credentials are only sent to the configured proxy that issues an
  authentication challenge. The only other outbound requests are the user-triggered exit IP
  probes.
- The `webRequest` listener answers proxy challenges only and never reads page content.
- Proxy configuration is generated inline as a PAC script; there is no remote code.
