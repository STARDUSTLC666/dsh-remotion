# 安装、升级与回滚

适用修订：dsh-remotion 0.13.7-compat.rc1.1。基于上游 v0.13.7，独立本地预发布版本；未覆盖上游版本标识，也未发布至 npm。

## 当前交付状态

安装包包含 lib、13 技能、bundle patch、双 README 与审计文档。完整源码另以 Git 归档交付，包括测试、构建脚本及 pnpm-lock.yaml。dist/DELIVERY.json 记录最终 Commit 与各文件 SHA-256；dist/SHA256SUMS.txt 可用于校验。

当前已装的 0.10.5 和 DSH 主程序保持原样。本指南中的安装命令提供给用户执行；本轮没有对活动 profile 实施部署。

## 环境与保留数据

DSH 0.2.2-rc.1 或 0.2.2-rc.3，宿主官方要求 Node >=24.9.0；本次使用 Node 24.22.1。源码构建使用 pnpm 11.7.0。无需升级 DSH 来加载本修订。

插件数据根默认是 DSH_HOME/data/dsh-remotion，未设置 DSH_HOME 时为用户主目录 .dsh/data/dsh-remotion；包括 projects、archives、runtime 及生成成片。安装位置与数据目录不同。升级前停止渲染/预览并备份实际 DSH_HOME 下该数据根、profile 配置与旧插件安装包。自定义 DSH_HOME 必须沿用实际值；不要把默认路径当作已确认的用户数据位置。

工程 ID、字段、素材、render 记录与 revision 格式保持。修订新增的是读入时校验，不迁移、不覆盖原文件。损坏记录会列入 warning，应先复制保存再人工恢复；不要通过批量删除处理。

## 一条安装或升级命令

从交付目录运行，或使用这里的完整本机路径：

~~~bash
dsh plugin --profile desktop add "F:/dsh插件工作区/dsh-remotion-audit-20261202/repo/dist/dsh-remotion-0.13.7-compat.rc1.1.tgz"
~~~

CLI 语法来自两版官方插件命令定义。若使用 web profile，将 desktop 改为 web。图形界面也可选择本地 tarball；不要选择 registry 的最新版来代替这个本地兼容包。

安装后按宿主提示重新加载插件或重启 DSH；已载入模块不会因源码目录变化自动替换。检查 13 技能、remotion_health、project/render 工具及侧栏工作台，再用复制的示例工程验证读写、Studio 与导出。完整桌面 UI/profile 仍需这个安装后的验收步骤，服务 fixture 的通过不替代它。

## 更新与版本语义

- 0.13.7-compat.rc1.1 是 SemVer 预发布修订，保留上游基线，避免冒充 0.13.8 或覆盖 v0.13.7 标签。
- 更新 facade 与原接口保留。使用本地 tarball 安装时，updates 0.2.11 将 source 归为 local，不参与其 registry 检查或手动更新；后续兼容修订应沿本地 tarball 方式升级。
- 即使 source 为 registry，自动安装默认关闭，已装 compat 预发布版本也会被自动策略排除。当前上游 0.13.7 要求 rc3，在 rc1 上被兼容检查阻挡；未来升级宿主并手动安装上游稳定版可能替换本修订，应先复查兼容矩阵。精确版本或自定义 dist-tag 不等于更新锁。
- 内置 Remotion 仍固定 4.0.545，现有 runtime/project lockfile 保持原状。
- 不执行 npm publish，不推送远程，不强制升级宿主，不删除现有插件数据。

## 从源码复现

~~~bash
pnpm install --frozen-lockfile --ignore-scripts
pnpm run typecheck
pnpm run lint
pnpm test
pnpm run test:host
mkdir -p dist
npm pack --pack-destination dist
~~~

host fixture 的一次性依赖安装与可跳过条件见 [TEST_REPORT.md](TEST_REPORT.md)。构建产物由源码生成；不直接编辑 lib。

## 回滚

停止当前渲染/预览，卸载或用插件管理器替换本修订，然后安装事先保留的旧版本 tarball 或原先确定的版本。恢复备份配置，重新加载 DSH。整个过程保留媒体数据根，不将卸载插件与删除工程混为同一操作。

源码回退可新建 worktree 指向 71bed8ff73e405690dc89206fb92298c2ac05076，再构建原版；该原版声明 rc3 最低版本，在 rc1 中仍会有版本门槛。不要直接 reset 用户当前工作区或覆盖未提交代码。

如果新版本已写入工程，优先保留升级后的完整数据副本，再选择恢复升级前快照，避免回滚时丢失新内容。
