**简体中文** · [English](README.en.md)

# Remotion

> **把 React 组件做成视频，改完画面或数据后可以重新渲染。**

从 DeepSeek Harness 中的 Remotion 模板开始，安排镜头、素材和音轨，在 Remotion Studio 检查每一帧。导出 MP4 时保留工程源码，后续可以继续改组件。需要 DSH `>=0.2.2-rc.1`。

[![npm](https://img.shields.io/npm/v/dsh-remotion)](https://www.npmjs.com/package/dsh-remotion) [![downloads](https://raw.githubusercontent.com/STARDUSTLC666/dsh-suite/npm-downloads/assets/dsh-remotion-downloads.svg)](https://www.npmjs.com/package/dsh-remotion) [![total downloads](https://raw.githubusercontent.com/STARDUSTLC666/dsh-suite/npm-downloads/assets/dsh-remotion-total-downloads.svg)](https://www.npmjs.com/package/dsh-remotion)

**[核心能力](#核心能力) · [安装](#安装) · [快速上手](#开始使用) · [完整说明](https://github.com/STARDUSTLC666/dsh-remotion/blob/master/docs/REFERENCE.zh.md)**

<picture>
  <source media="(prefers-color-scheme: dark) and (max-width: 640px)" srcset="https://raw.githubusercontent.com/STARDUSTLC666/dsh-remotion/master/docs/assets/intro/workflow-zh-mobile-dark.svg">
  <source media="(max-width: 640px)" srcset="https://raw.githubusercontent.com/STARDUSTLC666/dsh-remotion/master/docs/assets/intro/workflow-zh-mobile-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/STARDUSTLC666/dsh-remotion/master/docs/assets/intro/workflow-zh-dark.svg">
  <img src="https://raw.githubusercontent.com/STARDUSTLC666/dsh-remotion/master/docs/assets/intro/workflow-zh-light.svg" alt="在 DSH 里把 React 工程做成视频。 · 流程示意" width="100%">
</picture>

## 核心能力

| 模块 | 核心特性 |
| :--- | :--- |
| **OP-DSH 实体导演台** | 暗色实时监看屏（`16:9`/`9:16`/`1:1` + 时间码 `TC` + 24-LED 矩阵）、右侧机械参数条与底部可擦洗三轨时间轴；1 键切回经典「表单」 |
| **官方技能与模板库** | 内置 13 个官方 Remotion 技能（固定版本 `4.0.545`）与多场景模板，支持工程检索、素材上传排序与归档恢复 |
| **预览与本地渲染** | 一键准备受管理渲染环境，启动官方 Remotion Studio 核对动效，本机导出高清 MP4 并保留可编辑源码备份 |
| **统一外观与字体** | 兼容修订面向 DSH `>=0.2.2-rc.1`（rc1/rc3 服务验证，完整 UI 见兼容矩阵），内置 13 套明亮风格主题与 8 套中英双层字体（默认跟随风格专属字），跨插件实时同步 |

<details>
<summary>查看工作台实景截图</summary>

![Remotion workbench](https://raw.githubusercontent.com/STARDUSTLC666/dsh-remotion/master/docs/assets/intro/screen-zh.webp)

图片来自本地 DeepSeek Harness 验证环境的示例工程（8-Bit 像素主题），使用示例内容。

</details>

## 安装

在 DSH 桌面版「插件」面板安装 `dsh-remotion`，或使用命令行：

```bash
dsh plugin --profile desktop add dsh-remotion
```

网页版将 `desktop` 改为 `web`。从 0.13.8 起支持 DSH `>=0.2.2-rc.1`；rc.1/rc.3 宿主要求 Node `>=24.9.0`。安装、回滚与验收边界见 [升级指南](UPGRADE_GUIDE.md) 和 [兼容矩阵](COMPATIBILITY_MATRIX.md)。

## 开始使用

1. 首次打开可点 **标题卡、产品介绍或图文轮播**。已有工程时点「新建视频」，也可以打开工程继续编辑。
2. 填写标题，选择画幅和 3–30 秒的时长，编辑分镜脚本。导演台显示构图，可切换到表单精确输入。
3. 点 **保存并添加素材**。多图轮播每张至少两秒，字幕按页码排列。移动图片会立即保存，文字留在原页，上传的源文件保持不变。
4. 首次使用时在「环境」页准备渲染工具，保存后启动 Studio 核对动画、声音和背景视频。时长不足可按提示调整，再保存。
5. 停止 Studio 预览，核对导出摘要后开始渲染。完成后可以播放和下载 MP4。继续编辑时请核对成片修订号，旧版仍可从「导出记录」下载。工程库支持搜索、排序和归档恢复。

### 常用对话示例

> 制作一个 React 视频工程，先确认结构和文案，再用 Studio 预览，最后导出 MP4。

## 开始前要知道

- 首次使用需在「环境」页显式准备官方渲染环境；修改工程后需重新渲染成片。
- **技能与环境版本**：内置技能与受管理渲染器固定为 `4.0.545`（含 13 个官方技能与许可证导航）；插件更新不会改写已有用户工程及其依赖。
- 若桌面端已装 Node/npm 仍提示缺失，请检查启动 `PATH`（macOS Homebrew 常见 `/opt/homebrew/bin` 或 `/usr/local/bin`）后重启 DSH；详见 [使用说明](docs/USAGE.md) 与 [技能同步](docs/SKILL-SYNC.md)。

## 插件更新

在工作台或原生插件详情页底部检查更新。默认自动检查，**默认不自动安装**；Suite 管理的组件随整包更新。

## 文档与反馈

- [完整使用、配置与边界](https://github.com/STARDUSTLC666/dsh-remotion/blob/master/docs/REFERENCE.zh.md) · [更新记录](https://github.com/STARDUSTLC666/dsh-remotion/blob/master/CHANGELOG.md) · [验证历史](https://github.com/STARDUSTLC666/dsh-remotion/blob/master/docs/VALIDATION.md)
- 欢迎 Star、提交 [Issues](https://github.com/STARDUSTLC666/dsh-remotion/issues) 与 [PR](https://github.com/STARDUSTLC666/dsh-remotion/pulls)（反馈请附版本与复现步骤，并移除凭据）。

## License

[MIT](https://github.com/STARDUSTLC666/dsh-remotion/blob/master/LICENSE)

<a id="依赖与配置"></a>
<a id="技能与环境版本"></a>
