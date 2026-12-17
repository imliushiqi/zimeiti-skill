# 配套服务端 wxmp-server

`publish-to-wxmp` 只负责本地排版和预览。**创建草稿需要公众号 AppSecret 换取 access_token，这一步由配套服务端 `wxmp-server` 完成**，AppSecret 和 access_token 只存在于服务器，本地 skill 不接触。

## 它是什么

一个单文件 Flask 服务（Docker 部署），只做三件需要 access_token 的事：

| 接口 | 用途 |
| --- | --- |
| `PUT /publish/img` | 上传正文图片到微信 CDN，返回可放进文章的图片地址 |
| `POST /publish` | 上传封面素材并新建草稿，返回 `media_id` |
| `POST /publish/update` | 整篇替换已有草稿，`media_id` 不变 |
| `GET /health` | 健康检查，公开返回能力声明（`cover_sheet`、`comment`） |

所有业务接口都要求 `Authorization: Bearer <WX_TOKEN>`，token 由你部署时自己生成；服务默认只绑定 `127.0.0.1`，由反向代理终止 HTTPS。

## 去哪里拿

源码、Dockerfile、Compose 文件和完整部署步骤都在 GitHub 开源仓库，**不在本 skill 包内**：

- 仓库：<https://github.com/imliushiqi/zimeiti-skill>
- 服务端目录：<https://github.com/imliushiqi/zimeiti-skill/tree/main/wxmp-server>
- 部署文档：<https://github.com/imliushiqi/zimeiti-skill/blob/main/wxmp-server/deploy.md>
- 安全设计：<https://github.com/imliushiqi/zimeiti-skill/blob/main/docs/security.md>

镜像由 GitHub Actions 自动构建并发布到 `ghcr.io/imliushiqi/wxmp-server:latest`，可直接 `docker compose pull`。

## 部署前准备

1. **一台公网服务器**，已安装 Docker 和 docker compose。
2. **公众号后台 → 设置与开发 → 基本配置**：记下 AppID、AppSecret；把服务器的**出口 IP** 加入 IP 白名单（AppSecret 即使泄露，非白名单 IP 也换不到 token）。
3. **一个域名 + 反向代理**（Caddy / Nginx）终止 TLS。服务只绑 loopback，不直接暴露。

## 部署步骤（摘要）

完整命令和验证方法以上面的 `deploy.md` 为准，这里只说流程：

```bash
# 1. 在服务器上拿到 wxmp-server/ 目录（clone 仓库或只同步该目录）
# 2. 填环境变量：AppID、AppSecret、自己生成的 WX_TOKEN（openssl rand -hex 32），chmod 600 .env
# 3. 启动（默认拉 GHCR 镜像）
docker compose up -d
curl 127.0.0.1:8787/health          # 期望 {"ok": true, "capabilities": [...]}
# 4. 反向代理把域名转发到 127.0.0.1:8787，并强制 HTTP → HTTPS
# 5. 验证安全基线：无 token 调 /publish/img 应返回 401
```

## 让 skill 连上服务端

部署完成后，在本地写入配置（`~` 为当前用户 home，路径固定，不受 `XDG_CONFIG_HOME` 影响）：

```bash
# ~/.config/skills/publish-to-wxmp/config.json
{ "api_base": "https://wx.example.com", "author": "你的公众号署名", "theme": "default" }

# 与服务端 WX_TOKEN 一致的环境变量
export WXMP_API_TOKEN=<与服务端 .env 里的 WX_TOKEN 相同>
```

然后运行 `doctor` 检查连通性：

```bash
node <skill 目录>/scripts/wxpush.mts doctor
```

`server health: ok` 说明服务可达；`server cover_sheet: ok` 表示服务端支持拼接封面（`wxmp-cover` 的默认输出）；`server comment: ok` 表示支持留言开关。`not advertised` 不会拦截推送，但如果拼接封面被旧版服务拒绝（HTTP 400 `missing field: cover_base64`），需要在服务器上 `docker compose pull && docker compose up -d --force-recreate` 升级服务端。

## 没有服务端能用吗

**能排版，不能推草稿。** `build` 和 `preview` 完全离线，不需要服务端，也不需要 `api_base`；可以把渲染结果手动复制到公众号后台编辑器。`upload`、`push` 和 `doctor` 的服务检查需要服务端。

## 多人共用

服务端按单用户、单公众号设计，所有设备共用同一个 `WX_TOKEN`。团队多人使用时各自部署一套，或共用一套服务端但共用同一公众号的草稿箱。token 泄露时在服务端换新 token 并重启，所有设备重新配置一次即可。
