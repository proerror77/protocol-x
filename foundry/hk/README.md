# 香港试点 TocOperations 3.1.4

这是香港 MDN Foundry 0.3.0 的独立源码基线。上层目录的 3.4.x Workshop 演练包继续使用自己的安装流程。以下命令在仓库根目录运行，使用 Node 22.22.3 和项目 Python 环境。

```sh
node foundry/hk/build.mjs /tmp/toc-hk-new
node --test tests/hk-foundry.test.mjs
python -m pytest -q tests/test_hk_foundry_automate.py
python foundry/scripts/configure_automate_and_scenarios.py --dry-run
```

构建程序在临时目录编译 3.1.0，按顺序增加 ETA、路况复核、任务关联和回执校正。仅在最终三份文件的 SHA-256 与 2026-12-15 香港运行目录完全匹配后，才写入一个新目录。不会安装、更新数据库或触发外部效果。该版本保留历史处理逻辑，仅供版本恢复与本地核对，不能据此推断现场送达。

配置工具默认只输出离线计划。另行授权后显式使用 `--apply` 才会读取环境中的 Foundry 连接配置并尝试写入。用于香港合成接机活动，按身份创建缺失的两条工作流、三条启用规则和两个持久化方案。多个身份可通过 `--tokens-env` 指定逗号分隔的环境变量名称。方案动作只在对应 Scenario 内暂存，不审批、不合并。按名称识别已有定义，不覆盖同名项，也不修复已创建但未成功暂存动作的方案。失败后需核实原方案内容，不能凭名称判断暂存成功。
