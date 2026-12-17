# Proxy Router

[![CI](https://github.com/sorbte/proxy-router/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/sorbte/proxy-router/actions/workflows/ci.yml)
[![Manifest V3](https://img.shields.io/badge/Manifest-V3-0B1F8C?logo=googlechrome&logoColor=white)](#compatibility)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D20-339933?logo=node.js&logoColor=white)](https://nodejs.org/)

A Chrome / Edge (Manifest V3) extension that routes browser traffic through multiple
HTTP / HTTPS / SOCKS5 proxies, with per-site rules that override the global mode.

- **Three global modes.** Auto, Direct and Proxy. Click the toolbar icon and switch; the
  proxy configuration is applied immediately.
- **English and Simplified Chinese UI.** The popup, settings page and toolbar tooltip are
  available in English and Simplified Chinese. On first use the interface follows the
  browser UI language (`zh*` → Simplified Chinese, any other locale → English); switch it any
  time under **Global & advanced → Interface language**. The preference stays on this
  device and is shared by the popup and settings page.
- **Multiple proxy accounts.** Add any number of HTTP, HTTPS (TLS) or SOCKS5 accounts,
  pick a default, and optionally give HTTP / HTTPS accounts a username and password.
  SOCKS5 accounts are usable with **no authentication only**: Chromium's SOCKS5 client
  does not implement username / password authentication.
- **Per-site bindings.** Bind a site to Direct or to a specific account. A binding always
  wins over the global mode. Quick-binding from the popup targets the registrable domain,
  so sibling subdomains inherit the same route.
- **Auto mode with two rule lists.** Keep a **direct list** and a **proxy list** (proxy
  rules use the default account), plus a selectable fallback for unmatched domains:
  **Direct** (default) or **Proxy**. A more specific rule wins (`login.example.com` direct
  overrides `example.com` proxy); ties go to Direct. Site bindings still win over both.
  Rules accept domains, `*.example.com`, wildcards, IPv4 CIDR and exact IPv6 addresses.
- **Editable local defaults.** `localhost`, `*.local`, `*.internal`, `::1` and the private
  IPv4 ranges start in the direct list as ordinary rules for new states and 1.x migrations
  where local bypass was left on; edit, move or delete them. There is no hidden local
  bypass in PAC or global modes.
- **Exit IP check.** Measure the real egress of the page you are on, through that page's
  actual route, then restore the previous proxy configuration.
- **Toolbar state follows the page.** The action icon, badge and tooltip show the active
  tab's effective route (site binding, Auto rule or unmatched fallback, or global mode),
  not just the global mode.
- **Self-healing configuration.** The service worker re-applies the proxy settings on
  startup, install/update and every wake-up, reads the value back, and reports when another
  extension or an enterprise policy has taken control.
- **Backup and restore.** Export every proxy account, site binding, dual auto list, fallback
  and proxy option into one v2 JSON backup, then import it on another machine (the interface
  language preference stays local and is not part of a backup). It imports only the
  new backup format and data version (older backups are rejected), previews the contents,
  checks the checksum, and keeps a one-click undo of the configuration it replaces.
- **Local-only state.** Accounts, bindings and rules live in `chrome.storage.local`.
  Nothing is synced or uploaded, and there is no telemetry.

English | [中文文档](README.zh.md) · [full manual](docs/DETAIL.md)

## How it works

```mermaid
flowchart LR
  POPUP["popup<br/>mode · current site · exit IP"] -->|messages| SW["service worker<br/>single writer"]
  OPTIONS["options page<br/>accounts · bindings · rules"] -->|messages| SW
  SW <--> STORE[("chrome.storage.local")]
  SW -->|apply · read back| CHROME["chrome.proxy"]
  CHROME -->|no bindings| FIXED["direct or fixed_servers<br/>(proxy mode also proxies loopback)"]
  CHROME -->|bindings or auto| PAC["inline PAC<br/>binding &gt; global mode"]
```

The service worker is the only writer. The popup and the options page never touch the
proxy settings or the stored state directly; they call the message API. That keeps a
single source of truth when both views are open, and lets every write go through one
serial queue — a wake-up `reconcile()` cannot overwrite a binding that the user just saved.

The proxy value itself is minimal:

- no accounts → `direct`;
- no site bindings and not Auto → `direct` or `fixed_servers` for the default account,
  with `<-loopback>` so Proxy mode has no hidden local exception;
- otherwise → an inline `pac_script` that resolves each host: site bindings first, then
  the global mode, then (in Auto) the most specific rule across the direct / proxy lists,
  then the selected unmatched fallback.

## Quick start

```powershell
git clone https://github.com/sorbte/proxy-router.git
cd proxy-router
```

1. Open `chrome://extensions` (Edge: `edge://extensions`) and enable **Developer mode**
   (`开发者模式`).
2. Choose **Load unpacked** (`加载已解压的扩展程序`) and select the `extension/` directory.
3. Pin **Proxy Router** to the toolbar.
4. Click the icon, open **Settings** (`设置`), add your first proxy account, and set the
   global mode.

The extension ships **without any preconfigured proxy server**. A fresh install starts in
Direct mode: the popup shows an empty state and all traffic stays direct until you add an
account. Adding the first account makes it the default and enables Auto and Proxy. In Auto,
the new v3 state starts with the editable local/private entries in the direct list and
unmatched domains set to Direct.

Optional: `npm run pack` builds a loadable copy in
`dist/proxy-router-extension-v<version>/`.

## Updating (keep your settings)

Chrome / Edge do not auto-update unpacked extensions. Proxy Router therefore supports a
**stable-folder update**: install once into a fixed folder, then replace the files in that
folder and click **Reload**. The extension ID and its `chrome.storage.local` data (proxy
accounts, site bindings, auto rule lists) stay the same, so nothing needs to be configured
again. Existing local storage from 1.x is migrated once to the v3 layout; this is separate
from **backup / rules-file import**, which is not backward compatible. To move an existing
1.x configuration to another machine, first import its legacy backup into a 1.x install,
then upgrade that install in place and export a fresh v2 backup from 2.0.0 or newer.

**Windows**

```powershell
# one-time install; then load the printed folder once in chrome://extensions
.\scripts\install.ps1

# later updates: latest GitHub release
.\scripts\install.ps1

# or update from an offline package
.\scripts\install.ps1 -Source .\proxy-router-extension-v2.1.0.zip
```

**Linux / macOS**

```bash
./scripts/install.sh                                                    # latest GitHub release
./scripts/install.sh --source ./proxy-router-extension-v2.1.0.zip       # offline package
```

For an offline package, keep the release's `SHA256SUMS.txt` next to the zip; the scripts
require and verify the matching checksum entry and fail closed when it is missing. The
scripts download the latest release assets (or use the local zip), replace the files in
the stable folder and print the next step. Then open
`chrome://extensions` and click **Reload** on Proxy Router. **Do not remove/uninstall the
extension** — uninstalling clears its local settings.

There is also an in-app check: **Settings → Help → Check for updates**. It queries the
GitHub release API when you click it, compares versions, and shows the release notes plus
an **Open Release page** (`打开 Release 页面`) button when a newer version exists; clicking
that button opens the GitHub Release page in a new tab. When the installed version is
current it only says so.
Chrome / Edge still do not allow an unpacked extension to replace its own files, so
download the update package from the Release page, apply it with the updater script (or
extract the zip over the loaded folder) and click Reload; the extension ID and stored
settings are preserved.

- Windows default folder: `%LOCALAPPDATA%\ProxyRouter`
- Linux / macOS default folder: `${XDG_DATA_HOME:-$HOME/.local/share}/proxy-router`

If you already loaded the extension from another folder, pass that folder on the first run
(`-InstallDir` / `--dir`); the folder path stays unchanged, so the current data is kept.

**Manual update:** replace the files inside the folder you originally loaded (keep the
folder path) and click Reload. Extracting a release zip over the same folder is enough.
Releases and assets: <https://github.com/sorbte/proxy-router/releases>

## Usage

The interface is available in **English** and **Simplified Chinese**. It follows the
browser UI language on first use (`zh*` → Simplified Chinese, other locales → English);
change it at any time under **Global & advanced → Interface language**
(`全局与高级 → 界面语言`). The preference is stored locally and shared by the popup and
settings page. Labels below are quoted from the English UI, with the Chinese label in
parentheses.

### Popup

- **Global mode** (`全局模式`) — Auto / Direct / Proxy (`自动 / 直连 / 代理`) for traffic that
  has no site binding.
- **Current site** (`当前站点绑定`) — the active tab's host. Choose **No binding** /
  **Direct** / **Proxy** (`无绑定 / 直连 / 代理`). Choosing Proxy opens an account selector;
  the first entry is **Use default** (`走默认`, follows the default account), the rest are
  the configured accounts. The quick-binding covers the registrable domain, so a binding
  made on `www.example.com` also applies to `mail.example.com`.
- **Current page route** (`当前页面路由`) — what this page actually uses, including why (site
  binding, auto direct/proxy rule, unmatched fallback or global mode) and which account.
- **Check exit IP** (`检测出口 IP`) — sends the probe through the current page's route
  (Direct or the bound account), reports the egress IP and latency, then restores the
  original configuration.
- **Empty / unsupported states** — a page such as `chrome://settings` cannot be bound; the
  site card says so while the global mode remains usable.

### Options

One page with five views, reachable from the sidebar or the menu bar:

| View | Contents |
| --- | --- |
| Proxy accounts (`代理账户`) | Add / edit / delete accounts (name, scheme, host, port; optional username / password only for HTTP / HTTPS), choose the default account. SOCKS5 hides the credential fields and explains that Chromium supports no-auth SOCKS5 only |
| Site bindings (`站点绑定`) | List and delete bindings, add one manually (domain → Direct or an account) |
| Auto-mode lists (`自动模式清单`) | Unmatched default selector (Direct / Proxy), separate direct and proxy rule lists, per-rule move / delete, bulk add to either list, v2 `.txt` import / export, per-list counts and empty states |
| Global & advanced (`全局与高级`) | Mode cards, PAC preview, note that local rules moved to the auto direct list, restore defaults, interface language selector (Auto / 简体中文 / English) |
| Backup & restore (`备份与恢复`) | Export the whole configuration (optionally without HTTP / HTTPS credentials), v2 / v3-only import with preview and warnings, undo the last import |

Destructive actions ask for confirmation; validation errors, save confirmations and
proxy-application errors are shown inline.

### Backup and restore

`备份与恢复` moves a complete configuration between profiles or machines.

- **Export** writes every account, site binding, both auto lists (including the unmatched
  fallback), the global mode and the remaining proxy options into one UTF-8 **v2** JSON file
  named
  `proxy-router-backup-v<version>-<yyyymmdd-hhmm>.json`. Including the account usernames and
  passwords is on by default for HTTP / HTTPS accounts (SOCKS5 has no credentials to
  export); clear the checkbox to write a credential-free copy. The interface language
  preference is device-local and never written to the backup. The file is plain text, so
  store it like a password.
- **Import** parses the file and shows a preview before anything is written: source version,
  data version, export time, counts, the mode and default account it would restore, the
  checksum state, and one line per warning. It accepts only **formatVersion 2** and
  **payload version 3**; older 1.x backups and newer unknown versions are both rejected with
  a clear reason (update the extension for newer files). A checksum mismatch only warns, and
  unknown or invalid entries are dropped with a warning.
- **Rollback.** The configuration being replaced is saved as a one-slot snapshot before the
  write. `撤销导入` (Undo import) restores it once and then clears it; if the snapshot cannot
  be saved, the import is cancelled so the undo path always exists.

### Rules and matching

| Rule | Matches |
| --- | --- |
| `example.com` | `example.com` and every subdomain |
| `.example.com` | Same as above |
| `*.example.com` | Subdomains only (not the root domain) |
| `*keyword*` | Wildcard match against the whole host |
| `*` | Every host |
| `192.168.0.0/16` | IPv4 CIDR; the prefix length controls specificity |
| `::1` | Exact IPv6 address (compressed and expanded forms are equivalent) |
| `# comment` | Ignored |
| `https://foo.com/path` | The host (`foo.com`) is extracted |

Site bindings are always evaluated first and can select a specific account. In Auto mode,
the most specific matching rule across both lists wins: for example `login.example.com`
direct beats `example.com` proxy, `*.google.com` beats `*`, and a longer IPv4 CIDR prefix
beats a shorter one. If two different rules have equal specificity, Direct wins. The same
normalized rule cannot be in both lists; adding it to the other list moves it. A root
domain rule covers the domain and subdomains. Local and private addresses are direct only
when matched by a direct rule (the editable defaults) or a direct site binding; nothing is
hard-coded in the global Direct/Proxy modes.

Exact IPv6 rules are stored in one canonical compressed spelling, so expanded, compressed
and IPv4-mapped forms of the same address are one rule for conflict detection, merging,
bindings and specificity.

The auto-list text file is a new format: an ASCII header, `# Proxy Router auto rules v2`,
and `[direct]` / `[proxy]` sections, one rule per line. Import merges the file into the
current lists (rules named in the file move to the section written there; other existing
rules stay; the unmatched fallback is unchanged). Old headerless `.txt` lists, `.csv`
imports and any file with the wrong header are rejected; there is no compatibility import.
The header must be the first non-blank line; after it, blank lines and `#` or `//` comment
lines are ignored. Auto-list text files are capped at 1 MB. Bulk add accepts comma- or
newline-separated rules and ignores `#` / `//` comment entries.

Chromium requires PAC data to be pure ASCII, so non-ASCII rules are converted to Punycode
before they are compiled and rules that cannot be converted are dropped instead of breaking
the whole PAC script.

### Proxy authentication failures

Only proxy authentication challenges (`details.isProxy === true`) are handled. A site's own
401 challenge stays with the browser and keeps its native login dialog.

HTTP and HTTPS proxy accounts support Basic authentication. Chromium's SOCKS5 client only
offers the no-authentication method (handshake methods `[0x00]`), so a SOCKS5 account has
no username / password fields, stored credentials are stripped, and no proxy-authentication
challenge is available for it. Use an HTTP / HTTPS account when proxy credentials are
required.

For a proxy challenge the extension answers once per request with the configured
credentials. If no account matches, the scheme is not Basic, or the same request is
challenged again (the credentials were rejected), the request is cancelled instead of
showing the browser's proxy login dialog. The extension then retries the same URL on the
same route up to three times (after 300, 800 and 1500 ms); the original attempt plus the
three retries makes four attempts. It never switches to direct or changes bindings for
this, so a failed proxy request cannot fall back to the real IP.

A main-frame response of HTTP 502, 503 or 504 while the request is routed through a proxy
also counts as a proxy failure.

If all four attempts fail, the extension stops retrying and leaves the browser's default
error page in place (for example HTTP ERROR 407 after the cancelled proxy challenge).
No custom page is shown and there is no retry button; reloading the tab starts a new cycle.
Site-level 401 dialogs are not counted as proxy failures.

### Edge's own new-tab requests and proxy-auth cache warm-up

Chromium does not deliver proxy challenges from browser UI or Edge's built-in new-tab page
to extension `webRequest` listeners. Without extra care those browser-level requests can
therefore show Edge's native proxy login dialog at startup even when a proxy account is
configured.

To avoid that, after applying proxy state the extension service worker sends one `GET`
to `http://proxy-auth-warmup.invalid/` through the proxy, provided that URL's effective
route is a proxy account with a username. That request goes through the normal
`onAuthRequired` flow once, so Chromium caches the proxy credentials for the browser
session. Browser-level requests that follow reuse the cached credentials without a dialog
and without switching to direct. The reserved `.invalid` hostname is not a real site. The
warm-up is skipped for direct routes and accounts without a username; if the proxy rejects
the credentials it fails silently (the warm-up request has no tab and is not retried).

## Security notes

- The extension requests `proxy`, `storage`, `tabs`, `webRequest` and
  `webRequestAuthProvider`, plus `http://*/*` and `https://*/*` host permissions. The
  extension uses `webRequest` to answer proxy authentication challenges (`isProxy`) and to
  observe main-frame request start, completion and errors for the retry counter; it does
  not read or modify page content.
- Accounts, bindings and rules are stored in `chrome.storage.local`, which is not synced.
  HTTP / HTTPS proxy passwords are stored in plain text in that local store; SOCKS5
  accounts never store a username or password. Credentials are sent only to the configured
  proxy that issues an authentication challenge. They leave the extension only in a backup
  file that you export yourself (and only when the credentials option is on); the extension
  never uploads or shares them.
- A backup file that includes credentials contains the proxy passwords in plain text. Treat
  it as a secret, keep it out of shared folders and sync clients you do not control, and
  delete it when it is no longer needed.
- Exit IP checks contact public IP-echo services (ipinfo.io, icanhazip.com, ifconfig.me,
  ip-api.com) and only receive the requesting IP. They run when you press the button.
- The proxy-auth cache warm-up sends one `GET` from the extension service worker to the
  reserved, non-public host `proxy-auth-warmup.invalid` through the configured proxy. It
  adds no account or browsing data and is skipped when the route is direct or has no
  username.
- **Help → Check for updates** contacts `api.github.com` only when you click it; it sends no
  account or browsing data.
- The PAC script is generated inline. No remote code is loaded, in line with MV3.
- The test proxy server in `server/` is for development only. It is a real proxy: the
  installer refuses to run without an explicit source allowlist, and it should never be
  exposed as an open relay.

## Compatibility

- Chrome / Edge **120 or newer** (Manifest V3 plus `webRequestAuthProvider` for proxy
  authentication). Recent Chrome builds ignore the `--load-extension` switch, so load the
  unpacked directory manually in Chrome / Edge.
- No build step and no runtime dependencies: the extension is plain ES modules loaded
  as-is from `extension/`.
- Firefox is not supported: the extension depends on Chromium's `chrome.proxy` behavior.
- The interface is available in English and Simplified Chinese; other browser UI languages
  fall back to English. Chinese variants (including `zh-Hant`) currently select Simplified
  Chinese.

## Layout

```text
proxy-router/
├── extension/               # the loadable extension
│   ├── manifest.json
│   ├── icons/               # 16/32/48/128 px
│   ├── _locales/            # localized extension name and description (en, zh_CN)
│   └── src/
│       ├── background.js    # service worker: state machine, proxy application, message API
│       ├── lib/             # pure modules: PAC, routing, state, backup, serial queue, formatting
│       ├── popup/           # toolbar popup
│       ├── options/         # settings page (five views)
│       └── shared/          # i18n runtime/dictionaries, design tokens and component styles
├── server/                  # optional proxy server for manual testing (Python standard library)
├── scripts/                 # installer/update scripts, syntax check, icon generator, packaging
├── docs/                    # full manual
├── .github/workflows/       # CI
├── package.json
├── .gitignore · .gitattributes
├── README.md · README.zh.md
├── CHANGELOG.md · CONTRIBUTING.md · SECURITY.md
└── LICENSE
```

## Development

```powershell
node --version   # >= 20
npm run check    # syntax-check every JavaScript file under extension/ and scripts/
npm run pack     # build dist/proxy-router-extension-v<version>/
```

`scripts/pack.mjs` refuses to build when `manifest.json` and `package.json` versions
differ, and prints every file in the result. `scripts/check.mjs` is the cheap syntax gate
used by CI; CI also syntax-checks the Python server, the shell installer and the built
directory.

## Limitations

- HTTP / HTTPS proxy authentication supports **Basic** only. Chromium / Edge's SOCKS5 client
  does not support username / password authentication, so SOCKS5 accounts are no-auth only
  (and no credentials are stored for them). NTLM, Digest and Kerberos are not implemented.
- IPv4 CIDR is supported in rules; IPv6 rules match exact addresses only (no IPv6 CIDR).
- The unmatched fallback applies to Auto mode only. Global Direct / Proxy modes ignore the
  auto lists, and global Proxy proxies loopback too unless a direct site binding exists.
- A proxy authentication failure is retried only on the same route (three times) and then
  leaves the browser's default error page. The extension never switches to direct
  automatically. Site-level 401 dialogs are left to the browser.
- Chromium does not expose proxy challenges from browser-level requests (for example Edge's
  built-in new-tab page) to extension `webRequest` handlers. The session auth-cache warm-up
  avoids that prompt when the configured credentials are accepted, but those requests
  themselves cannot be intercepted or retried by the extension.
- Site rules are host-based (domain, wildcard, IPv4 CIDR or exact IPv6); paths and query
  strings are ignored.
- A change applies to new connections. Connections a page already holds open keep their
  old route until they are closed.
- Exit IP checks need outbound access to the public probe services; networks that block
  them report a failed check.
- Credentials are stored locally in plain text (see security notes). They are written into a
  backup file only when you export one with the credentials option enabled.
- The registrable-domain heuristic for popup quick-binding uses a built-in list of common
  public suffixes, not the full Public Suffix List. A domain under an unlisted multi-label
  suffix may be bound more broadly than intended; use the settings page to bind an exact
  host when that matters.
- Incognito windows need **Allow in incognito** enabled on the extension details page; the
  extension configures the regular proxy scope, and incognito traffic follows the same proxy
  configuration only after that permission is granted.

## License

MIT — see [LICENSE](LICENSE). Changes are recorded in [CHANGELOG.md](CHANGELOG.md);
security reports follow [SECURITY.md](SECURITY.md); contributions follow
[CONTRIBUTING.md](CONTRIBUTING.md).
