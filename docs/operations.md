[首页](../README.md) / 使用与排障 · [配置参考](routing.md) · [验收](testing.md)

# 使用与排障

## 网络准备

在 [Tailscale 访问策略](https://tailscale.com/kb/1018/acls)、设备入站设置和 Windows 防火墙中核对以下通信。仅允许可信对端通过 Tailscale 地址访问所需端口。无需在公网路由器上做端口映射。

| 用途 | 发起端 → 接收端 | 协议与目标端口 |
| --- | --- | --- |
| 状态与策略 | 已配对成员之间，双向 | TCP 19871 |
| 出口共享 | 已配对设备之间，双向 | TCP / UDP，每对派生一个端口，范围 21000–35999 |

数据端口由[身份模块](../src/mesh/identity.mjs)派生。这个范围描述端口可能取值。可在监控启动后用以下命令查看绑定到本机 Tailscale IPv4 的候选监听端口，结合所属进程核对，避免放开整个范围。

```powershell
$ip = tailscale ip -4
Get-NetTCPConnection -LocalAddress $ip -State Listen |
  Select-Object LocalPort, OwningProcess
Get-NetUDPEndpoint -LocalAddress $ip | Select-Object LocalPort, OwningProcess
```

## 添加或移除设备

别名由组内自行约定，首字符为小写字母，后续可用小写字母、数字和连字符，总长最多 16。保留名为 `local`、`best`、`best6`、`system`、`web`、`direct-transfer`、`direct-learned`。每台设备最多添加 12 个对端。别名不决定角色，计算机名由本机从 Tailscale 读取。

**添加第三台设备**时先停止相关实例。按[首次配对](../README.md#快速开始)初始化新设备。若希望三台互为出口，在新设备导入两张旧卡，旧设备各导入一次新卡。原有配对无需重复导入。

```powershell
# 新设备
$node = (Resolve-Path .\runtime\2026.12\node.exe).Path
$a = Read-Host "Card from north"
$b = Read-Host "Card from west"
& $node src/setup.mjs join north $a $b
Remove-Variable a,b
```

控制端也必须与需要汇报的成员配对。更换控制端时，在每台电脑执行 `& .\runtime\2026.12\node.exe src/setup.mjs join west`，前提是 west 为本机或已配对的设备。完成后分别检查配置并重新启动。

**撤销配对**时先停止双方实例。在 north 上执行 `& .\runtime\2026.12\node.exe src/setup.mjs remove west`，在 west 上执行 `& .\runtime\2026.12\node.exe src/setup.mjs remove north`。若一台设备离组，其他与它配对的设备也要删除对应记录。被删除的设备若是首选协调端，配置会将首选值重置为本机。关联的有线配对同时删除。运行中的工作进程在下一次状态检查发现成员变化后会退出并由窗口重载，已有连接可能中断。需要立即停用时先停止服务并核对双方状态。必要时同步撤销网络访问策略。

## 读懂状态

[主窗口操作与统计口径](../README.md#交互面板)列出各页用途与限制。已授权设备正常上线、下线时，其他实例无需编辑名单。心跳与路径测试共同决定出口准入。路径列表可能保留本轮测到但未参与分流的候选，请按各地址族的星号核对。新的长期身份需要双向配对并重载相应实例。

- 选择某个出口后可查看计算机名、共享上行提示和协调角色。星号表示该地址族参与分流，其他可用路径作为后备。
- “流量”按来源和应用聚合，出口列可同时呈现多条路径。点左侧 `>` 查看组内连接，单击行选择，双击行展开或收起。按 P 选择路径操作，D 切换应用直连、I 切换 IP 直连，Y 确认。“连接”显示独立的全局明细。一个代理进程可能承载多个应用的连接。
- 默认每格滚轮移动一行。若无法使用鼠标，检查 `src/platform/console-input.ps1` 能否在当前用户控制台运行。输入辅助进程退出时会自动退回键盘。
- `.\VirtualRouter.ps1 Sites` 仅读取当前快照，`.\VirtualRouter.ps1 Routes` 空表表示摘要中暂时没有可展示的 TCP 路径记录。详细端点在本机路由主窗口查看。
- 在“流量”按 H 进入“历史”，提供最近 24 小时、7 天及 30 天的采样增量，按 T 切换时间分布。看到记录写入失败时检查本机用户目录权限及可用空间。停机间隔没有数据，覆盖时长可在合计行查看。详见[域名与统计范围](../README.md#域名与统计范围)。

## 常用设置

[查看设置页与操作图解](console.md#设置)。设置中可以分别为 IPv4 和 IPv6 指定出口、设置失效动作、调整图表量程和添加直连例外。[操作与边界说明](../README.md#按地址族选路)。

### 多网卡

在 `Start` 主窗口选择“检测多网卡”。[推荐逻辑](../src/routing/discovery.mjs)以 Windows 默认路由成本最低的接口为主卡，比较控制端和四个公共站点的结果。默认三轮，每卡共 15 个样本。检测步骤只给出建议。

1. 先确认两块物理网卡都有 IPv4 默认路由。主卡成本相同、主卡复测未通过、备用链路不合格或已有临时切换时，不会给出可应用的组合。
2. 核对中位耗时、P90、可用样本数和接口名。接收协商速率不等于公网下载速率。备用卡优先考虑不同的网络和稳定的可达性。两个不同的网络名也可能共用上游。
3. “应用主备并重载”会重新测量一轮并核对接口身份和网络。如果方案超过三分钟、网卡或配置已变，应重新检测。确认应用可能短暂中断现有会话。
4. 保留独立管理路径后再做故障演练。先记录默认接口和跃点数，再核对故障期间的出口与恢复后的优先级。不要在远程会话的唯一链路上直接禁用网卡。

```powershell
Get-NetIPInterface -AddressFamily IPv4 |
  Select-Object InterfaceAlias, ConnectionState, AutomaticMetric, InterfaceMetric
Get-NetRoute -AddressFamily IPv4 -DestinationPrefix '0.0.0.0/0' |
  Select-Object InterfaceAlias, RouteMetric, InterfaceMetric
```

### 升级与恢复

- 在独立工作副本验证来源、运行清单、版本和测试结果。私有备份应与工作树分开，留在原设备与原账户，包含原配置、可运行副本及配套运行时。
- 保持可用的替代出口。逐台正常退出，再替换经过审核的源码。保留用户状态目录与原身份。已有配对无需重复执行 `init`。若移动引擎，使用 `& .\runtime\2026.12\node.exe .\src\setup.mjs engine (Resolve-Path .\runtime\2026.12\sing-box.exe).Path` 重新验证并保存路径。
- 按[检查本机配置](testing.md#检查本机配置)验证，再恢复原来的 Monitor 或 TUN 模式。检查心跳、已配置的地址族与真实新连接后，再处理下一台。
- 失败时先停止新实例，保留诊断，恢复已经验证且相互匹配的完整源码、运行时和适用的同机备份。不要混用前后两版清单，也不要把另一台的身份文件复制过来。

## 常见问题

| 现象 | 先检查 |
| --- | --- |
| `Already initialized` | 用 `& .\runtime\2026.12\node.exe src/setup.mjs card` 查看现有卡。不要覆盖已有身份。 |
| `Physical NIC unavailable` | 检查物理网卡名称和 IPv4 地址。使用与初始化相同的 Windows 用户。 |
| `Engine digest changed` | 对解压后的 exe 执行 `Get-FileHash .\runtime\2026.12\sing-box.exe -Algorithm SHA256`，对照[校验值](../scripts/runtime.sha256)。不要跳过校验。 |
| 控制端显示离线 | 确认控制端已启动、成员已配对、入站可达。在成员端用 `Test-NetConnection -ComputerName $controlIP -Port 19871` 检查控制端口，先给变量赋控制端的 Tailscale 地址。 |
| 状态同步正常，远端探测全失败 | 分别检查数据端口、防火墙、出口物理网卡及 DNS。控制通道和数据通道使用不同端口。 |
| 网站返回 403、405 或 429 | 站点可能限制 HEAD 请求或触发限流。用浏览器复核，再决定是否调整站点列表。 |
| 网站看到的 IP 与面板不符 | 检查浏览器代理、系统代理、其他 TUN、网卡绑定、IPv6 和例外缓存。上游也可能对不同目标分流。 |
| 网卡或路由残留 | 先运行 `.\VirtualRouter.ps1 Stop`。检查 `Get-NetAdapter -Name VirtualRouter -ErrorAction SilentlyContinue` 和进程归属。避免批量结束同名引擎。 |

切换模式前退出旧实例。强制终止后台进程可能跳过清理。远程操作时请保留独立管理路径。

## 连接数异常排查

先对齐设备、时间和计数范围。物理网关的连接跟踪表可能覆盖多个客户端并保留待过期条目。Windows TCP 表含本地回环、虚拟接口和 TIME_WAIT。引擎的活跃连接按处理中的会话计数，一次经本地 SOCKS 中转的请求可能对应多条记录。不同表、不同时间的峰值不能相加。

在项目目录执行下列命令，每 5 秒采样一次，默认采样 12 次。使用配对用户即可，无需抓包或访问物理网关。

```powershell
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File .\src\platform\connection-audit.ps1
$dir = Join-Path $env:LOCALAPPDATA 'VirtualRouter'
(Get-Content "$dir\summary.json" -Raw -Encoding UTF8 | ConvertFrom-Json).flows
Get-WinEvent -FilterHashtable @{LogName='System'; Id=4227,4231; StartTime=(Get-Date).AddDays(-1)} -ErrorAction SilentlyContinue | Select-Object TimeCreated,ProviderName,Id
```

| 指标 | 解释与限制 |
| --- | --- |
| `opened` / `failed` / `elapsedMs` | 相邻样本间整机 TCP 主动打开和失败计数的增量以及实际间隔。首帧没有增量。 |
| `nicTCP` / `established` / `timeWait` / `synSent` | 按快照中出口接口的本地地址筛选。仅在 `nicMatched` 为真且 `summaryAgeSec` 足够小时解读，不代表网关连接跟踪条目。 |
| `maxSameEndpoint` | 当前出口上指向同一远端地址和端口的最大 TCP 条数。高值也可能来自代理复用同一服务器。 |
| `udpSockets` / `routerSessions` | 整机 UDP 本地端点数及本机引擎快照总会话数。一个 UDP 端点可以向多个目标发包。 |
| `flows.peerUDP` / `tunUDP` / `udpApps` | 对端进入的 UDP、TUN 进入的 UDP 及按进程类别聚合的数量。系统无法归属时记为 unknown。 |
| `observedTCP` / `observedUDP` | 相邻引擎快照首次观察到的会话数。两个采样点之间已结束的短连接会漏计。 |
| `stalePeerUDP` / `cleanupRequests` / `cleanupErrors` | 持续 5 分钟收发字节均未改变的本地出口对端 UDP、本轮进程累计成功提交的回收请求及失败数。核实回收效果需对照下一帧和系统端点。 |
| `peerNonLocal` / `dialLimited` / `probeBudget` | 对端入口出现非本地出口链的数量、TCP 握手失败触发的限频次数、一轮计划的探测任务数。前者持续非零需核查路由规则。 |

引擎每轮最多并发 4 个探测任务，每个执行槽在下个任务前等待 250 毫秒。连续触发的完整评估至少间隔 30 秒。TCP 开关对同一目的地址、端口和出口的连续握手失败作独立限制，5 秒窗口内 12 次失败后暂停至窗口结束。活动 UDP 会话及所有 TCP 都不会被空闲回收器主动关闭。可选的向日葵空闲回收规则见下节。UDP 回收每批最多 32 条，采样中断超过 10 秒时重新计时。

`connection-audit.jsonl` 位于用户状态目录，单份上限 256 KiB，保留一份轮转文件。面板将 `flow-burst` 和周期摘要写入原有 `events.jsonl`，单份上限 512 KiB，共保留三份。请勿上传整个状态目录，其中包含本机身份及私有配置。

## 远控软件固定本机出口

仅在需要的设备上编辑用户状态目录中的 `direct.json`，在现有 JSON 对象中加入 `"remoteApps": ["AweSun.exe", "RustDesk.exe", "ToDesk.exe"]` 并重启。可从这三个名称中任选，默认空数组。删除字段或清空列表即可恢复自动选路。保留原有的服务器、端口和学习策略。

- 常规模式下，由系统 TUN 识别到的上述进程所发起的 TCP 和 UDP 优先匹配绑定物理网卡的 `local` 出口。此规则在虚拟 DNS 劫持之后，在网页回退和 IPv6 选择器之前生效。没有原生 IPv6 时，固定本机出口的远控软件需要自行回落 IPv4。仅剩有线中继可用时停用此规则。
- 此规则保留 TUN 计数。它不会为目的 IP 设置影响其他应用的系统路由。经系统代理重建的连接可能显示为代理进程，无法识别进程的会话遵循默认路由。
- 向日葵 UDP 的空闲超时为 30 秒。如果引擎未按时回收，连续至少 35 秒无字节变化、从未收到回包且出口确认为本地的向日葵 UDP 会话才会进入后备回收队列。此限制不适用于 RustDesk、ToDesk 或 TCP。空闲超时不能阻止软件发起新的探测。
- 本地快照 `flows.remoteLocal` 和 `flows.remoteOther` 分别统计已识别的所选远控进程直接命中本地和其他路径的会话。两者都是零时，检查软件是否有活动公网流量。内网直连、Tailscale 内网和未进入 TUN 的连接不会在这里计数。仅通过数字判断远控是否正常可能产生误差。
