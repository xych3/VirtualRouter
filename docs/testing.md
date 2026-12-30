[首页](../README.md) · [发布核验](release.md) · [排障](operations.md) · [安全与隐私](security.md)

# 测试与验收

## 检查源码

先按[快速开始](../README.md#快速开始)准备固定的 Windows x64 运行时。以下命令使用 Windows PowerShell。从仓库根目录执行，无需创建身份或添加对端。

```powershell
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File .\Test-Release.ps1 -SourceOnly
```

成功标记为 `VR_SOURCE_OK`。脚本要求 TAP 报告的用例总数与通过数均符合预期，失败、取消、跳过和待办都是零。添加或删除用例后要同步核对 [Test-Release.ps1](../Test-Release.ps1) 中的预期数。单独运行 `node --test` 时，缺少 `VR_ENGINE` 的集成用例会跳过。

| 范围 | 自动检查 | 另需验证 |
| --- | --- | --- |
| [源码与预览](../test/source.test.mjs) · [文件校验](../test/integrity.test.mjs) | 版本、相对链接、终端帧、PNG、运行摘要、入口固定值和异常副本拒绝启动 | 下载来源、NTFS 权限、Git 提交范围 |
| [控制通道](../test/mesh.test.mjs) · [选路](../test/pool.test.mjs) | 回环通信、心跳、退池、路径比较与选择器 | 跨设备遇到 NAT、分区与恢复时的体验 |
| [TCP 学习](../test/experience.test.mjs) · [规则更新](../test/live-rules.test.mjs) | 超时、迟到首包、历史过期、引擎规则重载 | 目标站点的实际响应、认证状态和业务语义 |
| [网卡守护](../test/guard.test.mjs) · [流量计量](../test/accounting.test.mjs) | 故障模拟、恢复条件、统计边界、历史排序 | 真实拔插、DHCP 变化、驱动行为和长时间采样 |
| [输入](../test/pointer.test.mjs) · [显示](../test/display.test.mjs) | 控制台事件、键鼠、窄屏、缩放和退出确认 | 不同字体、终端宿主和用户实际操作 |

### 检查本机配置

已有配对配置时执行下列命令。完整检查额外读取本机配置并调用引擎验证生成的配置，成功标记为 `VR_CHECK_OK`。两种检查都不会启动系统 TUN 或重启现有实例。

```powershell
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File .\Test-Release.ps1
.\VirtualRouter.ps1 Check
```

### 维护源码

在受信任的独立工作副本中审核改动。涉及运行源文件、校验器、包信息或内置站点时需要更新摘要。涉及面板布局或示例场景时也需要重新生成合成图。下面命令会修改工作树，不用于排除线上校验错误。

```powershell
& .\runtime\2026.12\node.exe .\docs\render.mjs
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File .\scripts\New-Manifest.ps1
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File .\Test-Release.ps1 -SourceOnly
```

检查 Git 已跟踪和未跟踪文件，核对清单、PowerShell 入口、PNG 与提交者元数据。从干净的源码副本重新验证，确认不依赖旁边的用户状态或未列入仓库的源文件。只有运行内容或校验基准变化时才需要维护脚本，单纯更新文档与图像无需重建运行清单。

### 更新界面图

[终端图集](console.md)使用固定时间、文档保留地址和虚构别名。维护者在 Windows 上使用 Windows PowerShell、System.Drawing、Consolas 和 Microsoft YaHei 字体。重新绘图无需运行路由、配对、访问 Tailscale 或截取桌面。

```powershell
& .\runtime\2026.12\node.exe .\docs\render.mjs
& .\runtime\2026.12\node.exe --test .\test\source.test.mjs
```

1. [场景](demo.mjs)调用正式的 `panelLayout` 与 `frame`，从终端输出读取裁剪、列宽、颜色和加粗。新增页面时补上输入数据、对应图解与 [Git 允许列表](../.gitignore)。
2. [生成器](render.mjs)将终端单元交给[绘制脚本](render.ps1)，写出 PNG 和 [captures.json](captures.json)。字体或系统绘图版本可能改变像素，逐张核对变化后再接受新摘要。
3. 自动测试独立重算帧和图片摘要，校验尺寸、允许的 PNG 数据块、图集覆盖及本地链接。测试不会自行改写基准。系统字体与窗口宿主仍需单独做交互验收。

### 交互验收

| 操作 | 预期 |
| --- | --- |
| 在流量页展开应用，滚动到后续项目，按 `F`、`Space` | 父项仍可定位，固定和冻结只改变查看方式。恢复画面后速率继续更新 |
| 选中代理并启用来源计量，展开再收起 | 入口按进程与会话逐层显示。收起后停止采样，入口不会再次记入网卡合计 |
| `H` 后切换周期，按 `T`，再回到实时 | 周期按采样范围显示，父项与出口分解不重复累加。实时位置可恢复 |
| 在连接页按 `/` 搜索，按 `Enter` 保留过滤，再查看详情 | 下方区分握手、候选域名与未知目标。退出详情和清除过滤各自生效 |
| 对比设置中的清除提示和普通视图的 `X`，两次都按 `Esc` | 两处均提示全部网络的 TCP 路径历史与回退缓存。取消后原记录仍在 |
| 退出独立只读窗口，再检查原主窗口 | 主实例继续转发。原主窗口按 `Ctrl+C` 后可先取消退出 |

## 双机验收

使用自己有权管理的两台设备。首次验收时保留独立管理路径，避免影响正在进行的工作。

| 步骤 | 操作 | 预期结果 |
| --- | --- | --- |
| 1 | 停止实例，分别运行 `& .\runtime\2026.12\node.exe src/router.mjs --check` | 两端均显示 `Config OK` |
| 2 | 两端开启监控，在控制端运行 `.\VirtualRouter.ps1 Devices` | 两条新鲜报告，均显示 `observe` |
| 3 | 在成员端运行 `.\VirtualRouter.ps1 Sites` | 出现两个出口列，记录分站状态和总耗时 |
| 4 | 仅将成员端切换到自动路由 | 控制端看到 `TUN`，成员端看到 `VirtualRouter` |
| 5 | 对同一获准测试的 HTTPS 目标分别建立 IPv4 和 IPv6 新连接 | 与目标服务的访问记录核对出口，IPv6 不可用时单独记录 |
| 6 | 若出现首包超时，使用无副作用的请求重试，运行 `.\VirtualRouter.ps1 Routes` | 符合规则的目标可出现失败出口、备用路径和剩余时间 |
| 7 | 两端正常退出 | 虚拟网卡释放，原网络恢复 |

以下命令只显示状态码与耗时。`--noproxy '*'` 跳过 curl 应用代理，系统虚拟网卡仍可能接管连接。若需核实公网 IP，请使用自己控制的双栈服务查验，不要公开访问记录。

```powershell
$url = Read-Host "HTTPS test URL"
curl.exe -q -4 --noproxy '*' -sS -o NUL --max-time 10 -w "%{http_code} %{time_total}\n" $url
curl.exe -q -6 --noproxy '*' -sS -o NUL --max-time 10 -w "%{http_code} %{time_total}\n" $url
```

## 反馈问题

请提供版本、Windows 版本、运行模式、复现步骤、期望和实际结果。用虚构别名说明拓扑，保留必要的错误类型和 HTTP 状态码。提交选路变更时请附上可复现的测试用例。

- 不要上传配对卡、状态目录、原始日志、完整配置、SSH 文件、订阅地址、真实计算机名或网络标识。私钥由当前用户 DPAPI 保护，状态文件中仍有敏感信息。
- 发布前用 `git status --short` 和 `git diff --cached` 检查提交内容。仅包含项目源码、测试、公开站点清单、命令入口、文档和许可文件。不要提交本地可执行文件或运行数据。
