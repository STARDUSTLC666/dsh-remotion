# 安装、升级与回滚

`dsh-remotion@0.13.9` 支持 DSH `>=0.2.2-rc.1`。独立安装请使用 npm 的稳定版：

```bash
dsh plugin --profile desktop add dsh-remotion@0.13.9
```

Web profile 将 `desktop` 改为 `web`。Suite 用户通过整包更新，不要把同一组件额外安装为独立插件。此前安装本地兼容 tarball 的用户可通过插件管理器显式切换回 npm 来源；本地源码不会被自动替换。

升级前停止预览或渲染，备份目标 profile 配置和 `$DSH_HOME/data/dsh-remotion`；未指定 `DSH_HOME` 时数据位于 `~/.dsh/data/dsh-remotion`。此版不迁移工程、素材、revision 或成片，发现损坏记录时不覆盖原件。按宿主提示重新加载后，可运行 `remotion_health`，检查 13 个技能并打开一个示例工程。

回滚时保留升级后的工程副本并安装此前兼容的版本；rc.1 宿主可回滚到同样支持 rc.1 的 `dsh-remotion@0.13.8`。0.13.7 的宿主要求为 rc.3，不能作为 rc.1 的常规回滚版本。不要为回滚删除工程目录或覆盖其他 profile 的配置。

服务层兼容范围见[兼容矩阵](COMPATIBILITY_MATRIX.md)；原始兼容候选版的测试与官方 fixture 安装方法见[测试记录](TEST_REPORT.md)。
