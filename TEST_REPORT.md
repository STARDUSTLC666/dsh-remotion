# 测试与实际验收记录

日期：2026-12-02；Windows；Node 24.22.1；pnpm 11.7.0；修订 0.13.7-compat.rc1.1。

## 验证结果

最终执行 `pnpm test`：exit 0，157 项测试 / 155 通过 / 0 失败 / 2 跳过 / 0 cancelled；最后一次 runner 耗时 5699.5697 ms。包含本次新增 54 项。`pnpm run typecheck && pnpm run lint && git diff --check` 同批执行，exit 0。

| 检查 | 命令或环境 | 当前结果 |
| --- | --- | --- |
| 基线全套 | 原版 v0.13.7，node --test | 103 总计 / 101 通过 / 0 失败 / 2 跳过 |
| 依赖与锁文件 | pnpm install --frozen-lockfile --ignore-scripts | exit 0；最终冻结安装 Already up to date，锁文件一致 |
| TypeScript | pnpm run typecheck | exit 0；严格 tsc，未以 JS lint 冒充 TS 检查 |
| JavaScript lint | pnpm run lint | ESLint 10.16.0，exit 0；scripts/templates/test，TS 由 tsc 负责 |
| 构建 | pnpm run build | exit 0；tsc + build-client + build-updates |
| 真实宿主服务 | pnpm run test:host | 2 集成测试通过，rc1/rc3 各 13 内部检查，0 失败/跳过 |
| 全依赖通告 | pnpm audit --registry=https://registry.npmjs.org --json | exit 0；92 依赖；0 info/low/moderate/high/critical |
| 生产依赖通告 | pnpm audit --prod --registry=https://registry.npmjs.org --json | exit 0；9 依赖；全部通告计数 0 |
| 真实 MP4 | 官方 Remotion 4.0.545 + 独立测试目录 | PASS；实际 H.264 / 320×180 / 24fps / 72帧 / 3.000秒；ffprobe 与完整解码 exit 0 |
| 打包与安装产物 | npm pack + 隔离 npm install + 官方服务加载 | 299 文件；隔离安装 10 包 exit 0；包内模块 rc1/rc3 各 13 检查通过、0 失败/跳过；最终 SHA-256 见 dist/DELIVERY.json |

## 回归范围与先失败后修复证据

新测试覆盖 10 个读取/预览异步边界、16 个日志脱敏、20 个元数据/生命周期/路由契约、6 个导演台语义，以及 2 个官方宿主服务集成测试。新故障用例先在旧实现失败，再在生成 lib 上验证通过；未删除失败用例。

- JSON：超量立刻取消 producer，精确字节边界与多字节溢出，拒绝 scalar/array/null/损坏 JSON，取消挂起流；producer.cancel 永不结束时仍及时返回原始错误。
- 预览：挂起 fetch 的总 deadline、HTTP 非成功响应、成功 ready、取消、子进程已退出不返回假 ready；response.cancel 永不结束不拖住 readiness。
- 数据：缺失/数字/null/object/空串/非法日期的 updated；坏素材及 render 记录；不同 offset 的真实时间排序；读取坏项目不改变原始字节且新建工程正常。
- 生命周期：tool/route 第二项注册失败；disposer 抛错仍继续清理；cleanup hook 注册失败；晚到注入；多次 dispose；主/上传 route 都用 streaming。
- UI：title/product 一场景完整正文；slideshow 图片数与空行字幕位置；monitor/timeline/count/edit 语义保持。
- 原有测试：配置/偏好读写、锁与 revision 冲突、上传/素材顺序、归档/回收站、路径链接、Range/导出、CLI 成功失败取消、发布输入、技能来源、双语/客户端行为。

## 官方服务 fixture：真实层与限制

真实使用各版 @deepseek-ai/dsh-skill、dsh-tools、dsh-system-prompt、dsh-client-connection 与 @deepseek-ai/cordis 4.1.0。DSH_HOME 指向 .audit/runtime-fixture/rcN/.home。真实加载当前 lib/index.js；不挂载用户 profile。

每版 13 检查：ACTIVE、3 tools、13 skills、health ready、2 routes、streaming 契约、非 owner 403、独立 streaming JSON 200、卸载 tools/skills/routes 各归零、重载一次注册、重载后清理。最终主 JSON/上传均要求 streaming；不接受 buffered 通过。

一次性安装隔离依赖（只作用于 .audit）后运行：

~~~bash
npm install --prefix .audit/runtime-fixture/rc1 --ignore-scripts --registry=https://registry.npmjs.org @deepseek-ai/cordis@4.1.0 @deepseek-ai/dsh-skill@0.2.2-rc.1 @deepseek-ai/dsh-tools@0.2.2-rc.1 @deepseek-ai/dsh-system-prompt@0.2.2-rc.1 @deepseek-ai/dsh-client-connection@0.2.2-rc.1
npm install --prefix .audit/runtime-fixture/rc3 --ignore-scripts --registry=https://registry.npmjs.org @deepseek-ai/cordis@4.1.0 @deepseek-ai/dsh-skill@0.2.2-rc.3 @deepseek-ai/dsh-tools@0.2.2-rc.3 @deepseek-ai/dsh-system-prompt@0.2.2-rc.3 @deepseek-ai/dsh-client-connection@0.2.2-rc.3
pnpm run test:host
node scripts/host-compatibility.mjs rc1
node scripts/host-compatibility.mjs rc3
~~~

未安装 fixture 依赖时，普通 test 将明确跳过这两个集成用例；本次已安装并实际通过。官方服务包的传递依赖与锁文件保留在 .audit 测试证据，不进入产品安装包。

## 跳过项与未完成环境验收

原有两项 skip：Windows 创建文件符号链接返回 EPERM；独立仓库没有共享媒体开发源的 sibling checkout。均保持原用例与条件，没有关闭断言以求绿。另有完整桌面/profile/UI/updater 真实验收未执行，应与 test runner 的 skip 数分开理解。

当前桌面 GUI 地址的浏览器读取返回 WCU_POLICY_DENIED（该地址属于 DSH host）；没有通过换通道操作用户窗口，也没有安装替换活动插件。官方 shared handler 测试没有真实 HTTP 监听、认证凭据对象、profileContext、pluginManager 和 agents 组合，不能据此宣称完整端到端成功。

未做 macOS/Linux 回收站、长时压力、全部视觉主题/语言组合和全部模板媒体排列的真实渲染。

## 验证过程中的错误与处理

- 最初完整测试有两项交付失败：报告文件未生成；版本 regex 只接受三段数字。补交付文件，并改为严格 SemVer + 明确 compat.rc1 修订断言，保留无效格式约束。
- fixture 初次探针路径未带 /api，被官方连接服务正确挡住；修正测试路径后通过，非产品缺陷。
- 初选 ESLint 9.39.1 的开发链有 3 条 moderate 通告；固定 10.16.0 后重新审查全部依赖计数为 0。
- 首次打包的目标 dist 尚未创建，标准 `npm pack --pack-destination .` 已成功生成包；随后建立独立 dist 再打包。误用 `npm audit` 于 pnpm 工程时返回 ENOLOCK，未据此记为通过；使用与锁文件匹配的两条 `pnpm audit` 复查，均 exit 0，92/9 个依赖通告为 0。
- 镜像不支持 bulk audit 时没有写作通过；改为单命令官方 registry 验证，不改变系统配置。

## 产物与关键日志

最终完整测试、host JSON、打包文件列表与摘要在 dist 交付证据中；精确 Commit/摘要见 dist/DELIVERY.json。所有 counts 来自实际工具输出，不将静态分析计为运行测试。

## 真实渲染证据

隔离目录 `.audit/render-smoke` 的输入由当前 `lib/media-templates.js` 的 `validateFields` 与 `projectSources` 真实生成；title / landscape / 3 秒 / 无素材，JSX 再生成逐字节相同。安装 243 个局部依赖，@remotion/cli 与 remotion 4.0.545、React 18.3.1；使用已安装 Edge 158.0.4370.45，没有下载浏览器。

~~~bash
# cwd: .audit/render-smoke
npm install --ignore-scripts --registry=https://registry.npmjs.org --no-audit --no-fund
node node_modules/@remotion/cli/remotion-cli.js render src/index.jsx ManagedVideo final.mp4 --browser-executable="C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" --concurrency=1 --codec=h264 --scale=0.25 --log=verbose
ffprobe -v error -count_frames -show_entries format=duration,size,format_name:format_tags=comment:stream=codec_name,codec_type,width,height,pix_fmt,r_frame_rate,nb_frames,nb_read_frames -of json final.mp4
ffmpeg -v error -i final.mp4 -f null -
~~~

四条命令均 exit 0；Rendered 72/72、Encoded 72/72。最终 MP4 23,632 字节，SHA-256 `1e7cb3b241717814b1bdc66167b91d559c2e1958a6f22969a7c148948276fee3`。浏览器产生一条非致命 `QQBrowser user data path not found`，完整解码无 stderr。该实测覆盖生成标题模板到 MP4，不外推所有媒体组合、宿主 UI 或上传链路。复现脚本、局部锁文件及 JSON 证据保留在隔离目录，交付副本见 dist 下的 render-* 文件。

## 终审增量与更新策略验证

终审通过纯内存自定义流复现两个 cancel promise 永不结束的挂起边界：先红灯 8 通过 / 2 失败，再将请求与响应清理由 await 改为发起取消并捕获异常，10/10 通过；最终全套含这两项。该证据是独立的鲁棒性验证，没有宣称真实远程攻击链。

updates 0.2.11 的真实 policy/coordinator 内存探针：12/12 通过、0 失败（5 个 Node 进程各 exit 0）；覆盖真实上游 engines 条件 rc1 不兼容/rc3 兼容、默认自动关闭、稳定更新正对照、已装预发布阻止自动更新、inventory 来源版本、手动检查开关、source 分类。本地 file tarball 不进入 registry 更新；精确 registry pin 和自定义 tag 仍按 latest 候选策略，均未实际安装包或读取 profile 偏好。它们是测试进程的内存替身依赖，不与上述官方服务层集成测试混称。
