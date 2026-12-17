# Proxy Router

[![CI](https://github.com/sorbte/proxy-router/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/sorbte/proxy-router/actions/workflows/ci.yml)
[![Manifest V3](https://img.shields.io/badge/Manifest-V3-0B1F8C?logo=googlechrome&logoColor=white)](#兼容性)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D20-339933?logo=node.js&logoColor=white)](https://nodejs.org/)

一个 Chrome / Edge（Manifest V3）扩展，可将浏览器流量路由到多个 HTTP / HTTPS / SOCKS5 代理，并支持按站点规则覆盖全局模式。

- **三种全局模式**：自动、直连与代理。点击工具栏图标即可切换，代理配置立即生效。
- **中英双语界面**：弹窗、设置页与工具栏提示均提供简体中文与 English 两种界面。首次使用时跟随浏览器界面语言（`zh*` 显示简体中文，其它语言回退 English）；也可在 **全局与高级 → 界面语言** 手动选择自动 / 简体中文 / English。语言偏好只保存在本机，设置页与弹窗共用。
- **多个代理账户**：可添加任意数量的 HTTP、HTTPS（TLS）或 SOCKS5 账户，指定其中一个为默认账户。HTTP / HTTPS 账户可按需填写用户名和密码；Chromium 的 SOCKS5 客户端不支持用户名 / 密码认证，SOCKS5 账户只能用于**无需认证**的代理。
- **站点绑定**：可将站点绑定为直连，或绑定到指定账户。站点绑定始终优先于全局模式。弹窗（popup）中的快捷绑定作用于可注册域名，因此同级子域名会继承同一路由。
- **自动模式双清单**：分别维护**直连清单**与**代理清单**（代理规则使用默认账户），并可选择**未匹配域名的默认走向**：直连（默认）或代理。更具体的规则优先（例如 `login.example.com` 直连覆盖 `example.com` 代理），具体度并列时直连优先；站点绑定仍优先于两份清单。规则支持域名、`*.example.com`、通配符、IPv4 CIDR 与精确 IPv6。
- **本地默认项可编辑**：新建状态以及旧版保留本地直连（`bypassLocal` 为默认/缺省）的迁移状态，默认把 `localhost`、`*.local`、`*.internal`、`::1` 与私有 IPv4 网段作为普通规则放在直连清单中，可随时编辑、移动或删除；PAC 与全局模式中不再有隐藏的本地直连绕过。
- **出口 IP 检测**：按当前页面实际使用的路由，测量该页面真实的出口 IP，随后恢复原有的代理配置。
- **工具栏状态跟随当前页面**：图标、徽标与提示显示当前标签页实际生效的路由（站点绑定、自动模式规则或未匹配默认走向、全局模式），而不只是全局模式。
- **配置自愈**：service worker 会在启动、安装/更新以及每次被唤醒时重新应用代理设置，回读生效值，并在其他扩展或企业策略接管时给出提示。
- **备份与恢复**：把全部代理账户、站点绑定、双清单、未匹配默认走向与其余代理配置选项导出成新版 v2 JSON 备份，在另一台电脑上导入即可还原（界面语言偏好只保留在本机，不进入备份）。当前版本只接受新版备份格式与数据版本（旧版备份会被拒绝），先给出内容预览与校验结果，并为被替换的配置保留一键撤销。
- **状态仅保存在本地**：账户、绑定与规则存放在 `chrome.storage.local`。不会同步或上传任何内容，也没有遥测。

[English](README.md) · [完整手册（英文）](docs/DETAIL.md)

## 工作原理

```mermaid
flowchart LR
  POPUP["popup<br/>模式 · 当前站点 · 出口 IP"] -->|消息| SW["service worker<br/>唯一写入方"]
  OPTIONS["设置页<br/>账户 · 绑定 · 规则"] -->|消息| SW
  SW <--> STORE[("chrome.storage.local")]
  SW -->|应用 · 回读| CHROME["chrome.proxy"]
  CHROME -->|无绑定| FIXED["direct 或 fixed_servers<br/>代理模式连回环地址也走代理"]
  CHROME -->|有绑定或自动模式| PAC["内联 PAC<br/>绑定 &gt; 全局模式"]
```

service worker 是唯一的写入方。popup 与设置页从不直接改动代理设置或已存储的状态，而是调用消息 API。这样在两个视图同时打开时仍保持单一数据源，并且每次写入都经过同一个串行队列——唤醒时的 `reconcile()` 无法覆盖用户刚刚保存的绑定。

代理设置值本身保持精简：

- 无账户 → `direct`；
- 无站点绑定且不是自动模式 → `direct`，或使用默认账户的 `fixed_servers`，并以 `<-loopback>` 取消回环地址隐式绕过，因此全局「代理」不再有隐藏的本地例外；
- 其他情况 → 内联 `pac_script`，逐个主机名解析：站点绑定优先，其次全局模式；自动模式下再按直连 / 代理双清单的最具体命中规则，最后按未匹配默认走向。

## 快速开始

```powershell
git clone https://github.com/sorbte/proxy-router.git
cd proxy-router
```

1. 打开 `chrome://extensions`（Edge：`edge://extensions`），启用 **开发者模式**。
2. 选择 **加载已解压的扩展程序**，选中 `extension/` 目录。
3. 将 **Proxy Router** 固定到工具栏。
4. 点击图标，打开 **设置**，添加第一个代理账户，并设置全局模式。

扩展**不预置任何代理服务器**。全新安装后处于直连模式：popup 显示空状态，在添加账户之前所有流量都保持直连。添加第一个账户后，该账户即成为默认账户，「自动」与「代理」模式也随之可用。自动模式的 v3 新状态默认把可编辑的本地/内网项放进直连清单，未匹配默认走向为直连。

可选：`npm run pack` 会在 `dist/proxy-router-extension-v<version>/` 中生成一份可直接加载的副本。

## 更新（保留设置）

Chrome / Edge 不会自动更新“已解压”的扩展。因此 Proxy Router 采用**固定目录更新**：首次安装到一个固定文件夹，之后只替换该文件夹里的文件并点 **重新加载**。扩展 ID 与 `chrome.storage.local`（代理账户、站点绑定、自动模式双清单）保持不变，不需要重新配置。旧版本的本机存储会一次性迁移到 v3 结构；但这与**备份 / 清单文件导入**是两件事——后者不向下兼容。如需把现有的 1.x 配置迁到另一台电脑，请先用旧版本安装导入旧备份，再原地升级到 2.0.0 或更新版本并重新导出 v2 备份。

**Windows**

```powershell
# 首次安装；随后在 chrome://extensions 里加载脚本打印出的目录
.\scripts\install.ps1

# 后续更新：GitHub 最新 Release
.\scripts\install.ps1

# 或使用离线包更新
.\scripts\install.ps1 -Source .\proxy-router-extension-v2.1.0.zip
```

**Linux / macOS**

```bash
./scripts/install.sh                                                    # GitHub 最新 Release
./scripts/install.sh --source ./proxy-router-extension-v2.1.0.zip       # 离线包
```

离线包请把同一 Release 的 `SHA256SUMS.txt` 与 zip 放在一起；脚本会强制校验对应条目，清单或条目缺失时直接失败。脚本会下载最新 Release 附件（或使用本地 zip），校验 SHA256，替换固定目录中的文件，并打印下一步操作。之后打开 `chrome://extensions`，对 Proxy Router 点 **重新加载**。**不要“移除/卸载”扩展**——卸载会清空扩展的本地设置。

扩展内也提供入口：**设置 → 帮助 → 检查更新**。点击后会访问 GitHub Release API、比较版本；有新版本时显示更新说明与「打开 Release 页面」按钮，点击按钮后在新标签页打开 GitHub Release 页面；已是最新时只提示当前已是最新。Chrome / Edge 仍不允许已解压扩展替换自身文件，因此请从 Release 页面下载更新包，运行更新脚本（或把 zip 解压覆盖到当前加载目录），再点重新加载；扩展 ID 与已保存的设置都会保留。

- Windows 默认目录：`%LOCALAPPDATA%\ProxyRouter`
- Linux / macOS 默认目录：`${XDG_DATA_HOME:-$HOME/.local/share}/proxy-router`

如果你之前是从其它目录加载的扩展，首次运行时可把该目录传给脚本（`-InstallDir` / `--dir`）；目录路径不变，现有数据就能保留。

**手动更新**：用新版本文件覆盖你最初加载的那个目录（保持目录路径不变），然后在 `chrome://extensions` 点重新加载即可；把 Release zip 解压覆盖到同一目录也可以。
Release 与附件：<https://github.com/sorbte/proxy-router/releases>

## 使用说明

界面支持**简体中文**与 **English**。首次使用时跟随浏览器界面语言（`zh*` 显示简体中文，其它语言回退 English），也可随时在 **全局与高级 → 界面语言** 中修改。语言偏好只保存在本机，设置页与弹窗共用。以下小节以中文界面为例，English 界面语义相同。

### 弹窗（popup）

- **全局模式** —— 为没有站点绑定的流量选择自动 / 直连 / 代理。
- **当前站点绑定** —— 当前标签页的 host。可选择无绑定 / 直连 / 代理。选择代理会打开账户选择器：第一项为 **走默认**（跟随默认账户），其余为已配置的账户。快捷绑定覆盖可注册域名，因此在 `www.example.com` 上建立的绑定同样作用于 `mail.example.com`。
- **当前页面路由** —— 当前页面实际使用的路由，包括原因（站点绑定、自动直连 / 代理规则、未匹配默认走向或全局模式）与所用账户。
- **检测出口 IP** —— 通过当前页面的路由（直连或绑定的账户）发出探测，报告出口 IP 与延迟，随后恢复原有配置。
- **空状态 / 不支持的状态** —— 诸如 `chrome://settings` 的页面无法绑定；站点卡片会给出提示，全局模式仍可正常使用。

### 设置页（options）

单页包含五个视图，可从侧边栏或菜单栏进入：

| 视图 | 内容 |
| --- | --- |
| 代理账户 | 添加 / 编辑 / 删除账户（名称、协议、服务器地址、端口；仅 HTTP / HTTPS 可选用户名和密码），选择默认账户。选择 SOCKS5 时不显示凭据输入，并说明 Chromium 仅支持无认证 SOCKS5 |
| 站点绑定 | 列出并删除绑定，手动添加绑定（域名 → 直连或某个账户） |
| 自动模式清单 | 未匹配默认选择器（直连 / 代理）、独立的直连与代理两份规则清单、逐条移动 / 删除、批量添加到指定清单、新版 v2 `.txt` 导入 / 导出、清单计数与空状态 |
| 全局与高级 | 模式卡片、PAC 预览、本地规则已迁入自动直连清单的说明、恢复默认设置、界面语言选择器（自动 / 简体中文 / English） |
| 备份与恢复 | 导出全部配置（可不含 HTTP / HTTPS 凭据）、只接受 v2 格式与 v3 数据的导入、预览与提示、撤销上一次导入 |

删除类操作会要求确认；校验错误、保存结果与代理应用错误均在页面内显示。

### 备份与恢复

「备份与恢复」用于在多个配置文件或多台电脑之间迁移整套配置。

- **导出**：把全部账户、站点绑定、两份自动清单（含未匹配默认走向）、全局模式与其余代理选项写进一个 UTF-8 **v2** JSON 文件，文件名形如 `proxy-router-backup-v<版本>-<yyyymmdd-hhmm>.json`。默认包含 HTTP / HTTPS 账户的用户名与密码（SOCKS5 没有可导出的凭据）；取消勾选可导出不含凭据的副本。界面语言偏好只保存在本机，不会写入备份文件。文件是纯文本，请按密码的谨慎程度保管。
- **导入**：先解析文件并给出预览——来源版本、数据版本、导出时间、内容统计、将恢复的模式与默认账户、校验状态，以及每条异常提示，确认之前不写入任何内容。只接受**格式版本 2** 与 **数据版本 3**；旧版 1.x 备份与未知的新版本都会直接拒绝并说明原因（更新的文件请先升级扩展）。校验值不一致只给出警告；无法识别或非法的条目会被丢弃并提示。
- **撤销**：覆盖之前会把当前配置保存为单槽快照。点「撤销导入」可用它恢复一次，随后快照自动清除；如果快照写入失败，导入会被取消，保证始终存在恢复路径。

### 规则与匹配

| 规则 | 匹配 |
| --- | --- |
| `example.com` | `example.com` 及其全部子域 |
| `.example.com` | 同上 |
| `*.example.com` | 仅子域（不含根域） |
| `*keyword*` | 对整个 host 做通配符匹配 |
| `*` | 所有 host |
| `192.168.0.0/16` | IPv4 CIDR；前缀长度影响具体度 |
| `::1` | 精确 IPv6 地址（压缩与展开写法等价） |
| `# comment` | 忽略 |
| `https://foo.com/path` | 提取其中的 host（`foo.com`） |

站点绑定始终最先匹配，并可指定具体账户。在自动模式下，直连 / 代理两份清单中**最具体的命中规则**获胜：例如 `login.example.com` 直连优先于 `example.com` 代理，`*.google.com` 优先于 `*`，前缀更长的 IPv4 CIDR 更具体；两条不同规则具体度并列时直连优先。同一规范化规则不能同时存在于两份清单，添加到另一清单会自动移动。根域规则同时覆盖根域与全部子域。本地 / 内网地址只有在命中直连规则（可编辑的默认项）或直连站点绑定时才直连，全局「直连 / 代理」模式不再有隐藏的本地例外。

精确 IPv6 规则会规范化为唯一的压缩写法；同一地址的展开、压缩与 IPv4 内嵌写法在冲突检测、合并、绑定与具体度中视为同一条规则。

自动模式清单文件采用**全新格式**：ASCII 文件头 `# Proxy Router auto rules v2`，再用 `[direct]` / `[proxy]` 分段，一行一条规则。文件头必须是首个非空行；其后空行以及 `#`、`//` 注释行会被忽略。清单文本上限为 1 MB。导入会合并进当前两份清单：文件里写明的规则移动到对应分段，现有其它规则保留，未匹配默认走向保持不变。旧版无文件头 `.txt`、`.csv` 导入或任何文件头不匹配的文件都会被拒绝，不提供兼容导入。批量添加支持逗号或换行分隔，并忽略 `#` / `//` 注释项。

Chromium 要求 PAC 数据为纯 ASCII，因此非 ASCII 规则在编译前会转换为 Punycode；无法转换的规则会被丢弃，而不会导致整个 PAC 脚本失效。

### 代理认证失败时

扩展只处理代理认证挑战（`details.isProxy === true`）。网站自己的 401 挑战仍交给浏览器，保留浏览器原生登录框。

HTTP / HTTPS 代理账户支持 Basic 认证。Chromium 的 SOCKS5 客户端只提供无认证方法（握手方法仅 `[0x00]`），所以 SOCKS5 账户没有用户名 / 密码输入框，导入或旧存储里的 SOCKS5 凭据也会被清除，并且无法对 SOCKS5 做代理认证挑战；需要账号密码认证时请使用 HTTP / HTTPS 代理账户。

代理挑战时，扩展每个请求只回填一次配置的凭据。没有匹配账户、不是 Basic 认证，或同一请求再次被挑战（凭据被拒）时，扩展会取消请求，而不是弹出浏览器的代理登录框。随后扩展在原路由上对同一 URL 自动重试最多 3 次（等待 300 / 800 / 1500 毫秒），连同最初请求共 4 次。不会切换直连、不修改站点绑定，因此代理请求失败不会回退到真实 IP。

经代理的主文档收到 HTTP 502 / 503 / 504 也算代理访问失败。

4 次都失败后，扩展停止重试，保留浏览器自己的默认错误页（例如取消代理挑战后的 HTTP ERROR 407）。不显示自定义页面，也没有重试按钮；刷新标签页会重新开始一轮。网站自己的 401 不受影响，也不计入代理失败。

### 浏览器自身的新标签页请求与代理认证缓存预热

Chromium 不会把浏览器 UI 或 Edge 内置新标签页发出的代理挑战交给扩展的 `webRequest` 监听器。即使已经配置了代理账户，这类浏览器级请求仍可能在启动时弹出 Edge 原生的代理登录框。

为避免这种情况，扩展应用代理配置后，只有当 `http://proxy-auth-warmup.invalid/` 的生效路由是带用户名的代理账户时，才会由 service worker 经该代理向这个地址发送一次 `GET`。这个请求正常走一遍扩展的 `onAuthRequired` 流程，Chromium 随后会把代理凭据缓存在本次浏览器会话中；之后浏览器自己的请求自动复用缓存，不弹登录框，也不切直连。`.invalid` 是保留域名，不对应真实网站。直连路由和没有用户名的账户会跳过预热；若代理拒绝凭据，预热静默失败（它没有标签页，也不会重试）。

## 安全说明

- 扩展请求 `proxy`、`storage`、`tabs`、`webRequest` 与 `webRequestAuthProvider` 权限，以及 `http://*/*` 和 `https://*/*` 主机权限。扩展用 `webRequest` 应答代理认证挑战（`isProxy`），并观察主文档请求的开始、完成与错误来做重试计数；不读取也不修改页面内容。
- 账户、绑定与规则保存在 `chrome.storage.local` 中，该存储不会同步。HTTP / HTTPS 代理密码以明文形式保存在这一本地存储中；SOCKS5 账户不会保存任何用户名或密码。凭据只会发送给发起认证挑战的已配置代理；离开扩展的唯一途径是你自己导出备份（且勾选了包含凭据），扩展不会上传或提供给任何其他方。
- 包含凭据的备份文件里有明文代理密码。请把它当作机密文件：不要放进公共或不可控的共享目录与同步盘，不再需要时及时删除。
- 出口 IP 检测会访问公共 IP 回显服务（ipinfo.io、icanhazip.com、ifconfig.me、ip-api.com），返回内容只有请求方 IP。检测仅在按下按钮时执行。
- 代理认证缓存预热会由扩展 service worker 经已配置的代理向保留且不公开解析的域名 `proxy-auth-warmup.invalid` 发送一次 `GET`；不附带账户或浏览数据，直连路由或无用户名账户不会发送。
- **帮助 → 检查更新** 只在你点击时访问 `api.github.com`，不会发送账户或浏览数据。
- PAC 脚本内联生成，不加载远程代码，符合 MV3 要求。
- `server/` 中的代理服务器仅供手动测试与开发使用。它是真实的代理：安装脚本在没有显式来源白名单时会拒绝运行，并且绝不应将其暴露为开放中继。

## 兼容性

- Chrome / Edge **120 或更高版本**（Manifest V3，以及用于代理认证的 `webRequestAuthProvider`）。较新的 Chrome 构建会忽略 `--load-extension` 开关，因此在 Chrome / Edge 中请手动加载已解压目录。
- 无构建步骤，也没有运行时依赖：扩展是纯 ES 模块，直接从 `extension/` 原样加载。
- 不支持 Firefox：扩展依赖 Chromium 的 `chrome.proxy` 行为。
- 界面目前支持简体中文与 English；其它浏览器界面语言回退到 English，繁体中文（`zh-Hant`）等中文变体当前也显示简体中文。

## 目录结构

```text
proxy-router/
├── extension/               # 可加载的扩展
│   ├── manifest.json
│   ├── icons/               # 16/32/48/128 px
│   ├── _locales/            # 扩展名称与描述的多语言文案（en、zh_CN）
│   └── src/
│       ├── background.js    # service worker：状态机、代理应用、消息 API
│       ├── lib/             # 纯模块：PAC、路由、状态、备份、串行队列、格式化
│       ├── popup/           # 工具栏弹窗
│       ├── options/         # 设置页（五个视图）
│       └── shared/          # i18n 运行时与词典、设计令牌、组件样式
├── server/                  # 可选的手动测试用代理服务器（Python 标准库）
├── scripts/                 # 安装/更新脚本、语法检查、图标生成、扩展打包
├── docs/                    # 完整手册
├── .github/workflows/       # CI
├── package.json
├── .gitignore · .gitattributes
├── README.md · README.zh.md
├── CHANGELOG.md · CONTRIBUTING.md · SECURITY.md
└── LICENSE
```

## 开发

```powershell
node --version   # 需 >= 20
npm run check    # 检查 extension/、scripts/ 下所有 JavaScript 文件的语法
npm run pack     # 构建 dist/proxy-router-extension-v<version>/
```

`scripts/pack.mjs` 在 `manifest.json` 与 `package.json` 版本不一致时拒绝构建，并打印产物中的每个文件。`scripts/check.mjs` 是 CI 使用的快速语法检查；CI 还会检查 Python 服务器、shell 安装脚本以及构建出的目录。

## 限制

- HTTP / HTTPS 代理认证仅支持 **Basic**。Chromium / Edge 的 SOCKS5 客户端不支持用户名 / 密码认证，SOCKS5 账户仅支持无认证代理，也不会保存任何凭据。NTLM、Digest 与 Kerberos 均未实现。
- 规则支持 IPv4 CIDR；IPv6 规则仅匹配精确地址，不支持 IPv6 CIDR。
- 未匹配默认走向只作用于自动模式。全局「直连 / 代理」模式忽略自动清单；全局「代理」模式下 localhost 也会走代理，除非存在直连站点绑定。
- 代理认证失败只在原路由上重试 3 次，之后保留浏览器自己的默认错误页；扩展不会自动切到直连。网站自己的 401 登录框仍交给浏览器。
- Chromium 不会把浏览器级请求（例如 Edge 内置新标签页）的代理挑战交给扩展的 `webRequest`。会话级的代理认证缓存预热可在凭据有效时避免启动弹框，但扩展无法拦截或重试这些请求本身。
- 站点规则基于 host（域名、通配符、IPv4 CIDR 或精确 IPv6）；路径与查询字符串会被忽略。
- 更改只对新连接生效。页面已建立的连接会保持原有路由，直到连接关闭。
- 出口 IP 检测需要能访问公共探测服务；会阻断这些服务的网络将得到检测失败的提示。
- 凭据以明文形式保存在本地（见安全说明）；只有在你勾选「包含凭据」并导出备份时，才会写入该文件。
- popup 快捷绑定使用的可注册域名判断基于内置的常见公共后缀表，而非完整的 Public Suffix List。未列入表中的多级后缀可能使绑定范围偏大；需要精确控制时，请在设置页手动绑定具体主机名。
- 无痕窗口需要在扩展详情页打开 **在无痕模式下启用** 开关；扩展配置的是常规代理作用域，开启该权限后无痕流量才会跟随同一套配置。

## 许可证

MIT —— 见 [LICENSE](LICENSE)。变更记录见 [CHANGELOG.md](CHANGELOG.md)；安全问题的报告流程见 [SECURITY.md](SECURITY.md)；贡献流程见 [CONTRIBUTING.md](CONTRIBUTING.md)。
