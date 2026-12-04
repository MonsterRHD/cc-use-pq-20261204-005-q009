# 实验工作区准入台账

实验室值班人审核哪些实验可以借用隔离主机，以及何时可以把容量交给下一个实验。这个离线工具登记人工批准、主机与项目配额、工作区约束、现场观察和清理。实际主机编排、操作者身份确认和原始证据收集由可信操作环境负责。台账读取结构化摘要，不运行实验、联网或接触真实数据。程序中出现的镜像摘要、产物摘要和人员代号均可用合成数据。

使用 Node.js 22.23.4、内置 SQLite 和 SHA-256。通过 `node cli/workspace.mjs --help` 查看命令，用 `npm test` 跑测试、`npm run build` 核语法、`npm run acceptance` 办一次完整的合成实验。所有输入时点使用 UTC 毫秒 ISO 格式，结果中的数字时间以 Unix 毫秒表示。JSON 输入可使用文件或 `-`（标准输入）。

## 权限和预约

全站审计员用 `init` 登记 `site`、`projects`、`hosts`、`people`。项目包含 `id`、`title`、`classification`（public 或 controlled）、`limit`（cores、memory、scratch）和 `maxMinutes`。主机含 `id`、`classification`、`capacity`、`erasable` 和获准镜像摘要 `images`。人员有 `id`、`roles`、`projects`、`hosts`。每个项目配置 author、reviewer、operator、observer、custodian、auditor；现场角色绑定主机。名册和台账应由可信人员保管。
`submit` 接受带 `kind` 的业务对象。原编号重试须使用同一身份和同一输入。

| 操作 | 主要字段 | 决定 |
| --- | --- | --- |
| propose | manifest（project、title、image、workingSet、minutes、inputs、resultClass、outputs） | 决定实验方案是否满足项目上限和受控输入要求 |
| decide | plan、fingerprint、decision、until、note | 独立批准具体版本，或退回 |
| reserve | plan、host、start | 在批准时段内同时校验主机和项目容量，签发工作区约束 |
| start | run、profile | 依据现场提交的完整工作区配置重新确认有效资格及容量 |
| cancel | run、note | 由原预约人关闭还未启动的预约 |
| stop-plan | plan、note | 取消待启用，将在用工作区转待停止及清理 |
| restrict-host、clear-host | host 和 reason，或 host、proof（report、runs）、note | 独立办理主机限制与恢复 |
| stop-input、release-input | project、digest、reason，恢复另需 proof | 暂停项目使用指定输入；恢复须有独立依据及旧工作区已结算 |

输入卷只读，字段含 id、digest、class、readOnly。输出项是代号；resultClass 为 summary 或 sealed。受控输入只进已批准的受控项目和可验清理的主机。临时容量按预约窗口校验，已启动工作区未结算期间视为仍占用，即使超过预计结束时间。晚开始不会自动延长预约。

## 现场观察和结算

- `observe` 由其他人员提交 `run`、`number`、`observed`、`profile`（约束摘要）、`event`（snapshot 或 exit）与 `artifacts`（每项包含 id、digest、bytes）。从 1 连续取号。可暂存距连续边界不超过 128 的乱序观察。退出必须最后，只有退出可附结果。锚点可用 `trace` 查询。批量 `observation-file` 指定 run 和 items，一批属于一个工作区及同一观察者，每项省略 kind 和 run。
- `cleanup` 登记 run、evidence（退出摘要）、observed、wipe（complete）及 note。清理人须独立于启动者与退出观察者，且所有观察已连续通过收录。差异需通过 `open-case`（run、summary）及 `resolve-case`（case、evidence、note）办理，差异产物仅留审计线索。由独立复核员用 `close`（run、note）结算。
- `review-result` 针对正常完成的摘要结果，字段为 run、manifest（已结算的排序产物列表的规范 JSON SHA-256）、decision（allow 或 hold）、until、reason。项目人员可查询当前许可的产物摘要。用 `withdraw-result`（run、reason）撤回。输入恢复不自动恢复在停用前出具的旧结果许可。

## 查询和保存

`query` 输入 `{view,input}`。支持 plan、run、runs、host、observations、case、trace、preview、calendar、input-impact、result、utilization 和 cleanup-queue。preview 校验特定预约窗口，calendar 比较可用主机的下一个候选窗口。这两个视图不占用容量。根据项目权限，在 run、observations、trace 和 cleanup-queue 可区分缺失观察、退出、待清理及待结算。
`as-known` 从明确日志位置重放过去的数据，`log` 分页列出处，`verify-state` 核业务引用的完整性。`audit` 重放批准、预约、观察和清理等操作，并校验流水摘要与物化状态。日志完整时可以用 `rebuild` 恢复物化状态。`archive` 保存受限大小的日志前缀；`restore` 仅写空库，且须用另行保管的检查点 `{position,head}` 核验。摘要可信范围依赖隔离存储和独立保存的检查点。
