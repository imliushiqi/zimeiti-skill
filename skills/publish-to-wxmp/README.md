# publish-to-wxmp

把 Markdown 笔记发布到微信公众号**草稿箱**的 agent skill:本地排版渲染 + 服务端 token 代理,最终群发永远由人工在公众号后台完成。

流程与工具契约见 [SKILL.md](SKILL.md) 与 [WXPUSH.md](WXPUSH.md)(CLI 命令的 source of truth)。

## 安装

请从[生财 SkillHub](https://scys.com/skillhub/skills/skl_publish-to-wxmp) 安装本版 `0.1.0`，按平台提供的 SHA-256 校验下载包，不要再用 GitHub 默认分支覆盖安装。

要求 Node ≥22.20，支持 macOS 与无桌面的 Linux。直接用 `node <skill 目录>/scripts/wxpush.mts ...` 运行，不需要 npm 运行时依赖。

文档中已有的 Mermaid 图表由 Pele、resvg WASM 和 Noto 简体中文字体离线渲染成 PNG,无需另装浏览器、图像工具、字体或 npm 依赖。渲染规则及失败处理见 [DIAGRAMS.md](DIAGRAMS.md)。

### 图表字体与渲染引擎从哪里来

Noto Sans CJK SC（16 MB）和 resvg WASM（2.4 MB）从 GitHub 安装时随包提供，完全离线；从生财 SkillHub 安装时受单文件大小限制不随包，**首次 `build` 含 mermaid 图块的笔记时自动下载**，两份文件都从固定版本的官方发布获取，`engine/diagram-assets/assets.manifest.json` 里锁定 SHA-256，校验不通过会拒绝使用并提示手动下载；缓存在系统临时目录下的 `skills/publish-to-wxmp/assets/`。没有图表的笔记不会下载任何东西，`doctor` 也不会。

需要配套部署服务端(持有 AppSecret、统一管理 access_token)。服务端不在本 skill 包内，源码与部署步骤见 [SERVER.md](SERVER.md)。

## 配置

```bash
# ~/.config/skills/publish-to-wxmp/config.json
{ "api_base": "https://wx.example.com", "author": "", "theme": "default" }
export WXMP_API_TOKEN=<与服务端 WX_TOKEN 一致>
```

- 需要连接服务端时提供 `api_base` 或 env `WXMP_API_BASE`,其余可选;各字段与缺配置行为见 [WXPUSH.md](WXPUSH.md)。
- 仅支持上述固定位置,不受 `XDG_CONFIG_HOME` 影响;`WXMP_CONFIG_DIR` 已移除,旧配置不读取、不回退、不自动迁移。
- 配置、自定义主题与运行时状态(image-cache、output、草稿登记)都在 skill 目录之外,重装/更新 skill 不会覆盖;只有运行时状态保留从旧 `.bin/` 布局迁移的行为。

## 验证

```bash
node <skill 目录>/scripts/wxpush.mts doctor   # 检查依赖、服务可达性和拼接封面能力
```

已设置 `disable-model-invocation: true`，通过显式调用触发（如 `/publish-to-wxmp xx.md`）。使用 `wxmp-cover` 时，默认生成的拼接 PNG 可通过 `wechat.cover_sheet` 直接推送到草稿，头条、次条分别取左右裁区；两张独立图片和普通单封面仍受支持，详见 [WXPUSH 封面](WXPUSH.md#封面)。

## 自定义主题

设计或修改主题时，参阅 [wxmp 主题设计指南](THEMES.md)，检查同一套样式在微信亮色、暗色和手机窄屏下的表现。

将自定义主题放在 `~/.config/skills/publish-to-wxmp/themes/<name>.yaml`（也支持 `.yml`），文件名即主题名（安装目录的 `themes/` 仅提供示例，如 [`themes/example-midnight.yaml`](themes/example-midnight.yaml)）。主题选择优先级、可选 `pele` 图表配色契约与构建新鲜度规则详见 [WXPUSH.md](WXPUSH.md#themes) 与 [构建新鲜度](WXPUSH.md#构建新鲜度)；修改所选主题后须重新 `build → upload → preview` 并在手机宽度确认，图表验收见 [DIAGRAMS.md](DIAGRAMS.md)。
