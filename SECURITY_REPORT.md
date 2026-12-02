# 安全审查与修复记录

日期：2026-12-02；基线 71bed8ff73e405690dc89206fb92298c2ac05076；修订 0.13.7-compat.rc1.1。

## 威胁模型与覆盖

入口包括 owner 工作台请求、工具参数、磁盘工程/素材/成片记录、上游技能包、npm 元数据、外部子进程日志与发布输入。渲染受管理的 React 工程本来就执行本地代码；没有将这一产品功能本身判定为命令注入。

审查覆盖全部核心 src、模板客户端、构建/同步/发布脚本、工作流、依赖与权限边界；13 个技能的 257 个文件逐一核对来源摘要。五个独立领域任务覆盖输入/执行、数据/泄露、认证/供应链、版本接口、生命周期/业务一致性。工具搜索用于定位，结论结合调用链和回归验证；CodeGraph CLI 缺失，因此使用普通源码工具而未伪称 AST 调用图完整。

## 已确认的修复与加固

| ID | 分类 | 级别 | 触发、保护与验证 |
| --- | --- | --- | --- |
| STAB-1 | 资源分配与请求边界 | P2 | owner JSON 请求先全量物化再限额；改 streaming + 16 KiB 累计字节限额 + 10 秒 + abort/cancel；超量 producer 非阻塞取消回归通过；自定义 cancel 挂起不拖住请求 |
| STAB-2 | 异步资源/超时 | P2 | fetch 挂起绕过迭代期限；总 deadline、单次 timeout 与响应体回收；挂起/失败/取消/child exit 回归通过 |
| DATA-1 | 不可信磁盘数据 | P2 | 损坏时间/素材/成片使列表崩溃；分项校验、坏工程隔离、原字节不变、正确时间排序 |
| LIFE-1 | 资源生命周期 | P2 | 注册失败与清理异常残留路由/工具；逆序独立回收、失败回滚、幂等及晚到注入检查 |
| HARDEN-1 | 日志脱敏 | P3 | Bearer、JSON、API key 与 URL 凭据形式加固；16 个 canary 回归，保留诊断且每行最多 1600 字符 |

P0 或可利用的任意远程代码执行、SSRF、路径逃逸、跨用户数据泄露，本次未确认。P2 资源项为已复现的稳定性问题；未证明远程未认证攻击链，不扩张为更高等级。

## 已排除候选与现有保护

| 候选面 | 观察到的保护 | 审计结论 |
| --- | --- | --- |
| SSRF | 任意用户 URL 未进入请求 sink；就绪探测目标由本地预览端口生成，更新 registry 有约束、重定向/体积/时间限制 | 未确认任意外联攻击链 |
| 命令注入 | spawn 固定 argv、模板/ID/素材校验；回收站原生参数路径限制 | 未确认不可信字符串进入 shell 求值 |
| 路径穿越及链接逃逸 | UUID 正则、lstat、realpath containment、素材扩展白名单、锁与修订号 | 现有回归保留；同权限本机竞态非新确认漏洞 |
| Origin 绕过 | guard + 宿主 owner-only admission；桌面 dsh-app://app 是显式产品来源 | 非 owner 403 官方服务已测；没有把桌面来源豁免误报为漏洞 |
| 自动更新强制替换 | 默认 autoInstall false；预发布版本额外的策略限制；检查阶段的版本/完整性与安装后版本核对 | 本地 tarball source 排除 registry 更新；真实策略/内存 coordinator 12 检查通过；完整 profile 未端到端验收 |
| 上游技能同步 | 身份/列表/摘要、路径/链接约束、随机 staging、验证后原子替换及回滚 | 257 文件比对 0 摘要差异；无已确认供应链篡改 |
| 发布输入注入 | 固定 SHA Actions、输入走 env、只读默认权限、显式发布开关、打包字节验证 | 源码审查与现有 release 回归通过；未执行发布 |

## Needs Validation

1. 完整 HTTP API token / Cookie admission、桌面 browserPeer 关联、owner 身份全链路没有真实监听验收；官方 shared handler 的非 owner 403 不能覆盖全部入口。
2. 更新 fallback remove/install 的 name/version 约束不等于包摘要全程绑定；实际是否构成可利用问题取决于宿主 installer/registry 的信任与验证，当前证据不足，不定严重度。
3. 工具 execute 的请求 signal 与独立后台 job 生命周期是否应联动，需要取消所有权合同；当前显式 job/cancel 正常，不凭参数未透传就断言泄漏。
4. 平台回收站、UNC、链接替换竞态与长期压力场景未完成多平台验证。

## 依赖审查

运行依赖版本未批量升级。新增 lint 初选 ESLint 9.39.1 的开发链带来 GHSA-g3hv-75wg-m249、GHSA-3g3m-2fjr-6pw4、GHSA-c859-jr93-m5j4 三条 moderate 通告；定位为 file-entry-cache → flat-cache → rimraf → glob/minimatch 开发链，随后固定 ESLint 10.16.0 并更新锁文件，未覆盖不兼容的间接主版本。

最终 pnpm audit --registry=https://registry.npmjs.org --json 返回 exit 0，92 个依赖，全部已知漏洞计数 0。生产模式 audit 9 个依赖全部计数 0。镜像 registry 不支持 bulk audit 的错误没有被当成无漏洞结果；使用官方 registry 单次命令，不改全局 registry。

该报告不包含凭据、用户媒体和个人配置。所有新测试使用合成 canary 和隔离数据。没有向外发布或推送审计结果。
