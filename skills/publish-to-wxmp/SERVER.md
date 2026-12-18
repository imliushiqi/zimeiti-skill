# 配套服务端 wxmp-server

`publish-to-wxmp` 只负责本地排版和预览。**创建草稿需要公众号 AppSecret 换取 access_token，这一步由配套服务端 `wxmp-server` 完成**，AppSecret 和 access_token 只存在于服务器，本地 skill 不接触。

## 它是什么

一个单文件 Flask 服务（Docker 部署），只做三件需要 access_token 的事：

| 接口 | 用途 |
| --- | --- |
| `PUT /publish/img` | 上传正文图片到微信 CDN，返回可放进文章的图片地址 |
| `PUT /publish` | 上传封面素材并新建草稿，返回 `media_id` |
| `PUT /publish/update` | 整篇替换已有草稿，`media_id` 不变 |
| `GET /health` | 健康检查，公开返回能力声明（`cover_sheet`、`comment`） |

所有业务接口都要求 `Authorization: Bearer <WX_TOKEN>`，token 由你部署时自己生成；服务默认只绑定 `127.0.0.1`，由反向代理终止 HTTPS。

## 去哪里拿

源码、Dockerfile、Compose 文件和完整部署步骤都在 GitHub 开源仓库，**不在本 skill 包内**。下面所有链接固定到同一个 commit（`e86e99bdbd2fdabaae5ad45efc16e679b9df9746`），不跟随默认分支；升级服务端时把 commit 与镜像 digest 一起换成本页新版本的值：

- 服务端目录：<https://github.com/imliushiqi/zimeiti-skill/tree/e86e99bdbd2fdabaae5ad45efc16e679b9df9746/wxmp-server>
- 部署文档：<https://github.com/imliushiqi/zimeiti-skill/blob/e86e99bdbd2fdabaae5ad45efc16e679b9df9746/wxmp-server/deploy.md>
- 安全设计：<https://github.com/imliushiqi/zimeiti-skill/blob/e86e99bdbd2fdabaae5ad45efc16e679b9df9746/docs/security.md>

镜像由 GitHub Actions 从该仓库构建并发布到 GHCR，按 **digest 固定**（本镜像支持 Linux amd64）：

```text
ghcr.io/imliushiqi/wxmp-server@sha256:e74b58ae97591430a19dc82309eadbad7960a47d6b4cc40ba1fc14df6067eb6e
```

该 digest 对应的镜像源码 revision 为 `3a4e51d62482eb7f3a9a51c57a05522e774b4a28`（镜像 label `org.opencontainers.image.revision`），与上面 commit 中的 `wxmp-server/` 目录内容一致。拉取后可用 `docker inspect` 核对 label 中的 revision 与本页一致再启动。

## 部署前准备

1. **一台公网服务器**，已安装 Docker 和 docker compose。
2. **公众号后台 → 设置与开发 → 基本配置**：记下 AppID、AppSecret；把服务器的**出口 IP** 加入 IP 白名单（AppSecret 即使泄露，非白名单 IP 也换不到 token）。
3. **一个域名 + 反向代理**（Caddy / Nginx）终止 TLS。服务只绑 loopback，不直接暴露。

## 部署步骤（摘要）

上游 `deploy.md` 仅供参考，启动和升级均使用本页固定摘要，不直接运行仓库默认的 Compose 配置。在上述提交的 `wxmp-server/` 目录中，先核对原始 Compose 文件，再修改镜像引用；任一校验失败则停止。

```bash
# 1. 在服务器上拿到 wxmp-server/ 目录（按上面的固定 commit clone 或只同步该目录）
echo 'eb739d9b7db679c69a2f82a6bb928736fbc0eda89953d12f3090d5aff2c65793  docker-compose.yml' | sha256sum -c -
# 2. 校验成功后，按 .env.example 在服务器上配置 .env，填入 AppID、AppSecret、自己生成的 WX_TOKEN，chmod 600 .env
# 3. 把 compose 文件里的 image 改为上面的完整镜像名（含 @sha256:…），确认后再拉取
docker compose config --images
docker compose pull
# 核对镜像 revision 后启动
docker compose up -d --pull never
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

`server health: ok` 说明服务可达；`server cover_sheet: ok` 表示服务端支持拼接封面（`wxmp-cover` 的默认输出）；`server comment: ok` 表示支持留言开关。`not advertised` 不会拦截推送，但如果拼接封面被旧版服务拒绝（HTTP 400 `missing field: cover_base64`），需要按上面的固定摘要部署步骤升级服务端。

## 没有服务端能用吗

**能排版，不能推草稿。** `build` 和 `preview` 不需要配套服务端或 `api_base`；首次使用 Mermaid 时要联网下载字体和 WASM，预览远程图片也需要联网；可以把渲染结果手动复制到公众号后台编辑器。`upload`、`push` 和 `doctor` 的服务检查需要服务端。

## 多人共用

服务端按单用户、单公众号设计，所有设备共用同一个 `WX_TOKEN`。团队多人使用时各自部署一套，或共用一套服务端但共用同一公众号的草稿箱。token 泄露时在服务端换新 token 并重启，所有设备重新配置一次即可。
