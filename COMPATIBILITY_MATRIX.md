# DSH rc1 / rc3 兼容性矩阵

**0.13.8 正式版补充：** 两版宿主都按路径指定请求体模式。原有 `GET /workbench` 保留为 `buffered`（GET 无请求体），JSON 操作改走 `POST /workbench/actions`，素材继续走 `POST /workbench/upload`；两个 POST 都是 `streaming`。每次激活实际注册三条路由。正式版服务探针每版 14 项，包括创建工程、通过原有 GET 地址下载源码 ZIP；下表记录的是较早的候选版，不能用于推断正式版的路由数。

日期：2026-12-02。本地修订：0.13.7-compat.rc1.1。文中的 rc1/rc3 分别是官方包版本 0.2.2-rc.1 / 0.2.2-rc.3。

## 证据层级

真实服务：官方 npm 对应版本的 @deepseek-ai/cordis 4.1.0、dsh-skill、dsh-tools、dsh-system-prompt、dsh-client-connection；直接实例化官方服务，并加载当前 lib/index.js。没有以 mock 冒充这五项服务。Connection 使用官方 shared handler，没有绑定 HTTP 端口；认证对象和完整 profile manager 未构建。

静态：对应版本发布源码和 d.ts。模拟：工作台故障注入与 fixture CLI。未测：完整桌面 GUI/profile/updater end-to-end。不得将任意一层推断为更强的验收。

## 核心矩阵

| 审查项目 | rc1 | rc3 | 兼容性结论与证据 |
| --- | --- | --- | --- |
| 插件注册 | 真实服务 ACTIVE | 真实服务 ACTIVE | apply 与 skills/tools 注入均成立；基线 engines >=rc.3 会阻断 rc1，修订为 >=rc.1 |
| 生命周期 | 卸载、重载实测 | 卸载、重载实测 | 每次注册恰好 3 tools / 13 skills / 2 routes，卸载均归零；故障 disposer 单独模拟 |
| Tool API | 实际注册及 health execute | 实际注册及 health execute | output.schema/render 两版本都要求且插件原已提供；不是 rc3 新接口 |
| Skill API | 实际异步 list/get 健康检查 | 实际异步 list/get 健康检查 | skill-bundle 正确 await；13 技能全部 ready |
| API 路由 | 实测主/上传 streaming | 实测主/上传 streaming | Connection 支持 requestBody；JSON 边读限额生效所需契约成立 |
| 错误与权限 | 非 owner 返回 403 | 非 owner 返回 403 | 官方 shared route handler 实测；完整 token/cookie admission 仅静态 |
| 配置管理 | 官方默认 Config + 本地存储测试 | 同左 | 插件无新增 config schema；工程/偏好格式保持；完整 profile 持久化未测 |
| 上下文与依赖注入 | 官方 Cordis 服务可加载 | 官方 Cordis 服务可加载 | inject/effect/dispose 可用；没有证据支持 ctx.root 在 rc3 已删除 |
| UI 扩展 | 类型与源码一致性检查 | 类型与源码一致性检查 | ModuleLoader factory/require 与 keyed main、sidebar/settings list slot 保留；浏览器未测 |
| 更新接口 | 源码 + 内存策略/协调器 12 检查 | 同左 | updates 0.2.11 能力探测 updateBundle；file source 排除 registry 更新；完整 profile coordinator 未实测 |
| 文件系统与网络 | 插件原生 Node 接口 | 插件原生 Node 接口 | UUID/realpath/锁、固定 argv、Host/Origin 边界继续存在；端到端网络 admission 未测 |
| 依赖环境 | DSH Node >=24.9.0 | DSH Node >=24.9.0 | 当前 Node 24.22.1 实测通过；插件自己的较宽 Node engines 不降低宿主要求 |
| 启动与异常恢复 | 最小服务装载/卸载/再装载 | 同左 | 完整 app-boot gate 仅源码核实；没有改动宿主以强行加载 |

## 精确源码锚点

- 插件 package.json:80：修订后的 DSH engines；基线同字段在第 73 行为 >=0.2.2-rc.3。
- rc1 dsh-app-boot/lib/index.js:1094 与 :3111：宿主兼容门槛和禁用逻辑。
- 两版 dsh-client-connection/lib/index.js:30、:54：buffered 默认 300 MiB 并先读完整请求；:81：streaming 使用 Readable.toWeb、duplex half 与 abort；:89：未读完时关闭连接；:820：按路由/method 转发 requestBody 并限制 owner。
- src/media-workbench.ts:564、:566：两条路由均改为 streaming。
- src/skill-bundle.ts:173：await registry.get。
- rc1 dsh-client-modules/lib/types/client/manifest.d.ts:10：客户端模块工厂；dsh-client-ui-layout/lib/types/client/index.d.ts:54：layout slots。
- rc1 dsh-client-ui-sidebar/lib/types/client/contract/slots.d.ts:44、rc3 :63：侧栏 slot；settings/lib/types/client/contract/slots.d.ts:63：设置 slot。
- 官方两版 CLI package.json engines：Node >=24.9.0。

以上宿主参考资源在 workspace/_work 对应 rc1/rc3 发布包下，均仅只读。活动桌面进程的 app.asar 版本没有通过解包来源哈希复核，故不以缓存副本冒充活动 GUI 版本。

## 可重复验收

运行 pnpm run build 后按 [TEST_REPORT.md](TEST_REPORT.md) 安装隔离服务依赖，运行 pnpm run test:host。每个 release 有 13 项内部检查，总计 26；Node test wrapper 报告为 2 个集成测试。源码归档包括 scripts/host-compatibility.mjs 与 test/host-compatibility.test.mjs，隔离 node_modules 不分发。

支持结论限定为 rc1/rc3 已列出的服务层行为；package engines 的范围不代表对全部未来 DSH 版本已做实测。
