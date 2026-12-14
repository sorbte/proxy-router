# Security Policy

## Supported versions

| Version | Supported |
| --- | --- |
| 1.2.x | Yes |

## Reporting a vulnerability

Please use GitHub's private vulnerability reporting for this repository:

<https://github.com/sorbte/proxy-router/security/advisories/new>

Do not open a public issue for an undisclosed vulnerability. Include the affected version,
the browser and version, reproduction steps, and the expected impact.

## Scope notes

- **Traffic routing is the security boundary.** A bug that silently sends traffic around
  the intended proxy — a PAC matching error, a binding that is ignored, a saved
  configuration that is overwritten by a stale wake-up — is security-relevant, not
  cosmetic.
- The extension requests `webRequest` and `webRequestAuthProvider` to answer proxy
  authentication challenges. Anything that lets it read, store, modify or transmit page
  content, or that leaks proxy credentials to a page or a third party, is in scope.
- Proxy credentials are stored in plain text in `chrome.storage.local` by design; the
  trade-off is documented. A report is in scope if the credentials can be read outside the
  extension's own origin, if they are synced off the device, or if they are sent to a
  server other than the configured proxy.
- Configuration backups are user-initiated. A backup file is created only when the user
  exports one, and it contains credentials only when the credentials option is enabled. A
  report is in scope if a backup can be created or transmitted without the user asking, or if
  it contains anything beyond the configuration shown in the export preview.
- The exit IP check contacts public IP-echo services and only receives the requesting IP.
  A report is in scope if it sends anything beyond that, or runs without the user asking.
- The test proxy server under `server/` is a real proxy. The installer refuses to run
  without an explicit source allowlist; reports about a deployment that is reachable from
  unintended sources are in scope, and operators should also keep the host firewalled and
  the optional Basic authentication configured.
- Generated PAC scripts are inline and must never load remote code.
- Never paste a real proxy credential, a private hostname or a private IP address you do
  not intend to share into a public issue.
