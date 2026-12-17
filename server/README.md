# proxyd — proxy server for manual testing

A single-file multi-protocol proxy used for manual testing and development of the
extension. Python 3.10+ standard library only; no third-party packages.

| Role | Default port | Protocol | Notes |
| --- | --- | --- | --- |
| origin | 80/tcp | HTTP | `/ip` echoes the source IP, `/healthz` health check, ACME webroot, and an optional Basic-auth HTTP proxy so the extension's credential path can be tested |
| HTTP proxy | 3128/tcp | HTTP proxy | absolute-URI forwarding and CONNECT tunnels |
| HTTPS proxy | 443/tcp | HTTPS proxy | TLS-wrapped HTTP proxy; the certificate must be trusted by the browser |
| SOCKS5 | 1080/tcp | SOCKS5 | TCP CONNECT; optional username/password auth is server-side only and cannot be used by Chromium / the extension (no-auth SOCKS5 only) |

The 80/tcp endpoint is also reachable through the HTTPS proxy as a plain HTTP origin,
which is what the CONNECT-over-TLS tests use.

## Deploy (Debian / Ubuntu)

```bash
scp -r server/ root@<host>:/root/proxyd-deploy
ssh root@<host> "cd /root/proxyd-deploy && DOMAIN=proxy.example.com ALLOW_IPS='203.0.113.10' bash install.sh"
```

Environment variables read by `install.sh`:

| Variable | Required | Meaning |
| --- | --- | --- |
| `DOMAIN` | yes | Hostname that resolves to the server's public IP; used for the HTTPS proxy certificate |
| `ALLOW_IPS` | yes | Space-separated source IPs / CIDRs written to `/opt/proxyd/allow.list`. Set it to `*` to allow every source — only for a throwaway test host |
| `ISSUE_CERT` | no | `1` (default) requests a Let's Encrypt certificate over HTTP-01; `0` keeps the self-signed one |
| `PROXY_AUTH_USER` / `PROXY_AUTH_PASS` | no | When both are set, 80/tcp also acts as an HTTP proxy that requires Basic authentication. Proxy requests need the credentials; `/ip` and `/healthz` do not. Set both or neither |

`install.sh` writes `/opt/proxyd/config.json` (generated with Python's `json` module, so
values may contain quotes, `$` or backticks), installs `proxyd.service`, starts it, and —
with `ISSUE_CERT=1` — requests a certificate and installs a renewal deploy hook that
restarts the service. `python3` is required on the target host.

`proxyd.py` reads these config keys: `allow_file`, `origin` (`listen`, `port`,
`server_name`, `acme_webroot`, optional `proxy_auth`), `http_proxy`, `https_proxy`
(`cert`, `key`), `socks5` (`listen`, `port`, optional `auth`).

## Security

This is a proxy server: anyone who can reach an open port can relay traffic through it.

- `ALLOW_IPS` is required. Keep it restricted to the addresses that need it (loopback and
  private addresses are always allowed). Changes apply to the next connection, no restart
  needed.
- `*` in `allow.list` means **no source filtering**; use it only on a disposable host.
- Do not enable the Basic-auth endpoint without credentials, and do not publish the
  credentials in a repository.
- Restrict the firewall / cloud security group to the ports you actually use, and stop the
  service (`systemctl stop proxyd && systemctl disable proxyd`) when the test host is no
  longer needed.

The extension can be pointed at this server for manual checks (Direct / HTTP / HTTPS /
SOCKS5 no-auth routes, HTTP / HTTPS Basic credentials and site bindings). Deploy it only on a host you control, keep
the source allowlist restricted, and stop the service when it is no longer needed.
