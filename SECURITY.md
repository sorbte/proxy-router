# Security Policy

## Supported versions

| Version | Supported |
| --- | --- |
| 2.1.x and 2.0.x | Yes |
| 1.2.x and earlier | No |

## Reporting a vulnerability

Please use GitHub's private vulnerability reporting for this repository:

<https://github.com/sorbte/proxy-router/security/advisories/new>

Do not open a public issue for an undisclosed vulnerability. Include the affected version,
the browser and version, reproduction steps, and the expected impact.

## Scope notes

- **Traffic routing is the security boundary.** A bug that silently sends traffic around
  the intended proxy — a PAC matching error, a binding that is ignored, a saved
  configuration that is overwritten by a stale wake-up — is security-relevant, not
  cosmetic. Global Proxy must not silently bypass loopback or private addresses, and Auto
  / Direct exceptions must come only from the visible site bindings or the editable direct
  list and unmatched fallback.
- The extension requests `webRequest` and `webRequestAuthProvider` to answer proxy
  authentication challenges and to observe main-frame request start/completion/errors for
  same-route retries. Anything that lets it read, store, modify or transmit page content,
  or that leaks proxy credentials to a page or a third party, is in scope.
- To fill Chromium's session proxy-auth cache for browser-level requests, the service
  worker sends one `GET` to the reserved, non-public host `proxy-auth-warmup.invalid`
  through the configured proxy when the effective route uses an account with a username.
  It carries no browsing or account data. A report is in scope if this request bypasses
  the configured proxy, reaches an unintended host with credentials, or is sent for a
  direct route or an account without a username.
- HTTP / HTTPS proxy credentials are stored in plain text in `chrome.storage.local` by
  design; the trade-off is documented. SOCKS5 accounts must never store, display, export
  or send credentials (Chromium supports no-auth SOCKS5 only). A report is in scope if any
  credentials can be read outside the extension's own origin, if they are synced off the
  device, if SOCKS5 credentials persist or leave the extension, or if they are sent to a
  server other than the configured proxy.
- The interface language preference is local-only: `proxyRouterLocale` in the extension
  pages' `localStorage` and `proxyRouterUiLocale` in `chrome.storage.local` for localized
  toolbar titles. It is not included in proxy state, backups or any network request.
- Configuration backups are user-initiated. A backup file is created only when the user
  exports one, and it contains credentials only for HTTP / HTTPS accounts and only when the
  credentials option is enabled. Import accepts only v2 envelopes with payload version 3
  and rejects older or newer formats fail-closed; legacy backups and rules files are never
  migrated on import. A report is in scope if a backup can be created or transmitted
  without the user asking, if an old/crafted structural payload is silently migrated or
  imported, or if a file contains anything beyond the configuration shown in the export
  preview.
- The exit IP check contacts public IP-echo services and only receives the requesting IP.
  A report is in scope if it sends anything beyond that, or runs without the user asking.
- The test proxy server under `server/` is a real proxy. The installer refuses to run
  without an explicit source allowlist; reports about a deployment that is reachable from
  unintended sources are in scope, and operators should also keep the host firewalled and
  the optional Basic authentication configured.
- Generated PAC scripts are inline and must never load remote code.
- Never paste a real proxy credential, a private hostname or a private IP address you do
  not intend to share into a public issue.
