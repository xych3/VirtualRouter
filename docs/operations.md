[首页](../README.md) / 使用与排障 · [配置参考](routing.md) · [验收](testing.md)

# 使用与排障

## 网络准备

在 [Tailscale 访问策略](https://tailscale.com/kb/1018/acls)、设备入站设置和 Windows 防火墙中核对以下通信。仅允许可信对端通过 Tailscale 地址访问所需端口。无需在公网路由器上做端口映射。

| 用途 | 发起端 → 接收端 | 协议与目标端口 |
| --- | --- | --- |
| 状态与策略 | 成员 → 控制端 | TCP 19871 |
| 出口共享 | 已配对设备之间，双向 | TCP / UDP，每对派生一个端口，范围 21000–35999 |

数据端口由[身份模块](../src/identity.mjs)派生。这个范围描述端口可能取值。可在监控启动后用以下命令查看绑定到本机 Tailscale IPv4 的候选监听端口，结合所属进程核对，避免放开整个范围。

```powershell
$ip = tailscale ip -4
Get-NetTCPConnection -LocalAddress $ip -State Listen |
  Select-Object LocalPort, OwningProcess
Get-NetUDPEndpoint -LocalAddress $ip | Select-Object LocalPort, OwningProcess
```

## 添加或移除设备

别名由组内自行约定，首字符为小写字母，后续可用小写字母、数字和连字符，总长最多 16。保留名为 `local`、`best`、`best6`、`system`。每台设备最多添加 12 个对端。别名不决定角色，计算机名由本机从 Tailscale 读取。

**添加第三台设备**时先停止相关实例。按[首次配对](../README.md#快速开始)初始化新设备。若希望三台互为出口，在新设备导入两张旧卡，旧设备各导入一次新卡。原有配对无需重复导入。

```powershell
# 新设备
$a = Read-Host "Card from north"
$b = Read-Host "Card from west"
node src/setup.mjs join north $a $b
Remove-Variable a,b
```

控制端也必须与需要汇报的成员配对。更换控制端时，在每台电脑执行 `node src/setup.mjs join west`，前提是 west 为本机或已配对的设备。完成后分别检查配置并重新启动。

**撤销配对**时先停止双方实例。在 north 上执行 `node src/setup.mjs remove west`，在 west 上执行 `node src/setup.mjs remove north`。若一台设备离组，其他与它配对的设备也要删除对应记录。移除控制端前先指定新的控制端。必要时同步撤销网络访问策略。

## 读懂状态

- `tailnet up` 表示 Tailscale 可见。控制端依据最近约 16 秒内的报告判断路由实例是否在线。成员端的 `see control` 表示需到控制端查看完整状态。
- 面板中的 `MEASURE` 对应 `Devices.cmd` 的 `observe`，`ONLINE` 对应 `TUN`。失去控制连接后各机继续本地选路，面板汇总可能过期。
- `UP/s`、`DOWN/s` 是引擎速率，`CONN` 是连接数，`HITS` 是缓存命中数，`AGE` 是报告年龄。累计值包含探测和回环，同一流量可能在两端重复计数。请勿用于计费。
- 三个查询入口读取最近快照。`Sites.cmd` 不触发新探测。`Routes.cmd` 空表可能只是没有例外记录。

## 常见问题

| 现象 | 先检查 |
| --- | --- |
| `Already initialized` | 用 `node src/setup.mjs card` 查看现有卡。不要覆盖已有身份。 |
| `Physical NIC unavailable` | 检查物理网卡名称和 IPv4 地址。使用与初始化相同的 Windows 用户。 |
| `Unverified engine` | 对解压后的 exe 执行 `Get-FileHash .\sing-box.exe -Algorithm SHA256`，对照[校验值](../src/identity.mjs)。不要跳过校验。 |
| 控制端显示离线 | 确认控制端已启动、成员已配对、入站可达。在成员端用 `Test-NetConnection -ComputerName $controlIP -Port 19871` 检查控制端口，先给变量赋控制端的 Tailscale 地址。 |
| 状态同步正常，远端探测全失败 | 分别检查数据端口、防火墙、出口物理网卡及 DNS。控制通道和数据通道使用不同端口。 |
| 网站返回 403、405 或 429 | 站点可能限制 HEAD 请求或触发限流。用浏览器复核，再决定是否调整站点列表。 |
| 网站看到的 IP 与面板不符 | 检查浏览器代理、系统代理、其他 TUN、网卡绑定、IPv6 和例外缓存。上游也可能对不同目标分流。 |
| 网卡或路由残留 | 先运行 `Stop.cmd`。检查 `Get-NetAdapter -Name VirtualRouter0 -ErrorAction SilentlyContinue` 和进程归属。避免批量结束同名引擎。 |

切换模式前退出旧实例。强制终止后台进程可能跳过清理。远程操作时请保留独立管理路径。
