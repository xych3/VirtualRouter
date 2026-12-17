[首页](../README.md) / 测试与贡献 · [排障](operations.md)

# 测试与贡献

## 本地测试

在项目根目录用 Node.js 24 运行。无需真实配对卡。

```powershell
node --test --test-reporter=spec test/*.test.mjs
```

[测试用例](../test/router.test.mjs)覆盖出口评分与优先级、端点学习与过期、转发规则与探测认证、终端宽度、整屏配色、缩放与退出恢复和公开站点清单。测试通过只说明这些断言成立。

![一次本地测试的实际输出](images/tests.png)

## 双机验收

使用自己有权管理的两台设备。首次验收时保留独立管理路径，避免影响正在进行的工作。

| 步骤 | 操作 | 预期结果 |
| --- | --- | --- |
| 1 | 停止实例，分别运行 `node src/router.mjs --check` | 两端均显示 `Config OK` |
| 2 | 两端开启监控，在控制端运行 `Devices.cmd` | 两条新鲜报告，均显示 `observe` |
| 3 | 在成员端运行 `Sites.cmd` | 出现两个出口列，记录分站状态和总耗时 |
| 4 | 仅将成员端切换到自动路由 | 控制端看到 `TUN`，成员端看到 `VirtualRouter0` |
| 5 | 对同一获准测试的 HTTPS 目标分别建立 IPv4 和 IPv6 新连接 | 与目标服务的访问记录核对出口，IPv6 不可用时单独记录 |
| 6 | 若出现首包超时，使用无副作用的请求重试，运行 `Routes.cmd` | 符合规则的目标可出现失败出口、备用路径和剩余时间 |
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
- 更新图片时可在装有 Google Chrome 的 Windows 上运行 `node docs/render.mjs`。脚本调用真实布局函数并传入虚构数据，将测试命令的实际输出渲染为另一张 PNG。发布前逐张检查图片和新增测试名称。
- 发布前用 `git status --short` 和 `git diff --cached` 检查提交内容。仅包含项目源码、测试、公开站点清单、命令入口和文档。不要提交本地可执行文件或运行数据。
