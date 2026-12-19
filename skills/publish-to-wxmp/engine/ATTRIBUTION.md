# 排版和图表引擎：来源与复核

## 如何检查 SkillHub 安装包

以下路径相对本文件。两份 JS 都保留了 esbuild 的模块注释。索引中的 `modules` 把源文件映射到**最终 JS 中模块注释的行号**（从 1 开始，同一模块可分多段），不列已移除的代码。`inputs` 记录构建脚本、本地源码与依赖锁的 SHA-256，`sha256` 是最终 JS 的摘要。

| 产物与索引 | 锁文件目录 | 入口与处理 |
| --- | --- | --- |
| [engine.mjs](engine.mjs) · [正文索引](engine.mjs.sources.json) | `locks/text/` | `prepareText` 生成 entry.mjs 和净化器替身；esbuild 0.28.2 打包后执行 [local-patches.mjs](local-patches.mjs) |
| [diagrams.bundle.mjs](diagrams.bundle.mjs) · [图表索引](diagrams.bundle.mjs.sources.json) | `locks/graphics/` | [diagrams.mjs](diagrams.mjs) 复制为 entry.mjs；`prepareGraphics` 修补 Pele 的 Venn 调色板，esbuild 0.25.12 输出 UTF-8，转义双向控制字符，不压缩变量名或移除模块注释 |

仅在需要复核时，从解压后的 SkillHub 包根目录运行 `node engine/rebuild.mjs`（Node ≥22.20，附带 npm）。[复核脚本](rebuild.mjs)不接受参数。它为两套锁分别创建临时目录，执行 `npm ci --ignore-scripts --no-audit --no-fund`，从官方 npm 仓库和 GitHub 下载并按锁内 SHA-512 校验依赖，不运行依赖的安装脚本。随后运行锁定的 esbuild，逐字节比对两个 JS 和两份索引。四项均显示 OK 才算一致；不覆盖安装文件，不读取文章，不重编译字体或 WASM。

## 正文引擎

`engine.mjs` 来自 [doocs/md v2.1.0，commit 4f1fe7d4c9d778e0ec57c5f8f4488a3bab2a2623](https://github.com/doocs/md/tree/4f1fe7d4c9d778e0ec57c5f8f4488a3bab2a2623)（Apache-2.0）中的 `packages/core` 及 `packages/shared` 主题表。构建依赖包括 marked、highlight.js、es-toolkit、fflate、front-matter、reading-time、csstype，版本和来源见 `locks/text/package-lock.json`。

- 仅支持使用者自己撰写的可信 Markdown。`isomorphic-dompurify` 在这里直接返回输入，不做净化；若接受不可信输入，必须恢复真实净化器。
- [geek-black.theme.mjs](geek-black.theme.mjs) 注册主题。`local-patches.mjs` 修补样式属性转义、标题 `.content` 包装与微信内联样式，并整段移除上游联网渲染的 PlantUML 扩展及其注册。补丁不匹配时停止构建。`plantuml` 保持普通代码块。
- [wechat-styles.mjs](wechat-styles.mjs) 用 [parse5](https://github.com/inikulin/parse5)、[PostCSS](https://github.com/postcss/postcss)、[postcss-value-parser](https://github.com/TrySound/postcss-value-parser)（均为 MIT）展开内联 CSS 变量，移除自定义属性，避免微信过滤后续样式，不修改正文或代码中的变量文本。
- 浏览器版 Mermaid 未打包。CLI 在排版前已将 Mermaid 图块转换为 PNG，不触发浏览器分支。

## 图表引擎

图表 bundle 包含 Pele 1.13.0（MIT，附 Lucide ISC notice）、opentype.js（MIT）、Markdown 解析器及 HTML/CSS 解析工具。Pele 负责布局和 SVG，opentype 使用同一份字体度量并检查字形，resvg 本地 WASM 负责 PNG。原始 Mermaid、具体化样式的 SVG 和 PNG 均保存在用户运行目录。

resvg-wasm 2.6.2（MPL-2.0）的原版 JS glue 与 `rasterize.mjs` 随 `diagram-assets/` 分发。SkillHub 版按 [资源清单](diagram-assets/assets.manifest.json) 在首次成图时下载 WASM 和字体，核验 SHA-256 后缓存。许可、归属及 MPL 对应源码获取说明见 [diagram-assets/licenses/SOURCES.md](diagram-assets/licenses/SOURCES.md)。
