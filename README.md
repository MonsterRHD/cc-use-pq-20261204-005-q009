# 实验工作区准入台账

实验室值班人审核哪些实验可以借用隔离主机，以及何时可以把容量交给下一个实验。这个离线工具登记人工批准、主机与项目配额、工作区约束、现场观察和清理。实际主机编排、操作者身份确认和原始证据收集由可信操作环境负责。台账读取结构化摘要，不运行实验、联网或接触真实数据。程序中出现的镜像摘要、产物摘要和人员代号均可用合成数据。

使用 Node.js 22.23.4、内置 SQLite 和 SHA-256。通过 `node cli/workspace.mjs --help` 查看命令，用 `npm test` 跑测试、`npm run build` 核语法、`npm run acceptance` 办一次完整的合成实验、`npm run review-demo` 核验外地复核材料的合法证明/缺事实/撤回三种情形。所有输入时点使用 UTC 毫秒 ISO 格式，结果中的数字时间以 Unix 毫秒表示。JSON 输入可使用文件或 `-`（标准输入）。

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

## 外地独立复核的材料发放

同一台账还存着其他团队记录和不可外发的输入摘要：全站审计员的 `archive` 是完整原始前缀，直接转交即过度披露；事后摘几条又无法证明中间没有遗漏影响结论的差异。`review/` 与 `cli/review.mjs` 在原台账之上办理**指定项目、指定工作区、指定用途、具名外地复核人**的脱敏复核包，并用覆盖承诺让对方仅凭另行保管的原台账检查点就能检出任何关键事实的删除或替换。

生命周期全部登记进同一条哈希流水，原有的批准、审计、清理与容量工作不受影响：

| 操作 | 办理人 | 主要字段 | 规则 |
| --- | --- | --- | --- |
| `review-grant`（经 `workspace submit`） | 项目独立复核人 | `grant`、`project`、`run`、`party`、`purpose`、`facts`、`until`、`note` | 范围必须独立批准：办理人须是该项目 reviewer，且不是方案作者、不是工作区运行人；`facts` 从 `approval`、`profile`、`continuity`、`cases`、`cleanup` 五类中选取，分别对应批准、实际画像、观察连续、差异处置、清理结论 |
| `review-revoke`（经 `workspace submit`） | 原范围批准人或全站审计员 | `grant`、`reason` | 撤回具名票；撤回后该票不能再用于出具，重复撤回拒绝 |
| `review-issue`（由 `review pack` 内部登记） | 全站审计员 | `grant`、`issue`、`factRoot`、`factCount`、`ledgerThrough`、`ledgerRoot` | 票存在、未撤回、未过期；出具承诺追加为锚点事件 |

出具与核验命令：

```sh
# 审计员在台账侧出具：写出材料包与检查点两个文件
node cli/review.mjs pack DB.sqlite auditor 2026-12-04T01:41:00.000Z grant-aurora-01 issue-aurora-01 \
  aurora-review.json aurora-checkpoint.json
# 外地复核人在自己的隔离环境离线核验（不需要数据库、不需要台账在线）
node cli/review.mjs verify aurora-review.json aurora-checkpoint.json
```

材料包 `review-material-v1` 的可信结构：

- **检查点锚点**：`checkpoint = {position, head}` 是 `review-issue` 锚点事件在原台账的位置与链摘要，由可信渠道另行保管（与 `restore` 的检查点同口径）。包内附该锚点事件完整记录；核验时重算事件摘要并与检查点比对。
- **事实覆盖树**：每个获准关键事实是一个规范叶子（范围票、批准、脱敏画像、每条观察、连续性汇总、差异事项、清理结算），叶子哈希组成 SHA-256 Merkle 树，根 `factRoot` 写进锚点事件输入。删掉一条事实、改掉一个结论或重排叶子，重算根都与锚点承诺不符（错误码 `coverage_root`）。
- **原台账覆盖树**：出具时对台账全部事件的 `{position, digest}` 建第二棵 Merkle 树，根 `ledgerRoot` 同样写入锚点；每条事实带其来源事件位置与包含路径。核验时逐一验证来源事件摘要确实包含在锚点承诺的原台账前缀中（`ledger_proof`），但包内不携带任何无关事件内容。
- **脱敏与范围隔离**：输入卷摘要（`profile.inputs[].digest` 与批准清单中的输入摘要）替换为按出具编号隔离的键控承诺，仅保留 id、分级、只读属性供勾稽；其他项目/工作区/人员记录不作为叶子出现。批准与画像两处的脱敏承诺按输入 id 互相对应，画像证明 `proof` 与启动事件结果一致。镜像、产物、人员代号等合成句柄按既有约定保留。
- **结论重算**：核验器不只验包装，还从披露事实独立重算五项结论——批准人独立性与指纹；画像资源/镜像/受控输入约束与项目上限、主机分级/可擦除/获准镜像、批准窗口；观察 1..accepted 连续、退出为最后一条且证据一致，并重算 `profile_changed`/`overdue`/`unexpected_output`/`missing_output` 裁决；差异清单与观察裁决、事项开案/resolve 证据集合和退出引用一致；清理 `wipe=complete`、清理人独立于退出观察者与运行人、清理证据等于真实退出证据，结算 outcome 与差异/停止事实推导一致（如有已处置差异应为 `held`）。

撤回语义：`review-revoke` 只阻止撤回之后用旧票（`grant`）重新 `pack`（`grant_revoked`，且不产生文件）；已经交付的材料包是出具时点的离线快照，`verify` 不读取当前台账或撤回状态，撤回后仍可用原检查点验证当时约定的范围与锚点。发放、撤回与之后的正常审计、预约、清理都在同一哈希链上继续，`audit`/`verify-state` 与既有业务不受影响。

`examples/review-demo.mjs` 用本地合成名册（受控项目 `aurora` 与同台账其他团队 `helios`）从一次真实 `decide` 批准跑完整实验（含序号 2 画像偏差、开案、清理、resolve、`held` 结算），再办理 `review-grant` 与 `pack`，随后断言：合法包 `verified` 且五项结论正确；删除 cleanup 叶/删除一条观察/替换结算结论均为 `coverage_root`；伪造检查点为 `checkpoint_head`；撤回后旧票重领被 `grant_revoked` 拒绝；旧包撤回后仍 `verified`；台账 `audit` 持续 `verified` 且撤回后新预约成功。运行 `npm run review-demo` 可复现全部 27 项检查；`test/review.test.mjs` 覆盖授权独立性、篡改检出、撤回生命周期、链上留痕与 CLI 核验。
