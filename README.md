# Proxy Router

[![CI](https://github.com/sorbte/proxy-router/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/sorbte/proxy-router/actions/workflows/ci.yml)
[![Manifest V3](https://img.shields.io/badge/Manifest-V3-0B1F8C?logo=googlechrome&logoColor=white)](#compatibility)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D20-339933?logo=node.js&logoColor=white)](https://nodejs.org/)

A Chrome / Edge (Manifest V3) extension that routes browser traffic through multiple
HTTP / HTTPS / SOCKS5 proxies, with per-site rules that override the global mode.

- **Three global modes.** Auto, Direct and Proxy. Click the toolbar icon and switch; the
  proxy configuration is applied immediately.
- **Multiple proxy accounts.** Add any number of HTTP, HTTPS (TLS) or SOCKS5 accounts,
  pick a default, and optionally give each one a username and password.
- **Per-site bindings.** Bind a site to Direct or to a specific account. A binding always
  wins over the global mode. Quick-binding from the popup targets the registrable domain,
  so sibling subdomains inherit the same route.
- **Auto-mode allowlist.** In Auto, listed domains use the default account and everything
  else stays direct. Add rules in bulk, import them from a text file, or export the list.
- **Local traffic stays local.** Loopback and private ranges bypass the proxy in every
  mode unless you turn that off.
- **Exit IP check.** Measure the real egress of the page you are on, through that page's
  actual route, then restore the previous proxy configuration.
- **Toolbar state follows the page.** The action icon, badge and tooltip show the active
  tab's effective route (site binding or global mode), not just the global mode.
- **Self-healing configuration.** The service worker re-applies the proxy settings on
  startup, install/update and every wake-up, reads the value back, and reports when another
  extension or an enterprise policy has taken control.
- **Backup and restore.** Export every account, site binding, allowlist rule and option into
  one JSON file, then import it on another machine. Import checks the backup format, the data
  schema and the producing extension version first, previews the contents, and keeps a
  one-click undo of the configuration it replaces.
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
  CHROME -->|no bindings| FIXED["direct or fixed_servers<br/>with a local bypass list"]
  CHROME -->|bindings or auto| PAC["inline PAC<br/>binding &gt; global mode"]
```

The service worker is the only writer. The popup and the options page never touch the
proxy settings or the stored state directly; they call the message API. That keeps a
single source of truth when both views are open, and lets every write go through one
serial queue — a wake-up `reconcile()` cannot overwrite a binding that the user just saved.

The proxy value itself is minimal:

- no accounts → `direct`;
- no site bindings and not Auto → `direct` or `fixed_servers` for the default account,
  with the local/private ranges in Chrome's native bypass list when the local bypass switch
  is on;
- otherwise → an inline `pac_script` that resolves each host: local bypass first, then site
  bindings, then the global mode, then the Auto allowlist, then Direct.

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
account. Adding the first account makes it the default and enables Auto and Proxy.

Optional: `npm run pack` builds a loadable copy in
`dist/proxy-router-extension-v<version>/`.

## Updating (keep your settings)

Chrome / Edge do not auto-update unpacked extensions. Proxy Router therefore supports a
**stable-folder update**: install once into a fixed folder, then replace the files in that
folder and click **Reload**. The extension ID and its `chrome.storage.local` data (proxy
accounts, site bindings, allowlist) stay the same, so nothing needs to be configured again.

**Windows**

```powershell
# one-time install; then load the printed folder once in chrome://extensions
.\scripts\install.ps1

# later updates: latest GitHub release
.\scripts\install.ps1

# or update from an offline package
.\scripts\install.ps1 -Source .\proxy-router-extension-v1.2.0.zip
```

**Linux / macOS**

```bash
./scripts/install.sh                                                    # latest GitHub release
./scripts/install.sh --source ./proxy-router-extension-v1.2.0.zip       # offline package
```

The scripts download the latest release asset (or use the local zip), verify its SHA256,
replace the files in the stable folder and print the next step. Then open
`chrome://extensions` and click **Reload** on Proxy Router. **Do not remove/uninstall the
extension** — uninstalling clears its local settings.

There is also an in-app check: **Settings → Help → Check for updates**. It queries the
GitHub release API when you click it, compares versions, shows the release notes and opens
the GitHub Release page when a newer version exists; when the installed version is current
it only says so. Chrome / Edge still do not allow an unpacked extension to replace its own
files, so download the update package from the Release page, apply it with the updater
script (or extract the zip over the loaded folder) and click Reload; the extension ID and
stored settings are preserved.

- Windows default folder: `%LOCALAPPDATA%\ProxyRouter`
- Linux / macOS default folder: `${XDG_DATA_HOME:-$HOME/.local/share}/proxy-router`

If you already loaded the extension from another folder, pass that folder on the first run
(`-InstallDir` / `--dir`); the folder path stays unchanged, so the current data is kept.

**Manual update:** replace the files inside the folder you originally loaded (keep the
folder path) and click Reload. Extracting a release zip over the same folder is enough.
Releases and assets: <https://github.com/sorbte/proxy-router/releases>

## Usage

The extension interface is **Simplified Chinese**. Labels below are quoted as they appear
in the UI, with an English gloss.

### Popup

- **Global mode** (`全局模式`) — Auto / Direct / Proxy (`自动 / 直连 / 代理`) for traffic that
  has no site binding.
- **Current site** (`当前站点绑定`) — the active tab's host. Choose **No binding** /
  **Direct** / **Proxy** (`无绑定 / 直连 / 代理`). Choosing Proxy opens an account selector;
  the first entry is **Use default** (`走默认`, follows the default account), the rest are
  the configured accounts. The quick-binding covers the registrable domain, so a binding
  made on `www.example.com` also applies to `mail.example.com`.
- **Current page route** (`当前页面路由`) — what this page actually uses, including why (site
  binding, allowlist hit, global mode) and which account.
- **Check exit IP** (`检测出口 IP`) — sends the probe through the current page's route
  (Direct or the bound account), reports the egress IP and latency, then restores the
  original configuration.
- **Empty / unsupported states** — a page such as `chrome://settings` cannot be bound; the
  site card says so while the global mode remains usable.

### Options

One page with five views, reachable from the sidebar or the menu bar:

| View | Contents |
| --- | --- |
| Proxy accounts (`代理账户`) | Add / edit / delete accounts (name, scheme, host, port, optional username and password), choose the default account |
| Site bindings (`站点绑定`) | List and delete bindings, add one manually (domain → Direct or an account) |
| Auto-mode allowlist (`自动模式清单`) | Rule list with per-rule delete, bulk add, `.txt` / `.csv` import, `.txt` export, live duplicate counting, empty state |
| Global & advanced (`全局与高级`) | Mode cards, local-network bypass switch, PAC preview, restore defaults |
| Backup & restore (`备份与恢复`) | Export the whole configuration (optionally without credentials), import with version checks and a preview, undo the last import |

Destructive actions ask for confirmation; validation errors, save confirmations and
proxy-application errors are shown inline.

### Backup and restore

`备份与恢复` moves a complete configuration between profiles or machines.

- **Export** writes every account, site binding, allowlist rule, the global mode and the
  advanced options into one UTF-8 JSON file named
  `proxy-router-backup-v<version>-<yyyymmdd-hhmm>.json`. Including the account usernames and
  passwords is on by default, because a migrated authenticated proxy would otherwise stop
  working; clear the checkbox to write a credential-free copy. The file is plain text, so
  store it like a password.
- **Import** parses the file and shows a preview before anything is written: source version,
  data version, export time, counts, the mode and default account it would restore, the
  checksum state, and one line per warning. Import refuses a file whose format or data schema
  is newer than the running extension and asks you to update first; older data is migrated,
  a checksum mismatch only warns, and unknown or invalid entries are dropped with a warning.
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
| `# comment` | Ignored |
| `https://foo.com/path` | The host (`foo.com`) is extracted |

Site bindings are more specific than the global mode, and within bindings a more specific
pattern wins: `mail.example.com` > `example.com` > `*.example.com` > `*`. A root-domain
binding covers both the domain and its subdomains, so it is preferred over a `*.domain`
wildcard that only covers the subdomains. Local and private addresses are bypassed before
bindings are considered while the local bypass switch is on.

Chromium requires PAC data to be pure ASCII, so non-ASCII rules are converted to Punycode
before they are compiled and rules that cannot be converted are dropped instead of breaking
the whole PAC script.

## Security notes

- The extension requests `proxy`, `storage`, `tabs`, `webRequest` and
  `webRequestAuthProvider`, plus `http://*/*` and `https://*/*` host permissions. The
  `webRequest` listener only answers proxy authentication challenges (`isProxy`); it does
  not read or modify page content.
- Accounts, bindings and rules are stored in `chrome.storage.local`, which is not synced.
  Proxy passwords are stored in plain text in that local store. Credentials are sent only to
  the configured proxy that issues an authentication challenge. They leave the extension only
  in a backup file that you export yourself (and only when the credentials option is on); the
  extension never uploads or shares them.
- A backup file that includes credentials contains the proxy passwords in plain text. Treat
  it as a secret, keep it out of shared folders and sync clients you do not control, and
  delete it when it is no longer needed.
- Exit IP checks contact public IP-echo services (ipinfo.io, icanhazip.com, ifconfig.me,
  ip-api.com) and only receive the requesting IP. They run when you press the button.
- **Help → Check for updates** contacts `api.github.com` only when you click it; it sends no
  account or browsing data. This is the only other outbound request the extension makes.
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

## Layout

```text
proxy-router/
├── extension/               # the loadable extension
│   ├── manifest.json
│   ├── icons/               # 16/32/48/128 px
│   └── src/
│       ├── background.js    # service worker: state machine, proxy application, message API
│       ├── lib/             # pure modules: PAC, routing, state, backup, serial queue, formatting
│       ├── popup/           # toolbar popup
│       ├── options/         # settings page (five views)
│       └── shared/          # design tokens and component styles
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

- HTTP / HTTPS proxy authentication supports **Basic** only; SOCKS5 uses username/password.
  NTLM, Digest and Kerberos are not implemented.
- Site rules are domain-based; paths and query strings are ignored.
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
