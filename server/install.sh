#!/usr/bin/env bash
# proxyd 安装脚本（Debian/Ubuntu，root 运行）。
#
# 用法：
#   DOMAIN=proxy.example.com ALLOW_IPS="203.0.113.10" ./install.sh
#
# 环境变量：
#   DOMAIN          必填。HTTPS 代理使用的域名，需要解析到本机公网 IP（用于签发证书）。
#   ALLOW_IPS       必填。允许使用代理的来源 IP / CIDR（空格分隔）；显式写 '*' 表示允许所有来源，
#                   仅建议用于一次性测试机。
#   ISSUE_CERT      是否用 Let's Encrypt 申请证书（默认 1；0 表示只用自签名证书）。
#   PROXY_AUTH_USER 可选。80 端口 Basic 认证代理的用户名，必须与 PROXY_AUTH_PASS 同时设置。
#   PROXY_AUTH_PASS 可选。80 端口 Basic 认证代理的密码。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DOMAIN="${DOMAIN:-}"
ALLOW_IPS="${ALLOW_IPS:-}"
ISSUE_CERT="${ISSUE_CERT:-1}"
PROXY_AUTH_USER="${PROXY_AUTH_USER:-}"
PROXY_AUTH_PASS="${PROXY_AUTH_PASS:-}"
ACME_WEBROOT="/var/www/acme"
INSTALL_DIR="/opt/proxyd"
TLS_DIR="$INSTALL_DIR/tls"

if [[ "$(id -u)" != "0" ]]; then
  echo "请用 root 运行" >&2
  exit 1
fi

if [[ -z "$DOMAIN" ]]; then
  echo "请设置 DOMAIN，例如：DOMAIN=proxy.example.com ALLOW_IPS='203.0.113.10' $0" >&2
  exit 1
fi

if [[ -z "$ALLOW_IPS" ]]; then
  echo "请设置 ALLOW_IPS（允许使用代理的来源 IP / CIDR，空格分隔）；" >&2
  echo "显式写 ALLOW_IPS='*' 才会允许所有来源，仅建议用于一次性测试机。" >&2
  exit 1
fi

if ! command -v python3 >/dev/null 2>&1; then
  echo "需要 python3 来生成配置文件，请先安装（Debian/Ubuntu：apt-get install -y python3）。" >&2
  exit 1
fi

if [[ -n "$PROXY_AUTH_USER" && -z "$PROXY_AUTH_PASS" ]] || [[ -z "$PROXY_AUTH_USER" && -n "$PROXY_AUTH_PASS" ]]; then
  echo "PROXY_AUTH_USER 与 PROXY_AUTH_PASS 必须同时设置（或都不设置）。" >&2
  exit 1
fi

echo "==> 创建目录"
install -d -m 755 "$INSTALL_DIR" "$TLS_DIR" "$ACME_WEBROOT/.well-known/acme-challenge"
install -m 755 "$SCRIPT_DIR/proxyd.py" "$INSTALL_DIR/proxyd.py"

echo "==> 写入来源 IP 白名单"
{
  echo "# 允许使用代理的来源 IP / CIDR；修改后即时生效，无需重启"
  echo "# * 表示允许所有来源（仅建议用于一次性测试机）"
  read -r -a allow_list <<< "$ALLOW_IPS"
  for ip in "${allow_list[@]}"; do echo "$ip"; done
} > "$INSTALL_DIR/allow.list"
chmod 644 "$INSTALL_DIR/allow.list"

echo "==> 生成自签名证书（Let's Encrypt 申请成功后会被覆盖）"
if [[ ! -s "$TLS_DIR/server.crt" || ! -s "$TLS_DIR/server.key" ]]; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 825 \
    -keyout "$TLS_DIR/server.key" -out "$TLS_DIR/server.crt" \
    -subj "/CN=$DOMAIN" -addext "subjectAltName=DNS:$DOMAIN" >/dev/null 2>&1
  chmod 600 "$TLS_DIR/server.key"
fi

echo "==> 写入配置 $INSTALL_DIR/config.json"
# 用 Python 生成 JSON：DOMAIN 或密码里的引号、反斜杠、$、反引号都不会破坏配置文件。
PROXYD_INSTALL_DIR="$INSTALL_DIR" \
PROXYD_TLS_DIR="$TLS_DIR" \
PROXYD_ACME_WEBROOT="$ACME_WEBROOT" \
PROXYD_DOMAIN="$DOMAIN" \
PROXYD_AUTH_USER="$PROXY_AUTH_USER" \
PROXYD_AUTH_PASS="$PROXY_AUTH_PASS" \
python3 - <<'PY'
import json
import os

origin = {
    "listen": "0.0.0.0",
    "port": 80,
    "server_name": os.environ["PROXYD_DOMAIN"],
    "acme_webroot": os.environ["PROXYD_ACME_WEBROOT"],
}
user = os.environ.get("PROXYD_AUTH_USER", "")
password = os.environ.get("PROXYD_AUTH_PASS", "")
if user and password:
    origin["proxy_auth"] = {"username": user, "password": password}

config = {
    "allow_file": os.path.join(os.environ["PROXYD_INSTALL_DIR"], "allow.list"),
    "origin": origin,
    "http_proxy": {"listen": "0.0.0.0", "port": 3128},
    "https_proxy": {
        "listen": "0.0.0.0",
        "port": 443,
        "cert": os.path.join(os.environ["PROXYD_TLS_DIR"], "server.crt"),
        "key": os.path.join(os.environ["PROXYD_TLS_DIR"], "server.key"),
    },
    "socks5": {"listen": "0.0.0.0", "port": 1080},
}

path = os.path.join(os.environ["PROXYD_INSTALL_DIR"], "config.json")
with open(path, "w", encoding="utf-8") as handle:
    json.dump(config, handle, ensure_ascii=False, indent=2)
    handle.write("\n")
PY
chmod 600 "$INSTALL_DIR/config.json"

echo "==> 安装 systemd 服务"
install -m 644 "$SCRIPT_DIR/proxyd.service" /etc/systemd/system/proxyd.service
systemctl daemon-reload
systemctl enable proxyd >/dev/null 2>&1 || true
systemctl restart proxyd
sleep 1
systemctl --no-pager --lines=5 status proxyd || true

if [[ "$ISSUE_CERT" != "1" ]]; then
  echo "==> 跳过 Let's Encrypt 申请（ISSUE_CERT=0）"
  exit 0
fi

echo "==> 安装 certbot"
if ! command -v certbot >/dev/null 2>&1; then
  apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq certbot >/dev/null
fi

echo "==> 用 Let's Encrypt 为 $DOMAIN 申请证书（HTTP-01 webroot）"
if certbot certonly --webroot -w "$ACME_WEBROOT" -d "$DOMAIN" \
  --non-interactive --agree-tos --register-unsafely-without-email \
  --keep-until-expiring 2>&1 | tail -n 12; then
  cat > "$INSTALL_DIR/apply-cert.sh" <<EOF
#!/usr/bin/env bash
set -euo pipefail
SRC="/etc/letsencrypt/live/$DOMAIN"
install -m 600 "\$SRC/privkey.pem" "$TLS_DIR/server.key"
install -m 644 "\$SRC/fullchain.pem" "$TLS_DIR/server.crt"
systemctl restart proxyd
EOF
  chmod 755 "$INSTALL_DIR/apply-cert.sh"
  "$INSTALL_DIR/apply-cert.sh"
  # 续期后自动生效
  mkdir -p /etc/letsencrypt/renewal-hooks/deploy
  cp "$INSTALL_DIR/apply-cert.sh" /etc/letsencrypt/renewal-hooks/deploy/proxyd.sh
  chmod 755 /etc/letsencrypt/renewal-hooks/deploy/proxyd.sh
  echo "==> Let's Encrypt 证书已就绪"
else
  echo "!! Let's Encrypt 申请失败，继续使用自签名证书（Chrome 会拒绝该 HTTPS 代理）" >&2
fi

echo "==> 监听端口"
ss -lntup | grep -E ':(80|443|1080|3128)\b' || true

echo
echo "完成。请确认防火墙 / 安全组已放行需要使用的端口："
echo "  80   origin + ACME + 认证代理（可选）"
echo "  443  HTTPS 代理（需可信证书）"
echo "  3128 HTTP 代理"
echo "  1080 SOCKS5"
