# P2 · 数据集式评测 harness（2026-12-29）

VERIFICATION 待办里的 P2「No dataset-management eval harness」从 deferred 改为 built（薄的，刻意不引框架）。

## 做了什么

- `test/helpers/eval/dataset.ts`：用例在 JSON 里（期望什么，按工作流），工作在 TypeScript 里（怎么产出被评的东西），`supervisor.ts` 当裁判。`loadEvalDataset(path)`（zod 校验；版本不对、id 重复、没有期望文本、没有用例都报错，不会「少跑几条」）→ `bindEvalCases(dataset, tasks)`（用例没有任务、任务没有用例都报错）→ `runEvalDataset(cases, { generateText })`（逐条跑、逐条评；`run` 抛错算这条失败、分数为零，其余照跑）→ `renderEvalReportMarkdown(report, …)`（每条一行 + 被评的原文，失败不用重跑就能回看）。
- `test/helpers/eval/datasets/acceptance.json`：三条有 live 产物的用例（主动洞察两种模式、技能草稿一条），期望文本从两个 live 测试里的常量**原样**搬过来（脚本搬的；搬完对 `git show HEAD:` 的常量逐条比对，三条都 IDENTICAL）。
- `test/helpers/eval/acceptance.ts`：`acceptanceRecord(id)`。`insight-live-quality.test.ts` 与 `evolution-live-quality.test.ts` 的 `expected` / `artifactKind` 改从这里读，不再各存一份会漂移的副本。判题提示词因此一个字都没变：`expected` 逐字节相同，`artifactKind` 是同一个字面量。
- `test/helpers/eval/dataset.test.ts`：17 个单元测试，裁判用脚本（`dataset-unit-green.txt`）——真数据集读得出来、未知 id 报错并列出已有 id、坏文件拒绝、绑定双向报错、全过 / 一条低于阈值 / `run` 抛错 / 裁判读不出（fail-closed）/ 报告渲染。
- `AGENTS.md`（待办表、交付表、用法、剩余待办）与 `docs/ACCEPTANCE.md`（开头说明期望文本的唯一存放处）。

## 在真实模型上跑

拿 `.env` 里的 ZAI key（`ZAI_CODINGPLAN_KEY`，映射到测试读的 `ZAI_API_KEY`）跑了三次 evolution live 套件（判题文本换成从数据集读之后）：

| 次                                     | 结果 | 原因（日志里读到的）                                                                                                          |
| -------------------------------------- | ---- | ----------------------------------------------------------------------------------------------------------------------------- |
| 1（`eval-harness-evolution-live.txt`） | 4/5  | 三轮里的 `feishu-meeting-feishu-vc-search` 被判 quality 0.35、novelty 0.30（「触发词只是名义上覆盖中文」）                    |
| 2（`…-live-2.txt`）                    | 2/5  | API 秒失败：草稿落到兜底模板，裁判调用也失败；紧接第一次跑之后发起，疑为瞬时限流（随后单发探测 HTTP 200）                     |
| 3（`…-live-3.txt`）                    | 3/5  | 调试场景的草稿又是兜底模板（quality 0.40 / relevance 0.30 / novelty 0.10）；另一条被判 novelty 低（「没有特别有新意的角度」） |

结论：**套件今天不是稳定绿的**，原因是模型端——草稿生成对「调试」场景拿不到合格草稿而落回模板，裁判（同一个模型）对 novelty 卡得严——不是这次改的接线（判题提示词没变，草稿生成路径没动）。AGENTS.md 里「5/5 passed」的记录是 2026-08-22 的，四个月没复跑。要不要看草稿生成器的兜底、或裁判对「技能草稿」该不该评 novelty，留给操作者定。

没做 / 没验证：没有在 live 测试里用 `runEvalDataset` 跑整个数据集（两个 live 套件的产物要各自的夹具与管线，绑成任务表要改 live 测试的结构；harness 的那条路径只有单元测试盖着）；insight live 套件没跑（同一个裁判、同样的接线，evolution 已经说明模型端今天的状况）。

## 更正（2026-12-29 晚）

上面「原因是模型端——草稿生成对『调试』场景拿不到合格草稿而落回模板」这句**判错了**。接着查下去（`.goal/evidence/evolution-stability/README.md`）：调试场景连发 14 次，9 次模型答得完整，是解析器只认一种 frontmatter 写法把它们丢掉了；另有一层是并发限流被静默吞掉；三轮测试的第二个夹具还用了不存在的工具。四处都改了，改完复跑四轮：4/5、5/5、5/5、5/5。
