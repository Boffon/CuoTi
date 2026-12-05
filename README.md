<div align="center">
  <img src="./src/assets/logo.png" alt="知错 · 一对一错题本" width="120" />

  <h1>知错 · 一对一错题本</h1>

  <p>面向一对一教学场景的本地桌面错题本：把作业/试卷里的错题留下来，按学员归档、按知识点与错因检索、按「课次」复查。</p>

  <p>
    <img alt="version" src="https://img.shields.io/badge/version-0.6.4-c0562e" />
    <img alt="platform" src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS-4a4a4a" />
    <img alt="license" src="https://img.shields.io/badge/license-MIT-c0562e" />
  </p>
</div>

## 这是什么

从 [ZhiTi（知题）](https://github.com/oostart/ZhiTi) 的试卷题库演化而来，复用其已验证的「PDF/Word 解析 → 框选切割 → 结构化识别 → 多格式导出」链路，
把「教师视角的试卷题库」改造成「一对一学员视角的错题本 + 练习 + 学情统计」。

与知题的三个关键差别：

1. **题目与试卷解耦**：删掉试卷不会删掉错题。题目自带来源快照（学员 / 学科 / 年级 / 类型 / 日期 / 来源卷名），删除试卷只断一条弱引用。
2. **学员为主线**：新增学员档案，录卷时选择学员并填写类型、日期、得分；题库、练习、统计全部可按学员切换。
3. **练习与复习闭环**：逐题看上图作答、手动判对错，结果写回掌握度与下次复查课次；统计全部由作答记录推导。

## 功能

### 学员管理
- 学员档案：姓名、年级、学校、常用学科、家长称呼、联系方式、备注；支持归档与删除。
- 删除学员不删错题：错题会变成「未指定学员」，仍可检索、练习、导出。
- 侧栏常驻当前学员卡片，点一下即可下拉切换；题库/练习/统计默认只看当前学员。
- 当前学员跟随操作对象：打开哪个学员的试卷、选中哪个答案框，当前学员就切到谁，录完答案跳错题本不会落到别人名下。

### 录入
- 导入 PDF 与 Word（.docx），自动解析页数，原始文件存进数据库（不再散落在目录里）。
- 试卷表单：学员、类型（作业/周测/月考/期中/期末/自主练习）、日期、学科、年级、得分/满分、标题（按「学员+学科+类型+日期」自动生成）。
- 截图速存：粘贴/拖入/选图直接入库，可带学员、错因、知识点与答案图，不调用 AI；科目按「批次默认 + 逐张覆盖」两级设置（默认带出学员唯一报读科目），留空即「未设学科」。
- 框选切割：多区域跨页合并；答案区域可「仅存答案图」或「识别并填入」，两步解耦。
- 识别结果自动整理：生成内容里不保留任何空格字符——半角空格、全角空格、不换行空格全部删除（`第 3 题`→`第3题`，`2 kg`→`2kg`），只删空格本身，标点、换行、制表符与字符顺序都不动；公式里的 LaTeX 控制空格 `\ ` 保留，避免破坏语法。同一句被版面折成两行时仍自动合并为一段。打开「题目文档」时也会对旧数据做一次同样的整理，保存后生效。
- 排版行距：题目文档与纸张视图统一为 1.7 倍行高（旧版 1.95），段间留白按同一比例换算，屏幕预览与导出图片、PDF 保持一致。

### 错题本（题库）
- 筛选：学员、学科、年级、年份、题型、知识点、错因、掌握度、难度、出处（含「独立错题」）、关键词。
- 卡片：掌握度徽标（未掌握/半懂/已掌握）、错因标签、答案状态、来源行（学员 · 试卷 或 独立错题）。
- 编辑：题目文档（文字 + LaTeX + 图形）、参考答案（文字/图片）、知识点、解析、来源与复习信息。
- 批量：全选结果、反选结果、取消全选、标记已掌握、批量打错因、批量设科目（含「清除科目」）、复习所选、练习所选、导出所选。
- 单题改科目：右侧属性面板「科目」输入框，失焦/回车即落盘；科目是自由文本，带常用学科下拉建议与快捷按钮。
- 题目编号：`物理3`（卷内序号）/ `物理·独3`（已脱离试卷）/ `物理·速3`（截图速存已设科目）/ `速存3`（速存且未设科目）。

### 练习与测试
- 组卷方式：下次课待复查一键开始、按条件组卷（学科/知识点/错因/掌握度/题量）、错题重做、题库勾选后直接练。
- 课末快速收尾：错题本勾选后「本课判定」——都会了 / 半会 / 还不会，批量写掌握度与下次复查时间，不用逐题走练习。
- 组卷策略：优先重点标记与做错次数多的题，同一知识点最多 3 题，顺序打散。
- 作答：逐题显示原图，可随时「看答案」，手动判「做对了 / 半懂 / 做错了」，带计时与进度。
- 结果：正确率、对/半/错统计、逐题结果，可「再做一遍」。
- **勾选复习**：练习页可按当前筛选结果逐题勾选，支持「全选当前结果 / 反选当前结果 / 取消全选」，只复习勾选的题（1 道也能开始）。未勾选的题不进入本次会话，掌握度、错次与复查日期都不会变化；「复习全部到期」仍按原逻辑复习全部到期题。题库勾选后点「复习所选」可直接把清单带进练习页，复习勾选与导出勾选互相独立。

### 复查排程（按课次，不是按天）
一对一学生一周只上一次课，按「天」排程会天天逾期、越积越多，所以排程单位改成**课次**：

- 上课周期默认 7 天（设置 → 复习节奏可改，一周两次课填 3~4）。
- 答错 / 半会 → 排到**下次课**；答对 → 掌握度直接记「已掌握」，并按阶梯排到第 1 / 2 / 4 / 8 次课后再复查，走完即结案。
- 复查日期以下次上课日为锚点，所以永远落在课日，不会漂到周中。
- 到期口径是「**下次上课日之前该复查的题**」：侧栏、练习页、统计页都显示「下次课（MM-DD）要复查 N 题」，不再累计逾期天数。
- 下次上课日优先取学员档案里填的日期（过期会自动按周期往后滚）；没填则按最近一次练习 + 一个周期推算；都没有则为今天。
- 手动「标记已掌握」= 直接结案，不再排复查。

### 学情统计
- KPI：错题总数、待复查（按下次课）、掌握率、练习正确率（含近 7 天新增/做对）。
- 近 8 周趋势（新增错题 / 作答次数 / 正确率），纯 SVG 自绘，不引图表库。
- 错因分布、知识点掌握表、重点攻坚（错题多且正确率低）、学员对比。
- **统计时间范围**：可自定义起止日期，或一键用「本月 / 近 30 天 / 本学期 / 全部」；设置后持久生效（存在设置里，重启仍沿用），统计页所有指标与 AI 分析统一按此口径。未设置即全部时间；点「全部」清空。两端可只填一端（即「某日起」/「截至某日」），起始晚于结束会自动对调。错题按录入时间、作答与练习按发生时间过滤；**待复查不受范围影响**，它按「下次上课日」计算。
- **AI 学情分析**：按当前范围把错因分布、知识点掌握、重点攻坚整理成通俗文字报告（整体情况 / 主要错因 / 知识点掌握 / 重点攻坚 / 下一步建议 五节），支持一键复制全文粘贴到微信或 Word；未设范围时按全部数据生成。无密钥、范围无数据、接口报错都有明确提示与「重试」。

### 导出
- 复用知题的 PDF / Word / PPT / 图片 ZIP 导出链路，错题图片可按原图排版，宽度可统一或逐题调节。
- 「题目内容」二选一：**按题目文档排版**（已识别的题重排版）或 **原图导出**（全部按截图原样输出）。原图导出始终可选，题目是否已识别都不影响，未识别的题在自动模式下也会自动走原图。
- **题目顺序**四选一：自定义（拖拽/上下移）、按题目 ID、按题型分组、随机顺序。列表顺序即导出顺序，PDF / Word / PPT / ZIP 的题号、文件序号与清单都跟随同一份顺序；随机顺序会固定成快照（重渲染不变），新增题目只追加，可点「重新随机」重洗；在其它排序模式下点上下移或拖拽会自动切回自定义，做到所见即所得。

### 多设备同步（WebDAV）
- 设置页填自己的 WebDAV 地址（坚果云 / Nextcloud / 群晖 / 自建 NAS），点「立即同步」即完成一次往返：**拉取 → 逐行三方合并 → 写回本地 → 上传合并结果**。
- 同步范围：学员、知识点、试卷、错题（含题目图片）、练习、作答、复习节奏。**不上传**原始试卷 PDF/Word、AI 密钥与 WebDAV 密码。
- 冲突按「上次同步的哈希基线」判断：只改一边直接采用；两边都改保留本地并列出冲突；一端删除另一端没改则跟随删除；删除与修改相撞时保住还在用的那一端。
- 认证失败、目录不存在、服务端不支持 WebDAV、无权限、空间不足、被锁、超时、证书问题都有对应中文提示与处理建议；并发写（412）会自动重拉合并后重试一次。
- 桌面端请求走 Rust（`reqwest` + schannel），不受浏览器 CORS 限制；浏览器预览版仅用于开发调试，会提示跨域不可用。

## 与知题的技术差异

| 方面 | 知题 2.x | 知错 0.1 |
|---|---|---|
| 存储 | 一表一目录的 JSON 文件 + tmp/rename 原子写 | SQLite（rusqlite，WAL）；首次启动自动导入旧 JSON 目录 |
| 原始试卷 | `files/<paper_id>.pdf` 磁盘文件 | `assets` 表 BLOB，随库单文件备份 |
| 删除试卷 | 级联删除关联题目 | 断开 `paper_id`，题目保留并带来源快照 |
| 数据模型 | Paper / Question / KnowledgePoint | 增加 Student / PracticeSession / Attempt；Question 增加 source / error_tags / mastery / wrong_count / review |
| 状态管理 | 单 `store.ts` | `store/state | students | papers | questions | practice | index`，对外仍是 `from '../store'` |
| 接口配置 | DeepSeek / 通义 / 自定义 | 增加硅基流动预设、模型列表拉取、maxTokens / 超时 |

## 技术栈

- 前端：Vue 3 + TypeScript + Vite 6（无 UI 框架，自绘样式）
- 桌面端：Tauri 2 + Rust（`rusqlite` bundled，无需系统装 SQLite）
- 富文本：TipTap 2 + 自定义 KaTeX 节点（行内/独立公式、图形块）
- 文档渲染：pdfjs-dist、docx-preview
- 导出：canvas PDF、docx、pptxgenjs、JSZip

## 目录结构

```
src/
├─ App.vue                 导航与顶栏（学员 / 录入 / 切割 / 错题本 / 练习 / 统计 / 设置）
├─ types.ts                Student / Paper / Question / Session / Attempt / AiSettings
├─ db.ts                   双后端：桌面走 SQLite（invoke），浏览器开发走 IndexedDB
├─ store/
│  ├─ state.ts             reactive state、ui 状态、批量识别、待处理答案框
│  ├─ students.ts          学员 CRUD（删除只断归属）
│  ├─ papers.ts            试卷 CRUD、deletePaper（去级联）
│  ├─ questions.ts         错题 CRUD、快照解析、批量更新
│  ├─ practice.ts          session / attempt / 复查排程回写
│  ├─ cadence.ts           上课周期、复查阶梯、下次上课日推算
│  ├─ settings.ts          saveSettings / setActiveStudent（独立成文件，避免循环依赖）
│  ├─ sync.ts              WebDAV 同步状态机、进度、配置校验与错误文案
│  └─ index.ts             initStore / reloadStore / 统一导出
├─ views/                  学员、录入、切割、错题本、练习、统计、导出、设置
├─ components/             题目文档、编辑器、速存弹窗、科目输入、图片宽度控件等
├─ editor/                 TipTap 扩展
└─ utils/
   ├─ snapshot.ts          source 快照与 contextOf()
   ├─ practice.ts          日期、课次节奏、组卷
   ├─ stats.ts             统计聚合 + 时间范围口径（纯函数）
   ├─ report.ts            学情报告提示词与 AI 调用
   ├─ clipboard.ts         复制文本（含 WebView 回退）
   ├─ ai.ts                OpenAI 兼容接口、服务商预设、模型列表
   ├─ webdav.ts            地址校验、Basic 认证、传输通道（Rust / fetch）、错误分类
   ├─ sync/
   │  ├─ types.ts          快照 / 合并计划 / 端口 / 进度类型
   │  ├─ snapshot.ts       uid 生成、本地数据↔规范快照、解析与哈希
   │  ├─ merge.ts          三方合并判定表、悬空引用清理
   │  ├─ engine.ts         拉取→合并→写回→上传→落基线的编排
   │  └─ port.ts           存储适配（可注入，桌面/浏览器/内存共用同一套落库逻辑）
   └─ layout / exporters / pdf / docx ...  识别与导出
src-tauri/src/storage.rs   SQLite 存储层（records / kv / assets / meta）
src-tauri/src/webdav.rs    WebDAV 请求通道（reqwest blocking + native-tls）
scripts/
├─ fake-webdav.mjs         本地假 WebDAV（含 401/404/405/412/423/500/超时分支）
├─ sync-check.ts           同步可复现验证（地址、合并、真实 HTTP 往返）
└─ pack-source.mjs         生成跨平台源码包（npm run pack:src）
docs/
├─ 项目结构与依赖.md        入口文件、依赖关系、清理基准
├─ 排版改造方案.md          「可配置排版」改造设计与接入步骤
├─ 错题本-设计方案.md      需求与设计文档
├─ WebDAV同步说明.md       同步范围、触发流程、冲突规则与验证方式
├─ 构建macOS版.md          Mac 构建步骤、签名公证与常见报错
└─ 没有Mac怎么出包.md      用 GitHub Actions / 云 Mac / 借机三种替代路线
```

> 工程自包含：`node_modules/` 位于本工程内，不再依赖任何同级目录；
> 工作区同级只保留本工程与 `.workbuddy/`（工作区数据）。

## 数据库

单文件 `CuoTiData/cuoti.db`，四张表：

| 表 | 作用 |
|---|---|
| `records` | 业务对象，`(store, id)` 主键，`doc` 存 JSON。store ∈ students / papers / questions / knowledge / sessions / attempts |
| `kv` | 设置（`app` 一条），含 AI 配置与上次选中的学员 |
| `assets` | 原始试卷文件（BLOB），`name = source:<paperId>` |
| `meta` | 迁移标记（旧 JSON 是否已导入） |

> 说明：目前图片仍以 dataURL 形式存在 `questions.doc` 里，单库体积会随错题量增长。
> 后续（P3）计划把 `image` / `answerImage` 外置到 `assets` 并改为按需加载，届时题库上千题也不受影响。

## 开发

```bash
npm install          # 依赖
npm run tauri dev    # 开发（Vite 5174 + 桌面窗口）
npm run type-check   # vue-tsc
npm run build        # 仅前端
```

打包：

- Windows：双击 `build-win.bat`（NSIS + MSI，走 ghfast.top 镜像下载 NSIS）
- macOS：Mac 包只能在 macOS 上编译（需要 Xcode CLT / codesign / hdiutil，Windows 无法交叉编译）。
  先 `npm run pack:src` 生成约 4 MB 的纯源码包（已排除 `node_modules` 与 `src-tauri/target`），
  拷到 Mac 解压后执行：

  ```bash
  chmod +x build-mac.sh
  ./build-mac.sh              # M 芯片（arm64）
  ./build-mac.sh universal    # Intel + M 芯片通用包
  ```

  产物在 `src-tauri/target/<target>/release/bundle/{macos,dmg}`，未公证的包首次打开需右键「打开」或清除隔离属性。
  详细步骤与报错对照见 `docs/构建macOS版.md`。
- 没有 Mac：用 GitHub Actions 的 macOS runner 编译（`.github/workflows/build-desktop.yml`，手动触发选平台，
  产物在 Actions 的 Artifacts 里下载），步骤见 `docs/没有Mac怎么出包.md`。

## 同步验证（无需真实网盘）

```bash
node scripts/fake-webdav.mjs 5178     # 终端 A：本地假 WebDAV
npm run check:sync                    # 终端 B：地址校验 + 合并判定 + 真实 HTTP 往返
```

假服务器提供 `teacher / app-pass` 账号，并内置 401 / 404 / 405 / 412 / 423 / 500 / 超时等分支，
同步问题可以先在这里复现，再去真实网盘排查。

## 数据迁移

首次启动时，若数据目录里存在旧版知题的 JSON 表目录（`papers/ questions/ knowledge/ settings/ files/`），
会自动导入 SQLite 并在 `meta` 写入 `legacy_import` 标记（只导一次）；旧题目的 `source` 快照按 `paper_id` 反查补齐，`student_id` 留空。

## 许可

MIT
