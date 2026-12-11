#!/usr/bin/env python3
"""proxyd — 轻量多协议代理测试服务器（单文件、仅标准库）。

功能：
  1. HTTP 代理：absolute-URI 转发 + CONNECT 隧道
  2. HTTPS 代理：TLS 包装的 HTTP 代理（Chrome 的 "https" 代理协议）
  3. SOCKS5：无认证 TCP CONNECT
  4. Origin HTTP 服务：/ip 回显来源 IP、ACME webroot（给 Let's Encrypt 签发证书）、/healthz

安全：代理监听端口默认只允许 allow.list 里的来源 IP（回环/内网地址始终允许），
避免在公网留下一个开放代理。allow.list 修改后无需重启，下一次连接即生效。

用法：
    python3 proxyd.py --config /opt/proxyd/config.json
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import hmac
import ipaddress
import json
import logging
import os
import signal
import ssl
import sys
import time
from typing import NamedTuple
from urllib.parse import urlsplit

LOG = logging.getLogger("proxyd")

CONNECT_TIMEOUT = 10.0
TUNNEL_MAX_LIFETIME = 600.0
RELAY_IO_TIMEOUT = 30.0
HEAD_TIMEOUT = 20.0
MAX_HEAD_BYTES = 64 * 1024
RELAY_CHUNK = 64 * 1024

# 转发时要去掉的 hop-by-hop 头
HOP_BY_HOP = {
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "proxy-connection",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
}


class ConnectionClosed(Exception):
    """对端在读完请求头之前关闭连接。"""


class RequestHead(NamedTuple):
    line: str
    method: str
    target: str
    version: str
    headers: list
    rest: bytes


def header_value(headers, name: str):
    lowered = name.lower()
    for key, value in headers:
        if key.lower() == lowered:
            return value
    return None


# ---------------------------------------------------------------------------
# 代理认证（HTTP Basic / SOCKS5 username-password）
# ---------------------------------------------------------------------------


def _expected_proxy_auth(auth_config) -> str:
    username = str((auth_config or {}).get("username", ""))
    password = str((auth_config or {}).get("password", ""))
    token = base64.b64encode(f"{username}:{password}".encode("utf-8")).decode("ascii")
    return "Basic " + token


def proxy_auth_ok(headers, auth_config) -> bool:
    """没有配置 auth 时直接放行；配置后要求 Proxy-Authorization 匹配。"""
    if not auth_config:
        return True
    expected = _expected_proxy_auth(auth_config)
    got = (header_value(headers, "proxy-authorization") or "").strip()
    return bool(got) and hmac.compare_digest(got, expected)


async def send_proxy_auth_required(writer: asyncio.StreamWriter):
    body = b"proxy authentication required"
    payload = (
        b"HTTP/1.1 407 Proxy Authentication Required\r\n"
        b'Proxy-Authenticate: Basic realm="proxyd"\r\n'
        b"Content-Type: text/plain; charset=utf-8\r\n"
        b"Content-Length: " + str(len(body)).encode() + b"\r\n"
        b"Connection: close\r\n\r\n" + body
    )
    try:
        writer.write(payload)
        await writer.drain()
    except (ConnectionError, OSError):
        pass


async def read_head(reader: asyncio.StreamReader) -> RequestHead | None:
    data = b""
    while b"\r\n\r\n" not in data:
        chunk = await asyncio.wait_for(reader.read(4096), timeout=HEAD_TIMEOUT)
        if not chunk:
            if not data:
                return None
            raise ConnectionClosed("connection closed before end of headers")
        data += chunk
        if len(data) > MAX_HEAD_BYTES:
            raise ValueError("headers too large")
    head, _, rest = data.partition(b"\r\n\r\n")
    lines = head.split(b"\r\n")
    try:
        request_line = lines[0].decode("latin-1")
    except UnicodeDecodeError as exc:
        raise ValueError("bad request line") from exc
    parts = request_line.split(" ")
    if len(parts) < 3:
        raise ValueError("bad request line")
    headers = []
    for raw in lines[1:]:
        if not raw or b":" not in raw:
            continue
        key, value = raw.split(b":", 1)
        headers.append((key.decode("latin-1").strip(), value.decode("latin-1").strip()))
    return RequestHead(request_line, parts[0], parts[1], parts[2], headers, rest)


def parse_host_port(target: str, default_port: int = 0):
    target = target.strip()
    if not target:
        raise ValueError("empty target")
    if target.startswith("["):
        end = target.find("]")
        if end < 0:
            raise ValueError("bad IPv6 target")
        host = target[1:end]
        tail = target[end + 1 :]
        if tail.startswith(":") and tail[1:].isdigit():
            port = int(tail[1:])
        elif tail:
            raise ValueError("bad target")
        else:
            port = default_port
    elif target.count(":") == 1:
        host, port_text = target.rsplit(":", 1)
        if not port_text.isdigit():
            raise ValueError("bad port")
        port = int(port_text)
    else:
        host, port = target, default_port
    if not host or not (0 < port < 65536):
        raise ValueError(f"bad host/port: {target}")
    return host, port


async def write_response(
    writer: asyncio.StreamWriter,
    status: int,
    reason: str,
    body: bytes = b"",
    content_type: str = "text/plain; charset=utf-8",
    extra_headers=(),
):
    lines = [
        f"HTTP/1.1 {status} {reason}",
        f"Content-Type: {content_type}",
        f"Content-Length: {len(body)}",
        "Connection: close",
        "Cache-Control: no-store",
        "Access-Control-Allow-Origin: *",
    ]
    for key, value in extra_headers:
        lines.append(f"{key}: {value}")
    payload = ("\r\n".join(lines) + "\r\n\r\n").encode("latin-1") + body
    try:
        writer.write(payload)
        await writer.drain()
    except (ConnectionError, OSError):
        pass


async def close_writer(writer: asyncio.StreamWriter | None):
    if writer is None:
        return
    try:
        writer.close()
        await writer.wait_closed()
    except (ConnectionError, OSError, RuntimeError):
        pass


class AllowList:
    """按来源 IP 限制代理使用者；文件热更新。"""

    def __init__(self, path: str):
        self.path = path
        self._mtime = None
        self._loaded = False
        self._entries: list[ipaddress._BaseNetwork] = []
        self._allow_all = False

    def _reload(self):
        mtime = None
        try:
            mtime = os.stat(self.path).st_mtime_ns
        except OSError:
            pass
        if self._loaded and mtime == self._mtime:
            return
        self._loaded = True
        self._mtime = mtime
        entries = []
        allow_all = False
        if mtime is None:
            LOG.warning("allow list %s missing → allowing ALL clients (test mode)", self.path)
            allow_all = True
        else:
            try:
                with open(self.path, "r", encoding="utf-8") as handle:
                    for line in handle:
                        line = line.strip()
                        if not line or line.startswith("#"):
                            continue
                        if line == "*":
                            allow_all = True
                            continue
                        try:
                            entries.append(ipaddress.ip_network(line, strict=False))
                        except ValueError:
                            LOG.warning("ignore invalid allow entry: %r", line)
            except OSError as exc:
                LOG.warning("cannot read allow list %s: %s", self.path, exc)
        self._entries = entries
        self._allow_all = allow_all
        LOG.info("allow list loaded: %d entries, allow_all=%s", len(entries), allow_all)

    def allows(self, peer_ip: str) -> bool:
        self._reload()
        try:
            addr = ipaddress.ip_address(peer_ip.split("%", 1)[0])
        except ValueError:
            return False
        if addr.is_loopback or addr.is_private:
            return True
        if self._allow_all:
            return True
        return any(addr in network for network in self._entries)


async def pipe(src: asyncio.StreamReader, dst: asyncio.StreamWriter) -> int:
    total = 0
    try:
        while True:
            chunk = await src.read(RELAY_CHUNK)
            if not chunk:
                break
            dst.write(chunk)
            await dst.drain()
            total += len(chunk)
    except (ConnectionError, OSError, asyncio.CancelledError):
        pass
    try:
        dst.write_eof()
    except (OSError, RuntimeError):
        pass
    return total


async def relay_bidirectional(
    client_reader: asyncio.StreamReader,
    client_writer: asyncio.StreamWriter,
    upstream_reader: asyncio.StreamReader,
    upstream_writer: asyncio.StreamWriter,
):
    up_task = asyncio.create_task(pipe(client_reader, upstream_writer))
    down_task = asyncio.create_task(pipe(upstream_reader, client_writer))
    done, pending = await asyncio.wait(
        {up_task, down_task},
        timeout=TUNNEL_MAX_LIFETIME,
        return_when=asyncio.ALL_COMPLETED,
    )
    if pending:
        LOG.info("tunnel lifetime limit reached, closing %d task(s)", len(pending))
    for task in pending:
        task.cancel()
    results = await asyncio.gather(up_task, down_task, return_exceptions=True)
    up = results[0] if isinstance(results[0], int) else 0
    down = results[1] if isinstance(results[1], int) else 0
    return up, down


async def open_upstream(host: str, port: int):
    return await asyncio.wait_for(asyncio.open_connection(host, port), timeout=CONNECT_TIMEOUT)


async def handle_connect(req: RequestHead, reader, writer, peer: str, tag: str):
    try:
        host, port = parse_host_port(req.target, 443)
    except ValueError as exc:
        await write_response(writer, 400, "Bad Request", str(exc).encode())
        return
    try:
        upstream_reader, upstream_writer = await open_upstream(host, port)
    except (OSError, asyncio.TimeoutError) as exc:
        LOG.warning("%s CONNECT %s:%s failed: %s", tag, host, port, exc)
        await write_response(writer, 502, "Bad Gateway", f"upstream connect failed: {exc}".encode()[:300])
        return
    try:
        writer.write(b"HTTP/1.1 200 Connection Established\r\nProxy-Agent: proxyd\r\n\r\n")
        await writer.drain()
        if req.rest:
            upstream_writer.write(req.rest)
            await upstream_writer.drain()
        up, down = await relay_bidirectional(reader, writer, upstream_reader, upstream_writer)
        LOG.info("%s CONNECT %s:%s client->up=%d up->client=%d", tag, host, port, up, down)
    finally:
        await close_writer(upstream_writer)


async def relay_response_body(upstream_reader: asyncio.StreamReader, writer: asyncio.StreamWriter, initial: bytes):
    total = len(initial)
    if initial:
        try:
            writer.write(initial)
            await writer.drain()
        except (ConnectionError, OSError):
            return total
    while True:
        try:
            chunk = await asyncio.wait_for(upstream_reader.read(RELAY_CHUNK), timeout=RELAY_IO_TIMEOUT)
        except (asyncio.TimeoutError, ConnectionError, OSError):
            break
        if not chunk:
            break
        try:
            writer.write(chunk)
            await writer.drain()
        except (ConnectionError, OSError):
            break
        total += len(chunk)
    return total


async def relay_request_body(reader: asyncio.StreamReader, upstream_writer: asyncio.StreamWriter, initial: bytes):
    tail = b""
    if initial:
        upstream_writer.write(initial)
        await upstream_writer.drain()
        tail = initial[-128:]
    while True:
        if b"\r\n0\r\n" in tail or tail.startswith(b"0\r\n\r\n"):
            break
        try:
            chunk = await asyncio.wait_for(reader.read(RELAY_CHUNK), timeout=RELAY_IO_TIMEOUT)
        except (asyncio.TimeoutError, ConnectionError, OSError):
            break
        if not chunk:
            break
        upstream_writer.write(chunk)
        await upstream_writer.drain()
        tail = (tail + chunk)[-128:]


async def handle_forward(req: RequestHead, reader, writer, peer: str, tag: str):
    try:
        parts = urlsplit(req.target)
        host = parts.hostname
        port = parts.port or 80
        scheme = parts.scheme.lower()
    except ValueError:
        await write_response(writer, 400, "Bad Request", b"bad url")
        return
    if scheme != "http" or not host:
        await write_response(writer, 400, "Bad Request", b"only http:// absolute-URI is supported")
        return
    path = parts.path or "/"
    if parts.query:
        path += "?" + parts.query

    outgoing_headers = []
    for key, value in req.headers:
        if key.lower() in HOP_BY_HOP:
            continue
        if key.lower() == "x-forwarded-for":
            continue
        outgoing_headers.append((key, value))
    existing_xff = header_value(req.headers, "x-forwarded-for")
    forwarded_for = f"{existing_xff}, {peer}" if existing_xff else peer
    outgoing_headers.append(("X-Forwarded-For", forwarded_for))
    outgoing_headers.append(("Connection", "close"))
    outgoing_headers.append(("X-Proxy-Agent", "proxyd"))

    upstream_writer = None
    try:
        try:
            upstream_reader, upstream_writer = await open_upstream(host, port)
        except (OSError, asyncio.TimeoutError) as exc:
            LOG.warning("%s GET %s:%s failed: %s", tag, host, port, exc)
            await write_response(writer, 502, "Bad Gateway", f"upstream connect failed: {exc}".encode()[:300])
            return

        head = f"{req.method} {path} {req.version}\r\n"
        head += "".join(f"{key}: {value}\r\n" for key, value in outgoing_headers)
        head += "\r\n"
        upstream_writer.write(head.encode("latin-1"))

        content_length = header_value(req.headers, "content-length")
        transfer_encoding = header_value(req.headers, "transfer-encoding")
        body = req.rest
        if content_length is not None:
            try:
                length = int(content_length)
            except ValueError:
                length = None
            if length is not None:
                if len(body) > length:
                    body = body[:length]
                elif len(body) < length:
                    body += await asyncio.wait_for(reader.readexactly(length - len(body)), timeout=RELAY_IO_TIMEOUT)
                if body:
                    upstream_writer.write(body)
                    await upstream_writer.drain()
        elif transfer_encoding and "chunked" in transfer_encoding.lower():
            await relay_request_body(reader, upstream_writer, body)
        elif body:
            upstream_writer.write(body)
            await upstream_writer.drain()

        response = await read_head(upstream_reader)
        if response is None:
            await write_response(writer, 502, "Bad Gateway", b"empty upstream response")
            return
        response_headers = [
            (key, value) for key, value in response.headers if key.lower() not in HOP_BY_HOP
        ]
        response_headers.append(("Connection", "close"))
        raw = response.line.encode("latin-1") + b"\r\n"
        raw += "".join(f"{key}: {value}\r\n" for key, value in response_headers).encode("latin-1")
        raw += b"\r\n"
        writer.write(raw)
        await writer.drain()
        sent = await relay_response_body(upstream_reader, writer, response.rest)
        LOG.info("%s %s %s:%s%s body=%d", tag, req.method, host, port, path, sent)
    finally:
        await close_writer(upstream_writer)


async def process_http_proxy_request(req: RequestHead, reader, writer, peer: str, tag: str, auth_config):
    """处理一条代理请求：先做 Basic 认证，再按 CONNECT / 普通请求分发。"""
    if not proxy_auth_ok(req.headers, auth_config):
        has_creds = bool(header_value(req.headers, "proxy-authorization"))
        LOG.info("%s 407 auth required from %s (%s)", tag, peer, "bad credentials" if has_creds else "no credentials")
        await send_proxy_auth_required(writer)
        return
    if req.method.upper() == "CONNECT":
        await handle_connect(req, reader, writer, peer, tag)
    else:
        await handle_forward(req, reader, writer, peer, tag)


async def handle_http_proxy(reader: asyncio.StreamReader, writer: asyncio.StreamWriter, config: dict, allow: AllowList, tag: str):
    peer = (writer.get_extra_info("peername") or ("?", 0))[0]
    if not allow.allows(peer):
        LOG.warning("%s DENY source=%s", tag, peer)
        await close_writer(writer)
        return
    try:
        req = await read_head(reader)
        if req is None:
            return
        await process_http_proxy_request(req, reader, writer, peer, tag, config.get("auth"))
    except (asyncio.TimeoutError, ConnectionError):
        pass
    except (ValueError, asyncio.IncompleteReadError) as exc:
        LOG.info("%s bad request from %s: %s", tag, peer, exc)
        try:
            await write_response(writer, 400, "Bad Request")
        except Exception:
            pass
    except Exception as exc:  # noqa: BLE001 - 测试服务器：任何异常都不应该拖垮进程
        LOG.exception("%s unhandled error: %s", tag, exc)
    finally:
        await close_writer(writer)


async def handle_socks5(reader: asyncio.StreamReader, writer: asyncio.StreamWriter, allow: AllowList, auth_config=None):
    peer = (writer.get_extra_info("peername") or ("?", 0))[0]
    if not allow.allows(peer):
        LOG.warning("socks5 DENY source=%s", peer)
        await close_writer(writer)
        return
    try:
        version = await asyncio.wait_for(reader.readexactly(1), timeout=HEAD_TIMEOUT)
        if version != b"\x05":
            if version == b"\x04":
                writer.write(b"\x00\x5b" + b"\x00" * 6)  # SOCKS4 request rejected
                await writer.drain()
            return
        methods_count = (await asyncio.wait_for(reader.readexactly(1), timeout=HEAD_TIMEOUT))[0]
        methods = await asyncio.wait_for(reader.readexactly(methods_count), timeout=HEAD_TIMEOUT)

        if auth_config:
            if 0x02 not in methods:
                writer.write(b"\x05\xff")
                await writer.drain()
                return
            writer.write(b"\x05\x02")  # username/password authentication (RFC 1929)
            await writer.drain()
            auth_version = (await asyncio.wait_for(reader.readexactly(1), timeout=HEAD_TIMEOUT))[0]
            if auth_version != 0x01:
                return
            ulen = (await asyncio.wait_for(reader.readexactly(1), timeout=HEAD_TIMEOUT))[0]
            username = (await asyncio.wait_for(reader.readexactly(ulen), timeout=HEAD_TIMEOUT)).decode("utf-8", errors="replace")
            plen = (await asyncio.wait_for(reader.readexactly(1), timeout=HEAD_TIMEOUT))[0]
            password = (await asyncio.wait_for(reader.readexactly(plen), timeout=HEAD_TIMEOUT)).decode("utf-8", errors="replace")
            expected_user = str(auth_config.get("username", ""))
            expected_pass = str(auth_config.get("password", ""))
            if not (
                hmac.compare_digest(username, expected_user)
                and hmac.compare_digest(password, expected_pass)
            ):
                writer.write(b"\x01\x01")
                await writer.drain()
                LOG.warning("socks5 auth failed from %s", peer)
                return
            writer.write(b"\x01\x00")
            await writer.drain()
            LOG.info("socks5 auth ok from %s", peer)
        else:
            if 0x00 not in methods:
                writer.write(b"\x05\xff")
                await writer.drain()
                return
            writer.write(b"\x05\x00")
            await writer.drain()

        head = await asyncio.wait_for(reader.readexactly(4), timeout=HEAD_TIMEOUT)
        if head[0] != 0x05 or head[1] != 0x01:
            writer.write(b"\x05\x07\x00\x01" + b"\x00" * 6)
            await writer.drain()
            return
        atyp = head[3]
        if atyp == 0x01:
            host = ".".join(str(byte) for byte in await reader.readexactly(4))
        elif atyp == 0x03:
            length = (await reader.readexactly(1))[0]
            host = (await reader.readexactly(length)).decode("ascii", errors="replace")
        elif atyp == 0x04:
            raw = await reader.readexactly(16)
            host = str(ipaddress.IPv6Address(raw))
        else:
            writer.write(b"\x05\x08\x00\x01" + b"\x00" * 6)
            await writer.drain()
            return
        port = int.from_bytes(await asyncio.wait_for(reader.readexactly(2), timeout=HEAD_TIMEOUT), "big")

        try:
            upstream_reader, upstream_writer = await open_upstream(host, port)
        except (OSError, asyncio.TimeoutError) as exc:
            LOG.warning("socks5 CONNECT %s:%s failed: %s", host, port, exc)
            writer.write(b"\x05\x05\x00\x01" + b"\x00" * 6)
            await writer.drain()
            return
        try:
            writer.write(b"\x05\x00\x00\x01" + b"\x00" * 6)
            await writer.drain()
            up, down = await relay_bidirectional(reader, writer, upstream_reader, upstream_writer)
            LOG.info("socks5 CONNECT %s:%s client->up=%d up->client=%d", host, port, up, down)
        finally:
            await close_writer(upstream_writer)
    except (asyncio.TimeoutError, ConnectionError, asyncio.IncompleteReadError):
        pass
    except Exception as exc:  # noqa: BLE001
        LOG.exception("socks5 unhandled error: %s", exc)
    finally:
        await close_writer(writer)


def render_origin_info() -> str:
    return (
        "proxyd is running\n"
        "endpoints: /ip  /healthz  /.well-known/acme-challenge/<token>\n"
    )


async def handle_origin(
    reader: asyncio.StreamReader,
    writer: asyncio.StreamWriter,
    config: dict,
    acme_root: str,
    allow: AllowList,
    proxy_auth=None,
):
    peer = (writer.get_extra_info("peername") or ("?", 0))[0]
    try:
        req = await read_head(reader)
        if req is None:
            return
        target = req.target

        # 端口 80 同时充当“需要 Basic 认证的 HTTP 代理”测试入口：
        # CONNECT / absolute-URI 请求按代理处理，其余请求仍是 origin 服务（/ip 等）。
        is_proxy_request = (
            req.method.upper() == "CONNECT"
            or target.startswith("http://")
            or target.startswith("https://")
        )
        if is_proxy_request and proxy_auth is not None:
            if not allow.allows(peer):
                LOG.warning("origin-proxy DENY source=%s", peer)
                return
            await process_http_proxy_request(req, reader, writer, peer, "origin-proxy", proxy_auth)
            return

        if target.startswith("http://") or target.startswith("https://"):
            target = urlsplit(target).path or "/"
        path = target.split("?", 1)[0]
        if req.method.upper() == "OPTIONS":
            await write_response(writer, 204, "No Content", b"")
            return
        if path == "/ip":
            payload = {
                "ip": peer,
                "scope": "loopback" if peer.startswith("127.") or peer == "::1" else ("private" if _is_private_ip(peer) else "public"),
                "host": header_value(req.headers, "host") or config.get("server_name") or "",
                "xff": header_value(req.headers, "x-forwarded-for") or "",
                "user_agent": header_value(req.headers, "user-agent") or "",
                "server": config.get("server_name") or "",
                "ts": int(time.time() * 1000),
            }
            body = json.dumps(payload, ensure_ascii=False).encode()
            await write_response(writer, 200, "OK", body, content_type="application/json; charset=utf-8")
            return
        if path == "/healthz":
            await write_response(writer, 200, "OK", b"ok")
            return
        if path == "/":
            await write_response(writer, 200, "OK", render_origin_info().encode())
            return
        if path.startswith("/.well-known/acme-challenge/"):
            token = path.rsplit("/", 1)[-1]
            if token and "/" not in token and ".." not in token:
                candidate = os.path.join(acme_root, ".well-known", "acme-challenge", token)
                try:
                    with open(candidate, "rb") as handle:
                        body = handle.read()
                    await write_response(writer, 200, "OK", body, content_type="text/plain")
                    return
                except OSError:
                    pass
            await write_response(writer, 404, "Not Found", b"challenge not found")
            return
        await write_response(writer, 404, "Not Found", b"not found")
    except (asyncio.TimeoutError, ConnectionError):
        pass
    except Exception as exc:  # noqa: BLE001
        LOG.exception("origin unhandled error: %s", exc)
    finally:
        await close_writer(writer)


def _is_private_ip(value: str) -> bool:
    try:
        return ipaddress.ip_address(value.split("%", 1)[0]).is_private
    except ValueError:
        return False


async def run(config_path: str):
    with open(config_path, "r", encoding="utf-8") as handle:
        config = json.load(handle)

    allow = AllowList(config.get("allow_file", "/opt/proxyd/allow.list"))
    servers = []

    origin_cfg = config.get("origin")
    if origin_cfg and origin_cfg.get("port"):
        acme_root = origin_cfg.get("acme_webroot", "/var/www/acme")
        server = await asyncio.start_server(
            lambda r, w: handle_origin(r, w, origin_cfg, acme_root, allow, origin_cfg.get("proxy_auth")),
            origin_cfg.get("listen", "0.0.0.0"),
            int(origin_cfg["port"]),
            reuse_address=True,
        )
        servers.append(("origin", server))
        LOG.info("origin http listening on %s:%s", origin_cfg.get("listen", "0.0.0.0"), origin_cfg["port"])
        if origin_cfg.get("proxy_auth"):
            LOG.info("origin :%s also serves as authenticated HTTP proxy (Basic auth)", origin_cfg["port"])

    http_cfg = config.get("http_proxy")
    if http_cfg and http_cfg.get("port"):
        server = await asyncio.start_server(
            lambda r, w: handle_http_proxy(r, w, http_cfg, allow, "http-proxy"),
            http_cfg.get("listen", "0.0.0.0"),
            int(http_cfg["port"]),
            reuse_address=True,
        )
        servers.append(("http-proxy", server))
        LOG.info("http proxy listening on %s:%s", http_cfg.get("listen", "0.0.0.0"), http_cfg["port"])

    https_cfg = config.get("https_proxy")
    if https_cfg and https_cfg.get("port"):
        cert_file = https_cfg.get("cert")
        key_file = https_cfg.get("key")
        if cert_file and key_file and os.path.exists(cert_file) and os.path.exists(key_file):
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            context.minimum_version = ssl.TLSVersion.TLSv1_2
            context.load_cert_chain(cert_file, key_file)
            try:
                context.set_alpn_protocols(["http/1.1"])
            except NotImplementedError:
                pass
            server = await asyncio.start_server(
                lambda r, w: handle_http_proxy(r, w, https_cfg, allow, "https-proxy"),
                https_cfg.get("listen", "0.0.0.0"),
                int(https_cfg["port"]),
                ssl=context,
                reuse_address=True,
            )
            servers.append(("https-proxy", server))
            LOG.info(
                "https proxy listening on %s:%s cert=%s",
                https_cfg.get("listen", "0.0.0.0"),
                https_cfg["port"],
                cert_file,
            )
        else:
            LOG.error("https proxy disabled: cert/key not found (%r, %r)", cert_file, key_file)

    socks_cfg = config.get("socks5")
    if socks_cfg and socks_cfg.get("port"):
        server = await asyncio.start_server(
            lambda r, w: handle_socks5(r, w, allow, socks_cfg.get("auth")),
            socks_cfg.get("listen", "0.0.0.0"),
            int(socks_cfg["port"]),
            reuse_address=True,
        )
        servers.append(("socks5", server))
        LOG.info("socks5 listening on %s:%s", socks_cfg.get("listen", "0.0.0.0"), socks_cfg["port"])

    if not servers:
        raise SystemExit("no listeners configured")

    stop_event = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        try:
            loop.add_signal_handler(sig, stop_event.set)
        except NotImplementedError:
            pass

    LOG.info("proxyd ready (%d listeners)", len(servers))
    await stop_event.wait()

    for name, server in servers:
        server.close()
        LOG.info("closing %s", name)
    for _, server in servers:
        await server.wait_closed()
    LOG.info("proxyd stopped")


def main():
    parser = argparse.ArgumentParser(description="multi-protocol proxy test server")
    parser.add_argument("--config", default="/opt/proxyd/config.json")
    parser.add_argument("--log-level", default="INFO")
    args = parser.parse_args()
    logging.basicConfig(
        level=getattr(logging, args.log_level.upper(), logging.INFO),
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
        stream=sys.stderr,
    )
    asyncio.run(run(args.config))


if __name__ == "__main__":
    main()
