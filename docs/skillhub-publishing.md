# 生财 SkillHub 发布流程

本分支 `scys-skill-hub` 是 `main`（面向大众的开源版本）的定制分支，专门适配[生财有术 SkillHub](https://scys.com/skillhub)。合并方向单向：`main` → `scys-skill-hub`，本分支内容不回流 `main`。

官方指引（发布前以链接原文为准，本文只记录流程和踩过的坑）：

| 文档 | 用途 |
| --- | --- |
| [首次发布指引](https://scys.com/skillhub/llms/skillhub-create-guide.md) | 新 Skill 上传与发布 |
| [已有 Skill 发新版指引](https://scys.com/skillhub/llms/skillhub-new-version-guide.md) | 给已上架 Skill 发新版本 |
| [审核标准](https://scys.com/skillhub/llms/skillhub-review-standard.md) | 平台审核与作者自审共用 |
| [README 指引](https://scys.com/skillhub/llms/skillhub-readme-guide.md) | 详情页 README 写法与配图上传 |
| [运行上报接入指引](https://scys.com/skillhub/llms/skillhub-run-events-guide.md) + [上报规则](https://scys.com/skillhub/llms/run-report.md) | `SKILL.md` 引导句与 `runEvents` 声明 |
| [Skill 版本依赖指引](https://scys.com/skillhub/llms/skillhub-dependencies-guide.md) | `dependsOn` 声明与一并安装 |

## 分支约定

| 项目 | `main` | `scys-skill-hub` |
| --- | --- | --- |
| 定位 | 开源仓库，`npx skills add imliushiqi/zimeiti-skill` 安装 | SkillHub 单包安装 |
| `skills/<name>/manifest.json` | 不存在 | 必须存在，含 `source`、`url`、`runEvents`、`changelog` |
| `SKILL.md` 开头 | 无引导句 | 运行上报引导句 + 步骤事件标记 |
| `description` | 可英文 | 中文（L1） |
| 引流物料 | 允许（致谢图等） | **禁止**：二维码、加群、私域链接、付费社群引导（P1） |
| 示意图、体验卡 | 允许随包 | 不随包（控制体积），改放 SkillHub README |
| 字体 / WASM（>2 MB） | 随包，完全离线 | 不随包，首次使用时按需下载（SHA-256 校验，缓存在 `$TMPDIR/skills/<name>/`） |
| 服务端文档 | 相对链接到仓库 `wxmp-server/` | `SERVER.md` 指向 GitHub 绝对链接 |

## 完整流程

### 1. 从 main 合并最新代码

```bash
git switch scys-skill-hub
git fetch origin
git merge origin/main
```

冲突高发区：`skills/*/README.md`、`skills/*/SKILL.md`（本分支多了引导句和事件标记）。解决原则：**以 main 的功能内容为准，再叠加本分支的平台适配**（引导句、事件标记、中文 description、去掉引流物料）。

合并后跑 `npm test`，并额外确认 `tests/test_skillhub_package.py` 通过（它锁定了平台适配项）。

### 2. 按平台要求改造 skill

逐项对照[审核标准](https://scys.com/skillhub/llms/skillhub-review-standard.md)。本仓库容易踩的几条：

| 条款 | 本仓库的处理 |
| --- | --- |
| **P1** 作者联系方式 / 引流 | 不放二维码、加群引导、「付费社群」字样；致谢只写来源说明 |
| **R3** 来源可核实 | 字体、WASM、第三方代码的来源和许可见 `assets/licenses/SOURCES.md`、`engine/ATTRIBUTION.md`，随包携带 |
| **C1/C3** 承诺真实 | README 不写「几分钟搞定」「阅读量翻倍」；示例数字须有依据 |
| **K1** front matter | `name`、`description` 非空 |
| **K3** 引用文件在包内 | `SKILL.md` / README 里的相对链接不能逃出 skill 目录 |
| **K5** 依赖固定版本 | 运行时无 npm 依赖；字体/WASM 按需下载并核验 SHA-256；公众号包附带独立复核脚本、依赖锁和源码索引 |
| **K6** 外部能力说明 | 使用 scys-mcp 上报运行事件属平台官方能力；其他外部服务（wxmp-server）在 README/SKILL.md 说明 |
| **E0** 运行上报引导句 | `SKILL.md` front matter 之后第一段，原文照抄 |
| **E1/E2** 事件声明一致 | `manifest.json.runEvents` 的 `key` 与 `SKILL.md` 步骤标记一致；事件不含用户内容 |
| **L1** 中文说明 | `description`、README 主体中文 |
| **包体 ≤ 20 MB，单文件 ≤ 2 MB** | 字体 / WASM 不随包，按需下载；示意图不随包 |

`manifest.json` 字段：

```json
{
  "code": "<kebab-case，首版发布后不可改>",
  "version": "0.1.0",
  "type": "skill",
  "source": "生财 SkillHub",
  "url": "<skillhubCreateGuide 返回的 manifestUrl，逐字照抄>",
  "displayName": "<中文展示名>",
  "description": "<一句话简介>",
  "examplePrompts": ["<至少 3 条，用户视角>"],
  "itCanHelpYou": ["<能帮你做什么>"],
  "dependsOn": [],
  "changelog": "<一两句说明本版改了什么>",
  "runEvents": [{ "key": "<snake_case>", "name": "≤20字", "when": "≤100字" }]
}
```

`runEvents` 最多 10 个自定义事件；`key` 只能小写字母、数字、下划线。内置 `started` / `completed` / `failed` 不用声明。

### 3. 测试 skill 功能正常

```bash
npm test
python3 -m unittest tests.test_skillhub_package -v   # 平台适配项
```

SkillHub 包体测试会检查：manifest 字段齐全、`source`/`url` 正确、引导句存在、每个 `runEvents.key` 在 `SKILL.md` 里有对应步骤标记、包内无引流物料、zip 体积 ≤ 20 MB、**单文件 ≤ 2 MB**、下载清单与随包文件哈希一致、README 说明了下载行为。`tests/test_download_assets.py` 用本地 HTTP 服务验证懒加载、校验与缓存。

实际功能冒烟（不触网）：

```bash
node skills/wxmp-cover/scripts/render.mjs --check --lead 'AI Agent 落地复盘' --line 'AI Agent' --line '落地复盘'
node skills/publish-to-wxmp/scripts/wxpush.mts build <任意笔记.md> --out /tmp/wxmp-smoke
```

### 4. 使用 scys-mcp 上传

需要本机已接入 scys-mcp（`.pi/mcp.json` 指向本机 Magpie hub 或官方地址）。按[首次发布指引](https://scys.com/skillhub/llms/skillhub-create-guide.md)走**新链**：

```
skillhubCreateGuide(code=manifest.code)       → 取 manifestSource / manifestUrl / availableTags / availableTopics，核对 codeCheck.available
打包 zip（根目录含 manifest.json 与 SKILL.md）→ sha256 + sizeBytes
skillhubPublishUploadUrl(code, version, sha256, sizeBytes)
PUT presignedPutUrl  Content-Type: application/zip
skillhubPublish(uploadKey, sha256, confirm=false)   → previewContent，取得 packageId
skillhubGetReadme(packageId)                       → 准备 contentJson
skillhubReadmeImageUploadUrl(packageId, contentType) → multipart 上传配图（可选）
skillhubUpdateReadme(packageId, contentJson)        → 作者确认后写入
skillhubPublish(code, version, topicId?, selfReview?, confirm=true)   → 作者确认后提交审核
```

打包用 `tools/skillhub-pack.mjs`（见下）。每个需要作者确认的节点都要**先展示完整内容，得到明确答复再调用**；未确认的草稿只有作者本人可见，不公开、不进审核。

#### 打包脚本

```bash
node tools/skillhub-pack.mjs wxmp-cover      # 输出 /tmp/skillhub/wxmp-cover-0.1.0.zip + sha256 + 字节数
node tools/skillhub-pack.mjs publish-to-wxmp
```

脚本打包 `skills/<name>/` 下的文件，自动排除 `__pycache__`、`.DS_Store`、`tests/`、`node_modules`，并校验根目录含 `manifest.json` 与 `SKILL.md`、体积 ≤ 20 971 520 字节。

`publish-to-wxmp` 额外带入 `tools/wxmp-graphics/` 的 package.json 和锁文件，不带两个仓库维护入口。打包前检查最多 200 个文件及产物、源码、锁文件摘要。修改共享的 `engine/rebuild.mjs` 后须同时运行 `node skills/publish-to-wxmp/engine/build.mjs` 和 `npm run build:wxmp-graphics`，提交两份产物及其 `.sources.json`。在解压后的 ZIP 根目录运行 `node engine/rebuild.mjs` 核对四项 OK。

#### 发新版

沿用原 `code` 和 `packageId`，**不要新建包**。`version` 必须严格高于 `skillhubCreateGuide(packageId=…, code=…)` 返回的 `currentMaxVersion`（按三段 semver 比较）。`changelog` 必填，预览时会展示给作者确认。流程见[发新版指引](https://scys.com/skillhub/llms/skillhub-new-version-guide.md)。

#### 专题投稿

提示词指定专题时，`topicId` 只能从本次 `skillhubCreateGuide` 返回的 `availableTopics` 里取，在 `skillhubPublish(confirm=true)` 时传入。当前账号可投专题：

| id | 标题 |
| --- | --- |
| `skill-masterpiece` | Skill 代表作 · 投稿你的作品 |
| `scys-mcp-daily-report` | 生财 MCP · 日报 Skill 共创 |

### 5. 发布后：评论、官方反馈、共创

已发布的 Skill 不定时巡检，所有回复**先把完整内容给作者确认，未确认不得调用**：

```text
skillhubListComments(packageId)                          → 使用者评论与问题
skillhubCreateComment(packageId, content, caseNoteId?, parentCommentId?)   → 回复（作者确认后）
skillhubListOfficialFeedback(packageId)                  → 审核员的改进建议
skillhubReplyOfficialFeedback(...)                       → 需要回复时（作者确认后）
skillhubListComments(packageId, pendingOnly=true)        → 未处理的共创版本
skillhubCreateComment(packageId, content, caseNoteId, coCreationStatus, coCreationAuthorNote)
   coCreationStatus: adopted | partially_adopted | rejected
```

采纳的共创版本在发新版确认时通过 `signedCoCreationCommentIds` 署名（只能从本次预览返回的 `coCreationComments` 里选）。

### 6. 运行数据

作者在 SkillHub 创作者中心 `/creator/runs` 查看运行数据；MCP 用 `skillhubCreatorRunReport(packageId, version?, days?)`。用户首次运行会被询问是否同意上报；未接入 scys-mcp 的用户自动跳过，不影响使用。

## SkillHub 作品台账

| code | packageId | 展示名 | 状态 | 备注 |
| --- | --- | --- | --- | --- |
| `biaoti` | `skl_biaoti` | 爆款标题生成 | 0.1.1 已下架（2026-12-18 刘拾柒在网页手动操作） | 首版 0.1.0 被驳回（P1 体验卡引流、R3 来源、C1 示例数字）；code 已过时，由 `catchy-title` 接替 |
| `catchy-title` | `skl_catchy-title` | 爆款标题生成 | 0.1.0 已上架 | 由 `biaoti` 更名而来，用法改 `/catchy-title`；纯 prompt，5 KB |
| `wxmp-cover` | `skl_wxmp-cover` | 公众号文字封面 | 0.1.0 已上架 | 字体 / WASM 按需下载；包体 98 KB |
| `publish-to-wxmp` | `skl_publish-to-wxmp` | Markdown 一键发公众号草稿 | 0.1.0 审核中（versionId 8506 → 8653 → 8894 → 8923，同号重提，`status=scanning`） | 第三次驳回整改：锁定构建依赖与源码提交，移除包外构建入口，附两份源码行号索引和独立复核脚本。前两次驳回已修复：① S2 预览服务器未拒 `..`/符号链接、图片与封面路径未限定目录（补 3 个回归测试）；② S7/K6 上游排版引擎自带的 `markedPlantUML` 把 ```plantuml 块发往 plantuml.com，与「只渲染 mermaid、离线」声明冲突——用 `local-patches.mjs` 的 `stripPlantUML` 整段移除，README 列明全部联网点。图表字体 / WASM 按需下载；服务端文档指向 GitHub；详情页 README「字体随包」已改为首次使用时下载 |

详情页：`https://scys.com/skillhub/skills/<packageId>`。审核通过后按「发布后：评论、官方反馈、共创」巡检。

**code 一旦发布不可改。** `code` 是 packageId 的主键，平台没有重命名操作，只有 `unlist`（下架，不可自助恢复）。要改名只能新建一个 code，再把旧的 `skillhubManageMySkill(operation=unlist)` 下架——顺序是**先立后破**：新 code 过审能装了，再下架旧的，避免空窗。所以本地 `skills/<name>/manifest.json` 一开始就要定好 code（= 目录名，`test_skillhub_package.py` 强制）。

## 踩过的坑

- **体验卡被判定为引流**：带二维码、「扫码即可领取」、「付费社群，谨慎加入」的致谢图，即使放在 README 末尾也会被 P1 驳回。SkillHub 版本一律不带。
- **示例数字须有支撑**：SKILL.md 示例输出里的「4986 篇」「90%」在输入里找不到依据，被 C1/C3 驳回。示例只用输入给出的事实。
- **包体上限 20 MB，且解压后单文件 ≤ 2 MB**：后者才是真正的约束——中文字体（8–16 MB）和 resvg.wasm（2.4 MB）都超限，预览会被拒：`MarketPackage 单文件超过大小限制`。两个微信 skill 因此改为**首次使用时按需下载**（`tools/wxmp-graphics/assets.mjs`），随包模式（GitHub 安装）行为不变。打包时 `tools/skillhub-pack.mjs` 自动排除这些文件，`diagrams.bundle.mjs` 改为 UTF-8 构建后低于上限，直接打包，保留模块注释。限制写在 `skillhubPublishUploadUrl` 返回的 `packagingRules.notes` 里，上传前先核对。
- **`skillhubCreateGuide` 的 `code` 一旦发布不可改**：大小写、连字符、下划线都固定，`packageId` 由服务端生成。
- **`selfReview` 只在 `confirm=true` 时传**：预览阶段不传；没有不符合项就不传。
- **`skillhubPublish` 绑定最后一次预览**：预览后改了包就要重新上传、重新预览，不能直接 confirm。
- **被驳回的草稿版可以同号覆盖**：`skillhubCreateGuide(packageId, code)` 返回 `mode=new_version` 是常态，但按[修改指引](https://scys.com/skillhub/llms/skillhub-edit-guide.md)仍保留原 `version` 不升号（仅限从未发布过的 draft / rejected）。审核依据在 `skillhubMySkills` 对应版本的 `reviewResult.reason`，逐条改；不要让作者转述。
- **S2 路径安全会被真实读代码**：`publish-to-wxmp` 首次提交因预览服务器 `path.join(noteDir, req.url)` 未拒 `..`、图片/封面路径未限定目录被驳回。本地文件读取一律走 `resolveInside()`（按真实路径限定在授权目录，拒 `..`/符号链接/目录外绝对路径），回归测试在 `engine/tests/test_artifacts.py`。
- **第三方 bundle 里的隐藏联网会被逐行读出来**：`publish-to-wxmp` 第二次提交因 doocs/md 自带的 `markedPlantUML` 扩展（```plantuml → plantuml.com `<img>` + 解析时 fetch SVG）被 S7/K6 驳回，虽然 SKILL.md/README 只字未提 plantuml。处理：在 `local-patches.mjs` 加 `stripPlantUML`（补丁登记在案，重建不丢），对现有 bundle 应用同一补丁而不整体重建（`engine/build.mjs` 的 npm 依赖未锁定，重建会带入漂移：esbuild 0.28 下多出约 1800 行）；`tests/test_skillhub_package.py` 把 `fetch(` 限定在已文档化的调用点（`wxpush.mts`、`assets.mjs`、resvg glue），`engine/tests` 锁定 ```plantuml 经真实 build 仍是普通代码块。自查联网点要 grep bundle 里的 `fetch(`、`XMLHttpRequest`、`https?://` 逐个核对，不能只看文档声明了什么。
