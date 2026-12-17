# imliushiqi/zimeiti-skill

用于辅助自媒体创作与发布的开源 Agent Skills 仓库。点击目录中的技能名可查看详细用法与示例。

## Skills

| Skill | 简介 |
| --- | --- |
| [catchy-title](skills/catchy-title/README.md) | 爆款标题生成：为帖子、文章或专栏分组拟标题，推荐其中 1–2 个并说明理由。 |
| [wxmp-cover](skills/wxmp-cover/README.md) | 微信公众号文字封面生成：意向标题按规则校验（合格出图、不合格给预览图与诊断），仅给文章则分析核心意图并排序推荐待选；头条／次条／拼接按配置决定，内置 [5 套主题](skills/wxmp-cover/README.md#内置主题)，支持自定义字体与配色，纯本地离线渲染。 |
| [publish-to-wxmp](skills/publish-to-wxmp/README.md) | 把 Markdown 笔记排版发布到微信公众号草稿箱（本地渲染引擎 + Mermaid 离线成图 + 自定义主题 + 真实预览），群发由人工在后台完成。 |

## 安装

任一 skill（微信相关 skill 需要 Node ≥ 22.20）：

```bash
npx skills add imliushiqi/zimeiti-skill --skill catchy-title
npx skills add imliushiqi/zimeiti-skill --skill wxmp-cover
npx skills add imliushiqi/zimeiti-skill --skill publish-to-wxmp
```

不带 `--skill` 可交互式选择。`catchy-title` 和 `wxmp-cover` 安装后即可使用。

- [wxmp-cover 主题与效果图](skills/wxmp-cover/README.md#内置主题)：默认**珊瑚印刷**，另可选杏纸藏蓝、夜幕紫、薄荷青柠、乌金。[自定义配置](skills/wxmp-cover/README.md#配置)
- [publish-to-wxmp 配置](skills/publish-to-wxmp/README.md#配置)（需配套服务端）

## 配置约定

本仓库维护的 skills 将持久化用户设置统一存放在 `~/.config/skills/<skill-name>/config.json`，其中 `<skill-name>` 取 `SKILL.md` frontmatter 的 `name`。

- `~` 为当前用户的 home；路径固定，不受 `XDG_CONFIG_HOME` 或其他配置路径环境变量影响，也不随项目或 agent 改变。
- 配置与安装目录分离，重装或更新 skill 不覆盖用户设置。

## 公开发布

`publish-to-*` 发布技能遵循 [publish-to 公共规则](docs/publish-to-rules.md)（含发布副本与正文保真、自主决策与发布前确认、笔记引用适配、发布前脱敏）。修改规范后同步随包副本，让各技能单独安装时也能读取：

```bash
cp docs/publish-to-rules.md skills/publish-to-wxmp/PUBLISH-RULES.md
```

## 服务端

`publish-to-wxmp` 需要配套的 token 代理服务（持有 AppSecret、统一管理 access_token，Docker 部署）：见 [wxmp-server/deploy.md](wxmp-server/deploy.md) 与 [安全设计](docs/security.md)。单包安装时，`skills/publish-to-wxmp/SERVER.md` 用 GitHub 绝对链接指向同一份文档。

## 生财有术 SkillHub

本仓库的 `scys-skill-hub` 分支把 `wxmp-cover` 和 `publish-to-wxmp` 适配到[生财有术 SkillHub](https://scys.com/skillhub)：每个 skill 多一个 `manifest.json`（含 `runEvents` 运行上报声明），`SKILL.md` 开头带运行上报引导句，`description` 用中文，包内不放引流物料和示意图。完整流程（合并 main → 改造 → 测试 → scys-mcp 上传 → 评论/反馈/共创处理）见 [docs/skillhub-publishing.md](docs/skillhub-publishing.md)。

```bash
node tools/skillhub-pack.mjs wxmp-cover        # 打包 + sha256 + 字节数（≤ 20 MB）
python3 -m unittest tests.test_skillhub_package  # 平台适配项回归
```

合并方向单向：`main` → `scys-skill-hub`，本分支不回流 `main`。

## 仓库结构

| 目录 | 内容 |
| --- | --- |
| `skills/` | 各独立可安装的 skill（`catchy-title`、`wxmp-cover`、`publish-to-wxmp`） |
| `wxmp-server/` | `publish-to-wxmp` 的 token 服务（Flask + Docker + GHCR 镜像） |
| `tools/wxmp-graphics/` | 两个微信 skill 共享的 SVG → PNG 实现与依赖锁 |
| `tools/skillhub-pack.mjs` | 生财 SkillHub 上传包打包脚本（`scys-skill-hub` 分支） |
| `docs/` | 设计 spec（`spec.md`）、安全设计（`security.md`）、发布公共规则（`publish-to-rules.md`）与 SkillHub 发布流程（`skillhub-publishing.md`） |

## 开发与测试

两个微信 skill 共用 `tools/wxmp-graphics/rasterize.mjs` 和同目录依赖锁。修改 SVG → PNG 实现、图表源码或依赖后，在仓库根目录重建，连同两个 skill 内的发行文件一起提交；不要手改发行副本。用户安装单个 skill 不需要构建。

```bash
npm run build:wxmp-graphics
npm test
```
