# wxmp-cover

已设置 `disable-model-invocation: true`，通过显式调用触发。生成头条、次条（或单图）还是二者兼有，默认读取你的 `~/.config/skills/wxmp-cover/config.json`（也可用 `--mode` 单次覆盖）：

- **提供了意向标题**：按排版规则检查标题是否合格——合格直接渲染最终结果；不合格生成诊断预览图（含安全区标注与微信 370×157／56×56 实际尺寸示意）并指出具体问题。
- **未提供意向标题但提供了文章**：先分析文章核心意图，按排版规则给出按意图重要性排序的建议标题及理由，等你选择或明确标题后再生成。

例如：

> 用 wxmp-cover 给 `复盘.md` 做公众号封面。
> 用 wxmp-cover 做封面，标题用 `Claude Code 实战指南`，`--mode 头条`。

生成只在本地进行：代码用实际字形轮廓绘制 SVG，再用随包的 resvg WASM 导出不透明 PNG。SVG 也保留，换机器查看不依赖系统字体。Node ≥ 22.20；使用 skill 无需 `npm install`、Chrome、API Key 或发布服务。备选文案由当前 agent 提供，不是命令再请求一个模型。

## 效果预览

下图展示内置 `jade-serif`（青绿·宋）与自定义浅色主题（米白纸底·黑体）在微信单图文与多图文卡片中的展示效果（左列标题在图下、封面严格居中；右列底部叠加两行悬浮标题与次条方图）：

![wxmp-cover 效果预览：内置青绿宋与自定义米白黑体主题在微信单图文、多图文卡片中的展示效果](docs/preview.png)

## 版式与输出

| `--mode` / 配置 `mode` | PNG 输出 | 布局 |
| --- | --- | --- |
| `拼接` / `sheet`（默认） | `sheet.png`，1340 × 400 | 左侧完整头条（940 × 400），右侧完整次条（400 × 400）；可直接交给 `publish-to-wxmp`。 |
| `头条` / `lead` | `lead.png`，940 × 400 | 一行严格居中，兼顾单图文居中观感与多图文底部悬浮标题避让；适合横版，**不保证**居中裁方后仍完整 |
| `次条` / `secondary` | `secondary.png`，400 × 400 | 两行分别居中，只在第一行底部加色条 |
| `两张` / `both` | 上述两张 | 同篇分别排字，不拉伸、不互裁 |
| `单图` / `single` | `single.png`，940 × 400 | 两行和色条全在中央 400 × 400；中心裁区为 `x=[270,670)`。横版同样是两行，不是左右拼图 |

所有版式共用上方中央聚光的单色系背景，色条随字宽与字号等比缩放并始终位于字后；字号上限与缩略图可读性下限按字体标称字身计量，兼容中英混排、大小写与下行字母（如 `g`、`p`、`y`）。设置相同的 `light`、`base` 即可改为严格纯色。输出按次放在独立 `run-*` 目录，不覆盖旧图。**默认根目录是系统临时目录下的 `wxmp-cover/`**，不是项目里的 `./tmp`；临时文件可能被系统清理，要长期保存请指定目录。

## 配置

只读 `~/.config/skills/wxmp-cover/config.json`，不跟随 `XDG_CONFIG_HOME`。缺文件即可按默认设置出图，不写配置。要保存偏好，可参考 [config.example.json](config.example.json)。例如，日常只做可裁方的单图并保存到图片目录：

```json
{ "mode": "single", "theme": "jade-serif", "outputDir": "~/Pictures/wxmp-covers" }
```

- **本次调用 > 配置文件 > 内置默认**。`--mode 次条 --theme slate-sans --output-dir ./预览` 只影响本次，不修改配置。CLI 相对输出路径以调用目录为基准；配置中的相对路径（含字体文件）以 `config.json` 所在目录为基准。两处均支持 `~/`。
- 内置 `jade-serif`（青绿·宋，思源宋体 CN Heavy，900）和 `slate-sans`（蓝灰·黑，思源黑体 CN Bold，700）。在 `themes` 中加命名对象，以 `theme` 或 `--theme` 选用。`preset` 指定内置基底，新增主题不指定时从 `jade-serif` 开始。`light`（光心）、`base`（暗部）、`ink`（字）、`bar`（强调条）均为 `#RRGGBB`。替换配色后，检查 56 px 缩略图上字与亮部、字与色条是否仍能分辨。
- **换字体/字重**：在选定主题中加入 `"fontWeight": 700, "fontFiles": {"700": "fonts/品牌黑体-Bold.otf"}`。`fontFiles` 是实际字重到本地静态 OTF/TTF 文件的映射，**整体替换**基底字体表；可同时登记 `400`、`700` 等文件，再用 `fontWeight` 选择。文件需存在、含所需字形，且 OS/2 标注的字重须匹配；不合成粗体、不回退系统字体。使用自备字体前请确认授权。

## 不经过 agent 直接调用 CLI

在本 skill 目录执行（可用 `--help` 查看参数）：

```bash
# 1. 解析当前生效配置（确认生成头条、次条还是二者兼有），不生成文件
node scripts/render.mjs --resolve

# 2. 仅校验文案是否符合排版规则，不生成文件
node scripts/render.mjs --check --lead 'Claude Code 实战指南' --line 'Claude' --line '实战指南'

# 3. 检查意向标题：合格直接渲染最终封面；不合格生成诊断预览图并说明问题
node scripts/render.mjs --preview-on-fail --lead 'Claude Code 实战指南' --line 'Claude Code' --line '实战指南'

# 4. 直接渲染（不合格直接报错退出，不输出文件）
node scripts/render.mjs --mode sheet --lead 'FDE交付' --line 'FDE' --line '交付'
# 较长中英混排示例：
node scripts/render.mjs --mode sheet --lead 'Claude Code 实战指南' --line 'Claude' --line '实战指南'
```

这里传的是**选定的短词**而非 Markdown 路径。只做 `lead` 时只需传一次 `--lead`，只做 `secondary/single` 时只需两次 `--line`。成功渲染最终封面时 stdout 是 JSON，含实际模式、选中主题、字体、`files[].{layout,lines,svg,png}` 及 `wechat`。把 `wechat` 下的封面字段写入发布副本的同名区即可：默认是 `cover_sheet` 的绝对路径，不必拆图；显式指定 `--mode both` 或保留配置 `"mode": "both"` 仍交付两个路径 `cover`、`secondary_cover`。使用 `--preview-on-fail` 且标题不合格时，返回 `ok: false`、`issues` 与 `preview.{png,svg}`（默认写入系统临时目录 `wxmp-cover/preview-*`，不污染配置的正式 `outputDir`；显式传 `--output-dir` 时写入该目录）。出错时 stderr 给出原因并返回非零状态。相同字体、主题、版式与短词可重建相同的 PNG（输出路径每次不同）。

维护者：封面布局在 `scripts/layout.mjs`。修改仓库的共享 `tools/wxmp-graphics/rasterize.mjs` 或升级渲染依赖时，先在仓库根目录运行 `npm run build:wxmp-graphics` 更新两个 skill 的发行文件，再运行 `npm test`。仅验证封面可用 `npm run test:cover`。测试从 CLI 读取真实 PNG，检验安全区、强调条、主题等，不用线上的微信或生图服务。随包资产及授权见 [来源与许可](assets/licenses/SOURCES.md)。
