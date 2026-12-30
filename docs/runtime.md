[首页](../README.md) · [完整性检查](security.md#启动完整性) · [测试与验收](testing.md)

# Windows 运行时

VirtualRouter 在 Windows x64 上运行。仓库提供源码和校验清单，需另行准备 Tailscale、Node.js 和 sing-box。使用已登录的 Tailscale 客户端，先确认配对双方能够互访。系统安装的 Node.js 可以留在原处，启动器从项目目录按固定路径加载。

## 下载与放置

下载以下上游项目的 Windows x64 构建。将压缩包解压至独立目录，只把两个可执行文件复制到下表的相对位置。`runtime` 目录中的多余文件、其他版本和重解析点可能导致启动器拒绝运行。

| 组件 | 官方下载 | 目标路径 |
| --- | --- | --- |
| Node.js | [24.24.0 · Windows x64](https://nodejs.org/dist/v24.24.0/win-x64/node.exe) · [官方摘要](https://nodejs.org/dist/v24.24.0/SHASUMS256.txt) | `runtime\2026.12\node.exe` |
| sing-box | [1.14.10 · Windows amd64](https://github.com/SagerNet/sing-box/releases/download/v1.14.10/sing-box-1.14.10-windows-amd64.zip) · [上游发布页](https://github.com/SagerNet/sing-box/releases/tag/v1.14.10) | `runtime\2026.12\sing-box.exe` |
| Tailscale | [Windows 客户端](https://tailscale.com/download/windows) | 按系统安装方式独立安装 |

`2026.12` 是此源码使用的运行时目录，与应用版本分别管理。实际文件以同一份源码中的 [runtime.sha256](../scripts/runtime.sha256) 为准。上游压缩包的摘要与解压后程序的摘要是两项不同的检查。

## 校验

在可信的源码根目录执行以下命令。先核对官方发布来源，再比较本地文件。启动器同时核对运行源码和脚本摘要。

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath .\runtime\2026.12\node.exe, .\runtime\2026.12\sing-box.exe
Get-Content .\scripts\runtime.sha256 | Select-String '  runtime/'
.\VirtualRouter.ps1 Check
if ($LASTEXITCODE) { throw 'Integrity check failed' }
```

如果摘要不符，请检查架构、版本、路径和换行设置。保留差异并重新取得可信副本。不要通过重建清单来接受来源不明的文件。通过后返回[快速开始](../README.md#快速开始)，继续源码测试和双向配对。

## 第三方组件

VirtualRouter 的 [MIT 许可证](../LICENSE)适用于本项目源码和文档。项目不在源码发布包中捆绑以下软件。分发包含第三方组件的构建时，应单独核对相应版本的许可和附带声明。

- [Node.js](https://github.com/nodejs/node) · [许可与第三方声明](https://github.com/nodejs/node/blob/main/LICENSE)
- [sing-box](https://github.com/SagerNet/sing-box) · [上游许可](https://github.com/SagerNet/sing-box/blob/v1.14.10/LICENSE)
- [Tailscale](https://tailscale.com/) · [开源客户端代码与许可](https://github.com/tailscale/tailscale/blob/main/LICENSE) · [服务条款](https://tailscale.com/terms)
