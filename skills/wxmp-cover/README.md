# wxmp-cover

已设置 `disable-model-invocation: true`，默认不占用上下文，不会由普通提示词自动触发，需通过 `/wxmp-cover <指令>` 显式调用。生成头条、次条（或单图）还是二者兼有，默认读取你的 `~/.config/skills/wxmp-cover/config.json`（也可用 `--mode` 单次覆盖）：

- **提供了意向标题**：按排版规则检查标题是否合格——合格直接渲染最终结果；不合格生成诊断预览图（含安全区标注与微信 370×157／56×56 实际尺寸示意）并指出具体问题。
- **未提供意向标题但提供了文章**：先分析文章核心意图，按排版规则给出按意图重要性排序的建议标题及理由，等你选择或明确标题后再生成。

例如：

```text
/wxmp-cover 给 复盘.md 做公众号封面
/wxmp-cover 做封面，标题用「Claude Code 实战指南」，--mode 头条
```

生成只在本地进行：代码用实际字形轮廓绘制 SVG，再用随包的 resvg WASM 导出不透明 PNG。SVG 也保留，换机器查看不依赖系统字体。Node ≥ 22.20；使用 skill 无需 `npm install`、Chrome、API Key 或发布服务。macOS、Linux、Windows 均可运行，统一用 `node scripts/render.mjs` 调用。备选文案由当前 agent 提供，不是命令再请求一个模型。

## 内置主题

默认使用 **04 珊瑚印刷**（`coral-press`）。5 套主题均随包提供，不需要先写配置。可以在调用时指定主题（如 `/wxmp-cover 给 复盘.md 用夜幕紫做封面`），也可以用 `--theme ultraviolet` 单次切换。编号仅用于对照效果图。

| 编号 | 主题 | `--theme` / 配置 `theme` | 配色（底色 / 文字 / 强调条） | 字体 |
| --- | --- | --- | --- | --- |
| 01 | 杏纸藏蓝 | `apricot-ink` | 杏白 / 藏蓝 / 琥珀黄 | 思源宋体 900 |
| 02 | 夜幕紫 | `ultraviolet` | 深紫 / 冷白 / 电光紫 | 思源黑体 700 |
| 03 | 薄荷青柠 | `mint-lime` | 薄荷绿 / 墨绿 / 青柠绿 | 思源黑体 700 |
| **04** | **珊瑚印刷（默认）** | `coral-press` | 珊瑚红 / 深棕黑 / 奶油黄 | 思源黑体 700 |
| 05 | 乌金 | `bronze-ink` | 暖黑 / 象牙白 / 古铜金 | 思源宋体 900 |

## 效果预览

同一组文案在 5 套主题下的头条和次条。另见[微信卡片效果图](docs/wechat.png)，对比浅色、深色卡片中的悬浮标题与 56 × 56 次条缩略图。

![杏纸藏蓝、夜幕紫、薄荷青柠、珊瑚印刷（默认）和乌金的头条与次条封面](docs/preview.png)

## 版式与输出

| `--mode` / 配置 `mode` | PNG 输出 | 布局 |
| --- | --- | --- |
| `拼接` / `sheet`（默认） | `sheet.png`，1340 × 400 | 左侧完整头条（940 × 400），右侧完整次条（400 × 400）；可直接交给 `publish-to-wxmp`。 |
| `头条` / `lead` | `lead.png`，940 × 400 | 一行严格居中，兼顾单图文居中观感与多图文底部悬浮标题避让；适合横版，**不保证**居中裁方后仍完整 |
| `次条` / `secondary` | `secondary.png`，400 × 400 | 两行分别居中，只在第一行底部加色条 |
| `两张` / `both` | 上述两张 | 同篇分别排字，不拉伸、不互裁 |
| `单图` / `single` | `single.png`，940 × 400 | 两行和色条全在中央 400 × 400；中心裁区为 `x=[270,670)`。横版同样是两行，不是左右拼图 |

所有版式都支持上方中央聚光的单色系背景，色条随字宽与字号等比缩放并始终位于字后；字号上限与缩略图可读性下限按字体标称字身计量，兼容中英混排、大小写与下行字母（如 `g`、`p`、`y`）。设置相同的 `light`、`base` 即可改为严格纯色。输出按次放在独立 `run-*` 目录，不覆盖旧图。**默认根目录是系统临时目录下的 `wxmp-cover/`**，不是项目里的 `./tmp`；临时文件可能被系统清理，要长期保存请指定目录。

## 配置

配置文件固定为 `~/.config/skills/wxmp-cover/config.json`，不跟随 `XDG_CONFIG_HOME`。优先级为 **本次调用 > 用户配置 > 内置默认**。没有配置文件也能出图，命令不会自动创建或修改配置。

| 顶层配置项 | 作用 |
| --- | --- |
| `mode` | 决定生成哪些封面，默认 `sheet`（拼接）。可选值见[版式与输出](#版式与输出)。 |
| `theme` | 选择常用主题，填写内置或自定义主题的标识，默认 `coral-press`。 |
| `themes` | 按标识定义自定义主题。只在这里添加主题不会自动选用它。 |
| `outputDir` | 最终 PNG 和 SVG 的保存目录。省略时保存到系统临时目录下的 `wxmp-cover/`。 |

### 自定义主题

[config.example.json](config.example.json) 定义了一套 `my-coral`：浅桃色到珊瑚色的渐变背景，深棕宋体配淡黄强调条。首次配置可将示例复制到上述路径；已有配置时，只需把 `my-coral` 对象合并到 `themes` 中。

| `themes.my-coral` 下的字段 | 作用 |
| --- | --- |
| `light` | 背景上方中央的颜色，控制聚光效果的亮部。 |
| `base` | 背景外围的底色。和 `light` 设置为同一颜色即为纯色背景。 |
| `ink` | 封面文字的颜色，头条和次条共用。 |
| `bar` | 文字下沿的强调条颜色。两行排版时只强调第一行。 |
| `fontWeight` | 用数字选择字重。使用随包字体时，`700` 为思源黑体 CN Bold，`900` 为思源宋体 CN Heavy。 |
| `fontFiles`（可选） | 要使用自己的字体时，按字重指定本地字体文件。示例省略此项，直接用随包字体。 |

**试用一次**：示例的 `theme` 仍为 `coral-press`。配置好后，在本 skill 目录运行：

```bash
node scripts/render.mjs --theme my-coral --mode sheet --lead 'AI Agent 落地复盘' --line 'AI Agent' --line '落地复盘'
```

**设为常用主题**：把顶层的 `theme` 改为 `"my-coral"`，之后就可以省略 `--theme`。

- 四个颜色字段均使用 `#RRGGBB`。修改后检查 56 × 56 缩略图，确保文字在背景亮部和强调条上都清晰。
- 只填部分字段时，与内置主题同名的配置沿用该主题的其余字段；新名称沿用内置珊瑚印刷的其余字段。旧配置请移除 `preset`。
- 自备字体时，在主题对象中设置 `"fontWeight": 700, "fontFiles": {"700": "fonts/品牌黑体-Bold.otf"}`。`fontFiles` 会**整体替换**随包字体表，必须包含所选字重。使用已获授权的静态 OTF/TTF，文件实际字重须与键名一致，并包含所需字形；不会合成粗体或回退到系统字体。
- 配置中的相对路径（含字体）以 `config.json` 所在目录为基准；命令行相对路径以调用目录为基准。两处均支持 `~/`（Windows 上也可写 `~\`；`~` 即 `%USERPROFILE%`）。

## 不经过 agent 直接调用 CLI

在本 skill 目录执行（可用 `--help` 查看参数）。示例是 bash 写法，PowerShell 可原样使用，cmd.exe 请把标题改用双引号：

```bash
# 1. 解析当前生效配置和版式，不生成文件；字体文件在校验文案或渲染时才读取、验证
node scripts/render.mjs --resolve

# 2. 仅校验文案是否符合排版规则，不生成文件
node scripts/render.mjs --check --lead 'Claude Code 实战指南' --line 'Claude' --line '实战指南'

# 3. 检查意向标题：合格直接渲染最终封面；不合格生成诊断预览图并说明问题
node scripts/render.mjs --preview-on-fail --lead 'Claude Code 实战指南' --line 'Claude Code' --line '实战指南'

# 4. 直接渲染（不合格直接报错退出，不输出文件）
node scripts/render.mjs --mode sheet --lead 'FDE交付' --line 'FDE' --line '交付'

# 5. 本次使用夜幕紫，不修改常用主题
node scripts/render.mjs --mode sheet --theme ultraviolet --lead 'AI Agent 落地复盘' --line 'AI Agent' --line '落地复盘'
```

这里传的是**选定的短词**而非 Markdown 路径。只做 `lead` 时只需传一次 `--lead`，只做 `secondary/single` 时只需两次 `--line`。成功渲染最终封面时 stdout 是 JSON，含实际模式、选中主题、字体、`files[].{layout,lines,svg,png}` 及 `wechat`。交给 `publish-to-wxmp` 时，先把封面复制到发布副本所在目录（或将 `--output-dir` 指到该目录），再把 `wechat` 下的封面字段写入发布副本的同名区：默认是 `cover_sheet`，不必拆图；显式指定 `--mode both` 或保留配置 `"mode": "both"` 仍交付两个路径 `cover`、`secondary_cover`。使用 `--preview-on-fail` 且标题不合格时，返回 `ok: false`、`issues` 与 `preview.{png,svg}`（默认写入系统临时目录 `wxmp-cover/preview-*`，不污染配置的正式 `outputDir`；显式传 `--output-dir` 时写入该目录）。出错时 stderr 给出原因并返回非零状态。相同字体、主题、版式与短词可重建相同的 PNG（输出路径每次不同）。

维护者：封面布局在 `scripts/layout.mjs`。修改仓库的共享 `tools/wxmp-graphics/rasterize.mjs` 或升级渲染依赖时，先在仓库根目录运行 `npm run build:wxmp-graphics` 更新两个 skill 的发行文件，再运行 `npm test`。仅验证封面可用 `npm run test:cover`。测试从 CLI 读取真实 PNG，检验安全区、强调条、主题等，不用线上的微信或生图服务。随包资产及授权见 [来源与许可](assets/licenses/SOURCES.md)。

## 致谢

封面版面设计源自生财有术微信公众号，这个 skill 是 AI 参照其版式提炼出来的。

![生财有术体验卡](assets/trial-card.png)

付费社群，谨慎加入。**围观是赚不到钱的，执行才会。**
