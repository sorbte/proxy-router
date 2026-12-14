# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.2.0] - 2026-12-14

### Added

- **Configuration backup and restore.** Settings → 备份与恢复 exports every proxy account
  (optionally without the username and password), every site binding, the auto-mode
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
  them the default. Optional username/password per account.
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
- **Proxy authentication.** Basic authentication for HTTP / HTTPS proxies and
  username/password authentication for SOCKS5, answered through
  `chrome.webRequest.onAuthRequired` when the browser reports a proxy challenge.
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
