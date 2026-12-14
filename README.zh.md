# Proxy Router

[![CI](https://github.com/sorbte/proxy-router/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/sorbte/proxy-router/actions/workflows/ci.yml)
[![Manifest V3](https://img.shields.io/badge/Manifest-V3-0B1F8C?logo=googlechrome&logoColor=white)](#兼容性)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D20-339933?logo=node.js&logoColor=white)](https://nodejs.org/)

一个 Chrome / Edge（Manifest V3）扩展，可将浏览器流量路由到多个 HTTP / HTTPS / SOCKS5 代理，并支持按站点规则覆盖全局模式。

- **三种全局模式**：自动、直连与代理。点击工具栏图标即可切换，代理配置立即生效。
- **多个代理账户**：可添加任意数量的 HTTP、HTTPS（TLS）或 SOCKS5 账户，指定其中一个为默认账户，并可按需为每个账户设置用户名和密码。
- **站点绑定**：可将站点绑定为直连，或绑定到指定账户。站点绑定始终优先于全局模式。弹窗（popup）中的快捷绑定作用于可注册域名，因此同级子域名会继承同一路由。
- **自动模式清单**：在自动模式下，清单内的域名走默认账户，其余全部直连。可批量添加规则、从文本文件导入，或导出清单。
- **本地流量保持直连**：除非关闭该选项，回环与内网地址在所有模式下都会绕过代理。
- **出口 IP 检测**：按当前页面实际使用的路由，测量该页面真实的出口 IP，随后恢复原有的代理配置。
- **工具栏状态跟随当前页面**：图标、徽标与提示显示当前标签页实际生效的路由（站点绑定或全局模式），而不只是全局模式。
- **配置自愈**：service worker 会在启动、安装/更新以及每次被唤醒时重新应用代理设置，回读生效值，并在其他扩展或企业策略接管时给出提示。
- **备份与恢复**：把全部账户、站点绑定、自动模式清单与各项设置导出成一个 JSON 文件，在另一台电脑上导入即可还原。导入前会校验备份格式、数据版本与导出时的扩展版本，先给出内容预览，并为被替换的配置保留一键撤销。
- **状态仅保存在本地**：账户、绑定与规则存放在 `chrome.storage.local`。不会同步或上传任何内容，也没有遥测。

[English](README.md) · [完整手册（英文）](docs/DETAIL.md)

## 工作原理

```mermaid
flowchart LR
  POPUP["popup<br/>模式 · 当前站点 · 出口 IP"] -->|消息| SW["service worker<br/>唯一写入方"]
  OPTIONS["设置页<br/>账户 · 绑定 · 规则"] -->|消息| SW
  SW <--> STORE[("chrome.storage.local")]
  SW -->|应用 · 回读| CHROME["chrome.proxy"]
  CHROME -->|无绑定| FIXED["direct 或 fixed_servers<br/>附带本地直连列表"]
  CHROME -->|有绑定或自动模式| PAC["内联 PAC<br/>绑定 &gt; 全局模式"]
```

service worker 是唯一的写入方。popup 与设置页从不直接改动代理设置或已存储的状态，而是调用消息 API。这样在两个视图同时打开时仍保持单一数据源，并且每次写入都经过同一个串行队列——唤醒时的 `reconcile()` 无法覆盖用户刚刚保存的绑定。

代理设置值本身保持精简：

- 无账户 → `direct`；
- 无站点绑定且不是自动模式 → `direct`，或使用默认账户的 `fixed_servers`；本地直连开关打开时，会把本地/内网地址写入 Chrome 原生的 bypassList；
- 其他情况 → 内联 `pac_script`，逐个主机名解析：本地直连优先，其次站点绑定，再次全局模式，再次自动模式清单，最后直连。

## 快速开始

```powershell
git clone https://github.com/sorbte/proxy-router.git
cd proxy-router
```

1. 打开 `chrome://extensions`（Edge：`edge://extensions`），启用 **开发者模式**。
2. 选择 **加载已解压的扩展程序**，选中 `extension/` 目录。
3. 将 **Proxy Router** 固定到工具栏。
4. 点击图标，打开 **设置**，添加第一个代理账户，并设置全局模式。

扩展**不预置任何代理服务器**。全新安装后处于直连模式：popup 显示空状态，在添加账户之前所有流量都保持直连。添加第一个账户后，该账户即成为默认账户，「自动」与「代理」模式也随之可用。

可选：`npm run pack` 会在 `dist/proxy-router-extension-v<version>/` 中生成一份可直接加载的副本。

## 更新（保留设置）

Chrome / Edge 不会自动更新“已解压”的扩展。因此 Proxy Router 采用**固定目录更新**：首次安装到一个固定文件夹，之后只替换该文件夹里的文件并点 **重新加载**。扩展 ID 与 `chrome.storage.local`（代理账户、站点绑定、自动模式清单）保持不变，不需要重新配置。

**Windows**

```powershell
# 首次安装；随后在 chrome://extensions 里加载脚本打印出的目录
.\scripts\install.ps1

# 后续更新：GitHub 最新 Release
.\scripts\install.ps1

# 或使用离线包更新
.\scripts\install.ps1 -Source .\proxy-router-extension-v1.2.0.zip
```

**Linux / macOS**

```bash
./scripts/install.sh                                                    # GitHub 最新 Release
./scripts/install.sh --source ./proxy-router-extension-v1.2.0.zip       # 离线包
```

脚本会下载最新 Release 附件（或使用本地 zip），校验 SHA256，替换固定目录中的文件，并打印下一步操作。之后打开 `chrome://extensions`，对 Proxy Router 点 **重新加载**。**不要“移除/卸载”扩展**——卸载会清空扩展的本地设置。

扩展内也提供入口：**设置 → 帮助 → 检查更新**。点击后会访问 GitHub Release API、比较版本；有新版本时显示更新说明并打开 GitHub Release 页面，已是最新时只提示当前已是最新。Chrome / Edge 仍不允许已解压扩展替换自身文件，因此请从 Release 页面下载更新包，运行更新脚本（或把 zip 解压覆盖到当前加载目录），再点重新加载；扩展 ID 与已保存的设置都会保留。

- Windows 默认目录：`%LOCALAPPDATA%\ProxyRouter`
- Linux / macOS 默认目录：`${XDG_DATA_HOME:-$HOME/.local/share}/proxy-router`

如果你之前是从其它目录加载的扩展，首次运行时可把该目录传给脚本（`-InstallDir` / `--dir`）；目录路径不变，现有数据就能保留。

**手动更新**：用新版本文件覆盖你最初加载的那个目录（保持目录路径不变），然后在 `chrome://extensions` 点重新加载即可；把 Release zip 解压覆盖到同一目录也可以。
Release 与附件：<https://github.com/sorbte/proxy-router/releases>

## 使用说明

扩展界面为**简体中文**。以下小节描述界面上的各个区域。

### 弹窗（popup）

- **全局模式** —— 为没有站点绑定的流量选择自动 / 直连 / 代理。
- **当前站点绑定** —— 当前标签页的 host。可选择无绑定 / 直连 / 代理。选择代理会打开账户选择器：第一项为 **走默认**（跟随默认账户），其余为已配置的账户。快捷绑定覆盖可注册域名，因此在 `www.example.com` 上建立的绑定同样作用于 `mail.example.com`。
- **当前页面路由** —— 当前页面实际使用的路由，包括原因（站点绑定、清单命中、全局模式）与所用账户。
- **检测出口 IP** —— 通过当前页面的路由（直连或绑定的账户）发出探测，报告出口 IP 与延迟，随后恢复原有配置。
- **空状态 / 不支持的状态** —— 诸如 `chrome://settings` 的页面无法绑定；站点卡片会给出提示，全局模式仍可正常使用。

### 设置页（options）

单页包含五个视图，可从侧边栏或菜单栏进入：

| 视图 | 内容 |
| --- | --- |
| 代理账户 | 添加 / 编辑 / 删除账户（名称、协议、服务器地址、端口、可选的用户名和密码），选择默认账户 |
| 站点绑定 | 列出并删除绑定，手动添加绑定（域名 → 直连或某个账户） |
| 自动模式清单 | 规则列表，支持逐条删除、批量添加、`.txt` / `.csv` 导入、`.txt` 导出、重复项实时计数与空状态 |
| 全局与高级 | 模式卡片、本地网络绕过开关、PAC 预览、恢复默认设置 |
| 备份与恢复 | 导出全部配置（可不含凭据）、带版本校验与预览的导入、撤销上一次导入 |

删除类操作会要求确认；校验错误、保存结果与代理应用错误均在页面内显示。

### 备份与恢复

「备份与恢复」用于在多个配置文件或多台电脑之间迁移整套配置。

- **导出**：把全部账户、站点绑定、自动模式清单、全局模式与高级选项写进一个 UTF-8 JSON 文件，文件名形如 `proxy-router-backup-v<版本>-<yyyymmdd-hhmm>.json`。默认包含账户用户名与密码，否则迁移后需要认证的代理会连不上；取消勾选可导出不含凭据的副本。文件是纯文本，请按密码的谨慎程度保管。
- **导入**：先解析文件并给出预览——来源版本、数据版本、导出时间、内容统计、将恢复的模式与默认账户、校验状态，以及每条异常提示，确认之前不写入任何内容。格式版本或数据版本高于当前扩展时拒绝导入并提示先升级；数据版本更低则自动迁移；校验值不一致只给出警告；无法识别或非法的条目会被丢弃并提示。
- **撤销**：覆盖之前会把当前配置保存为单槽快照。点「撤销导入」可用它恢复一次，随后快照自动清除；如果快照写入失败，导入会被取消，保证始终存在恢复路径。

### 规则与匹配

| 规则 | 匹配 |
| --- | --- |
| `example.com` | `example.com` 及其全部子域 |
| `.example.com` | 同上 |
| `*.example.com` | 仅子域（不含根域） |
| `*keyword*` | 对整个 host 做通配符匹配 |
| `*` | 所有 host |
| `# comment` | 忽略 |
| `https://foo.com/path` | 提取其中的 host（`foo.com`） |

站点绑定比全局模式更具体；在多个绑定之间，更具体的规则优先：`mail.example.com` > `example.com` > `*.example.com` > `*`。根域绑定同时覆盖根域与全部子域，因此优先于只覆盖子域的 `*.根域` 通配绑定。开启本地直连时，本地/内网地址会在匹配站点绑定之前就直连。

Chromium 要求 PAC 数据为纯 ASCII，因此非 ASCII 规则在编译前会转换为 Punycode；无法转换的规则会被丢弃，而不会导致整个 PAC 脚本失效。

## 安全说明

- 扩展请求 `proxy`、`storage`、`tabs`、`webRequest` 与 `webRequestAuthProvider` 权限，以及 `http://*/*` 和 `https://*/*` 主机权限。`webRequest` 监听器只应答代理认证挑战（`isProxy`），不读取也不修改页面内容。
- 账户、绑定与规则保存在 `chrome.storage.local` 中，该存储不会同步。代理密码以明文形式保存在这一本地存储中。凭据只会发送给发起认证挑战的已配置代理；离开扩展的唯一途径是你自己导出备份（且勾选了包含凭据），扩展不会上传或提供给任何其他方。
- 包含凭据的备份文件里有明文代理密码。请把它当作机密文件：不要放进公共或不可控的共享目录与同步盘，不再需要时及时删除。
- 出口 IP 检测会访问公共 IP 回显服务（ipinfo.io、icanhazip.com、ifconfig.me、ip-api.com），返回内容只有请求方 IP。检测仅在按下按钮时执行。
- **帮助 → 检查更新** 只在你点击时访问 `api.github.com`，不会发送账户或浏览数据；这是扩展除出口检测外的唯一外部请求。
- PAC 脚本内联生成，不加载远程代码，符合 MV3 要求。
- `server/` 中的代理服务器仅供手动测试与开发使用。它是真实的代理：安装脚本在没有显式来源白名单时会拒绝运行，并且绝不应将其暴露为开放中继。

## 兼容性

- Chrome / Edge **120 或更高版本**（Manifest V3，以及用于代理认证的 `webRequestAuthProvider`）。较新的 Chrome 构建会忽略 `--load-extension` 开关，因此在 Chrome / Edge 中请手动加载已解压目录。
- 无构建步骤，也没有运行时依赖：扩展是纯 ES 模块，直接从 `extension/` 原样加载。
- 不支持 Firefox：扩展依赖 Chromium 的 `chrome.proxy` 行为。

## 目录结构

```text
proxy-router/
├── extension/               # 可加载的扩展
│   ├── manifest.json
│   ├── icons/               # 16/32/48/128 px
│   └── src/
│       ├── background.js    # service worker：状态机、代理应用、消息 API
│       ├── lib/             # 纯模块：PAC、路由、状态、备份、串行队列、格式化
│       ├── popup/           # 工具栏弹窗
│       ├── options/         # 设置页（五个视图）
│       └── shared/          # 设计令牌与组件样式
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

- HTTP / HTTPS 代理认证仅支持 **Basic**；SOCKS5 使用用户名 / 密码认证。NTLM、Digest 与 Kerberos 均未实现。
- 站点规则基于域名；路径与查询字符串会被忽略。
- 更改只对新连接生效。页面已建立的连接会保持原有路由，直到连接关闭。
- 出口 IP 检测需要能访问公共探测服务；会阻断这些服务的网络将得到检测失败的提示。
- 凭据以明文形式保存在本地（见安全说明）；只有在你勾选「包含凭据」并导出备份时，才会写入该文件。
- popup 快捷绑定使用的可注册域名判断基于内置的常见公共后缀表，而非完整的 Public Suffix List。未列入表中的多级后缀可能使绑定范围偏大；需要精确控制时，请在设置页手动绑定具体主机名。
- 无痕窗口需要在扩展详情页打开 **在无痕模式下启用** 开关；扩展配置的是常规代理作用域，开启该权限后无痕流量才会跟随同一套配置。

## 许可证

MIT —— 见 [LICENSE](LICENSE)。变更记录见 [CHANGELOG.md](CHANGELOG.md)；安全问题的报告流程见 [SECURITY.md](SECURITY.md)；贡献流程见 [CONTRIBUTING.md](CONTRIBUTING.md)。
