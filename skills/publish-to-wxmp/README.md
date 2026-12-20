# publish-to-wxmp

把 Markdown 笔记发布到微信公众号**草稿箱**的 agent skill:本地排版渲染 + 服务端 token 代理,最终群发永远由人工在公众号后台完成。

流程与工具契约见 [SKILL.md](SKILL.md) 与 [WXPUSH.md](WXPUSH.md)(CLI 命令的 source of truth)。

## 安装

```bash
npx skills add imliushiqi/zimeiti-skill --skill publish-to-wxmp
```

要求 Node ≥22.20,正式支持 macOS、Linux 与 Windows。直接用 `node <skill 目录>/scripts/wxpush.mts ...` 运行,不要 `./` 执行;Windows 上配置位于 `%USERPROFILE%\.config\skills\publish-to-wxmp\`。

文档中已有的 Mermaid 图表由随包 Pele、resvg WASM 和完整简体中文字体离线渲染成 PNG,无需另装浏览器、图像工具、字体或 npm 依赖。字体/WASM 约 19 MB(未压缩),另有预构建 JS。渲染规则及失败处理见 [DIAGRAMS.md](DIAGRAMS.md)。

需要配套部署服务端(持有 AppSecret、统一管理 access_token),见 [wxmp-server 部署指南](https://github.com/imliushiqi/zimeiti-skill/blob/main/wxmp-server/deploy.md)与[安全设计](https://github.com/imliushiqi/zimeiti-skill/blob/main/docs/security.md)。

## 运行时联网说明

普通 Markdown 排版和 Mermaid 成图在本地完成。**如果有 `plantuml` 代码块，仅执行 `build` 就会向第三方发送图表源码**，不必等到上传或推送。请先在发布副本中脱敏；需要离线时，可把该代码块的语言标记改为 `text` 展示源码。

| 操作 | 访问对象与用途 |
| --- | --- |
| `build` 遇到 PlantUML | 排版引擎将图表源码编码到请求 URL 中，访问 `https://www.plantuml.com/plantuml` 获取 SVG。编码不是加密。 |
| `doctor` | 检查所配置的 `api_base` 服务端是否可达及支持哪些功能。 |
| `upload` | 先从正文中引用的 HTTP(S) 地址下载远程图片，再将未命中缓存的图片经服务端上传到微信 CDN。 |
| `preview` | 预览服务只监听 `127.0.0.1`。浏览器会直接加载 HTML 中的远程资源，包括上传后的微信 CDN 图片。 |
| `push` / `push --update` | 通过服务端检查所需能力、上传封面并创建或更新草稿，发送正文 HTML 和草稿元数据。 |

## 配置

```bash
# ~/.config/skills/publish-to-wxmp/config.json
{ "api_base": "https://wx.example.com", "author": "", "theme": "default" }
export WXMP_API_TOKEN=<与服务端 WX_TOKEN 一致>
```

- 需要连接服务端时提供 `api_base` 或 env `WXMP_API_BASE`,其余可选;各字段与缺配置行为见 [WXPUSH.md](WXPUSH.md)。
- 仅支持上述固定位置,不受 `XDG_CONFIG_HOME` 影响;`WXMP_CONFIG_DIR` 已移除,旧配置不读取、不回退、不自动迁移。Windows 上 `~` 即 `%USERPROFILE%`。
- 配置、自定义主题与运行时状态(image-cache、output、草稿登记)都在 skill 目录之外,重装/更新 skill 不会覆盖;只有运行时状态保留从旧 `.bin/` 布局迁移的行为。

## 验证

```bash
node <skill 目录>/scripts/wxpush.mts doctor   # 检查依赖、服务可达性和拼接封面能力
```

## 使用方式

已设置 `disable-model-invocation: true`，默认不占用上下文，不会由普通提示词自动触发，需通过 `/publish-to-wxmp <指令>` 显式调用：

```text
/publish-to-wxmp 复盘.md
/publish-to-wxmp 复盘.md 用 example-midnight 主题，留言设为仅粉丝可留言
```

使用 `wxmp-cover` 时，直接把它的输出路径写入 `wechat.cover_sheet`（或传 `--cover-sheet`）推送拼接 PNG，不必复制进发布副本所在目录；头条、次条分别取左右裁区；两张独立图片和普通单封面仍受支持，详见 [WXPUSH 封面](WXPUSH.md#封面)。

## 自定义主题

设计或修改主题时，参阅 [wxmp 主题设计指南](THEMES.md)，检查同一套样式在微信亮色、暗色和手机窄屏下的表现。

将自定义主题放在 `~/.config/skills/publish-to-wxmp/themes/<name>.yaml`（也支持 `.yml`），文件名即主题名（安装目录的 `themes/` 仅提供示例，如 [`themes/example-midnight.yaml`](themes/example-midnight.yaml)）。主题选择优先级、可选 `pele` 图表配色契约与构建新鲜度规则详见 [WXPUSH.md](WXPUSH.md#themes) 与 [构建新鲜度](WXPUSH.md#构建新鲜度)；修改所选主题后须重新 `build → upload → preview` 并在手机宽度确认，图表验收见 [DIAGRAMS.md](DIAGRAMS.md)。
