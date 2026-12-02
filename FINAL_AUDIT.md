# dsh-remotion 工程审计与 rc1 兼容修订

> 以下为 PR #3 兼容候选包的历史审计记录。稳定版 0.13.8 的安装与回滚说明见[升级指南](UPGRADE_GUIDE.md)。

审计日期：2026-12-02（Asia/Shanghai）。本地修订版本：0.13.7-compat.rc1.1。

## 结论与交付边界

已基于最新正式版开展源码审查、局部修复及双版本官方宿主服务验收。最终全套 157 项：155 通过、0 失败、2 跳过；真实标题模板 MP4 编码与解码通过。确认的 rc1 阻断是插件声明的 DSH 最低版本，不是 Tool output 或异步 Skills API 缺失。版本门槛修正之外，还修复了请求读取、预览超时、工程元数据、安装回滚及导演台语义问题，保留原技能、工具、模板、存储格式和更新 facade。此本地 tarball 会被共享更新器识别为 local，后续沿本地包方式升级。

rc1 与 rc3 均使用对应版本的真实 Cordis、SkillRegistry、ToolsService、SystemPrompt、HostConnectionService 完成注册、健康检查、权限检查、卸载与重载。该证据不等于完整桌面 profile、浏览器 UI 和更新协调器端到端验收。最终测试数字见 [TEST_REPORT.md](TEST_REPORT.md)；剩余边界见 [COMPATIBILITY_MATRIX.md](COMPATIBILITY_MATRIX.md)。

现有桌面插件仍是原来的 0.10.5；本次没有安装到用户 profile，没有改动 DSH 主程序，没有迁移或删除用户数据。兼容包为独立本地预发布修订，不代表上游正式发布。

## 来源与保护基线

- 上游：[STARDUSTLC666/dsh-remotion](https://github.com/STARDUSTLC666/dsh-remotion)。
- 正式发布：[v0.13.7](https://github.com/STARDUSTLC666/dsh-remotion/releases/tag/v0.13.7)。核对 Release、Tag、默认分支，均以正式标签为基线。
- 基线 Git Commit：71bed8ff73e405690dc89206fb92298c2ac05076。
- 隔离分支：compat/rc1-audit-20261202；原工作副本与本地配置保持原状。
- 原始下载位于隔离目录的 upstream/dsh-remotion-v0.13.7.zip；完整 Git 历史可回到上述基线。
- 原版测试：103 项，101 通过，0 失败，2 跳过；先记录基线，再写失败回归与修复。
- 最终提交和安装包、源码归档的 SHA-256 写入 dist/DELIVERY.json 与 dist/SHA256SUMS.txt，避免报告包含自身提交哈希形成循环。

## 目录与调用关系

| 模块 | 职责与依赖边界 |
| --- | --- |
| src/index.ts / cordis.patch.yml | Cordis 插件入口、skills/tools 注入、更新注册、工作台安装 |
| src/skill-bundle.ts | 内置技能解析、磁盘完整性检查、异步 registry 健康检查、健康工具 |
| src/media-workbench.ts | 请求保护、操作分发、后台任务、预览/渲染进程、路由与工具生命周期 |
| src/media-store.ts | UUID 与真实路径校验、锁与修订冲突、原子记录、素材/成片、归档及回收站 |
| src/media-templates.ts | 字段约束、固定渲染器版本、React 工程与模板生成 |
| src/media-runtime.ts（新增） | 有界 JSON 读取与可取消的预览就绪探测，独立于 DSH 上下文 |
| src/media-log.ts（新增） | 外部进程日志脱敏、ANSI 清理和单行长度限制 |
| src/npm-cli.ts / src/trash.ts | 固定参数的包管理器调用与平台回收站接口 |
| templates/client.js / templates/panels | ModuleLoader 客户端入口、主题/字体、侧栏与设置、导演台 |
| scripts / .github | 客户端与更新代码生成、上游技能同步、固定提交 Actions 发布验证 |
| skills | 13 个官方技能；Remotion 固定 4.0.545，257 文件来源与摘要逐一核对 |
| lib | 随包交付的编译产物；由 build 重新生成，不手工维护 |

调用主线：Cordis apply → 更新 facade + skill bundle + installMediaWorkbench → Connection owner route 或工具 → MediaWorkbench → MediaStore / 模板 → 固定 argv 子进程 → 有界日志与任务状态 → 客户端。存储与运行边界已通过两个小模块加深；避免为了两版同构 API 新增大量版本分支。

## 已确认问题与修复

| ID | 级别 | 修复前触发与影响 | 修复及证据 |
| --- | --- | --- | --- |
| COMPAT-1 | P1 | engines.dsh 要求 rc.3，rc.1 app-boot 将插件禁用 | 最低门槛改为 rc.1；官方两版服务契约各 13 检查通过；不是单靠改版本宣称兼容 |
| STAB-1 | P2 | 先 Request.text 再检查大小；主 route buffered 先在宿主分配请求体 | JSON 边读边限 16384 字节、10 秒、非阻塞取消 producer，防止自定义 cancel 永不结束；两条 route 均 streaming；media-runtime 与 host tests |
| STAB-2 | P2 | 预览轮询的 fetch 挂起时，迭代次数不构成真正总超时 | 总期限 90 秒、单次 1500ms、支持取消、检查 response.ok、释放响应体并检测 child exit |
| DATA-1 | P2 | updated 类型损坏导致列表排序抛错；时区偏移字符串按词法排序不等于时间排序 | 校验时间、素材和成片元数据；坏工程隔离且保留原字节；按 Date.parse 排序 |
| LIFE-1 | P2 | 部分注册失败或 disposer 抛错时，已注册工具/路由与工作台残留 | 逆序独立清理、安装失败回滚、清理幂等、晚到注入不注册；6 条故障注入回归 |
| UI-1 | P2 | title/product 按正文行生成假分镜，与实际 renderer 的一个完整正文场景不一致 | 两模板保留单场景完整正文；slideshow 跟随图片且保留空字幕位置；导演台回归 6 条 |
| HARDEN-1 | P3 | 日志的 Bearer、JSON 和多种 API key 形式未覆盖全部脱敏格式 | 独立脱敏模块，16 条带 canary 的回归；这是预防性加固，未观察到真实凭据泄露 |
| ENG-1 | P3 | 原工程无 lint 门禁与双版本真实服务回归 | 新增 ESLint 与 host test；严格 TypeScript 检查继续负责 TS，JS lint 范围和限制写入测试报告 |

P0：本次审计未确认。P1：1 项已修复。P2：5 项已修复。P3：2 项已落实。没有把 needs-validation 猜测计入漏洞数量。

## 架构、质量及异常处理

保持 MediaStore、模板生成和宿主注册边界。将可独立测试的读取/等待/日志逻辑从工作台抽出，而不是重写全部媒体引擎。原有工作台的宿主结构存在 any，风险通过真实服务契约与请求校验约束；本次没有声称已消除全部 any 或全部技术债。

注册失败保留原始错误，清理链继续回收其余资源。损坏工程产生独立 warning，不覆盖原始记录。重试与轮询均有界。已有锁、revision compare-and-swap、UUID/realpath 与导出白名单继续保留。任务取消仍经显式 job/cancel 生命周期管理；工具请求 signal 是否应联动后台任务需要产品所有权合同，尚无已确认缺陷。

## 依赖、构建与发布

运行依赖保持 @stardustlc/dsh-updates 0.2.11、fflate 0.8.3、proper-lockfile 4.1.2、yaml ^2.9.0；未批量升级。新增 ESLint 初选 9.39.1 的间接 glob/minimatch 有 3 条 moderate 通告，因此改用固定 10.16.0，重新 lint 和官方 audit 通过。最终全依赖审查 92 个依赖，已知通告 0；生产依赖 9 个，已知通告 0。该结果限于审查时的 advisory 数据库，不是不存在缺陷的证明。

构建保持 tsc → build-client → build-updates，生成可独立安装 tarball。技能同步检查路径、链接、来源摘要、随机 staging 与原子替换；release 工作流保留固定 SHA Actions、只读默认权限和显式 publish 开关。没有发布 npm、推送远端或改动 CI 凭据。

## 尚存验收边界

1. 完整 app-boot/profile loader、更新 coordinator 的 profileContext/pluginManager/agents 组合没有真实运行验收；对应接口完成源码检查。
2. 两版本客户端 ModuleLoader、layout/sidebar/settings slot 完成类型/源码比对，真实浏览器 UI、语言切换和主题刷新尚未验收。
3. 官方 Connection shared handler 的非 owner 403 已实测；HTTP 监听与 API token / 浏览器 cookie admission 全链路未测。
4. macOS/Linux 回收站、Windows 文件符号链接权限差异未做跨平台实测。
5. 实际 MP4 验收单独记录于 TEST_REPORT，不与模拟 CLI 测试混称。

## 后续维护与交付

升级、数据位置和回滚见 [UPGRADE_GUIDE.md](UPGRADE_GUIDE.md)。安全候选的排除依据见 [SECURITY_REPORT.md](SECURITY_REPORT.md)。最终差异由基线到交付提交的补丁提供。需继续保证共享媒体源同步时不覆盖本次兼容修复，并保留双版本服务测试。
