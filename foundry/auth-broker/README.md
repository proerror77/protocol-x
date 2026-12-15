# 香港 Foundry 登录服务

`broker.mjs` 将 Google 登录结果和 Ops 服务身份转换为 Foundry Gateway 接受的 RS256 JWT。进程只监听本机回环地址。工作台使用 OAuth 设备授权流程，Ops Bridge 使用单独的服务身份。设备授权记录保存在单进程内存中，十分钟后失效，重启后需要重新发起登录。

## 运行配置

通过服务管理器传入配置。沿用当前安装的密钥、客户端、权限和主体映射。不要把密钥文件或客户端密钥提交到仓库。

| 变量 | 用途 |
| --- | --- |
| `FOUNDRY_NODE_MODULES_ANCHOR` | 已安装 Foundry 的 package.json 绝对路径，使用其现有的 jose |
| `BROKER_KEY_FILE` | 持久化签名密钥文件路径。首次创建权限为 0600。文件损坏时启动失败 |
| `BROKER_PORT` | 回环端口，默认 8788 |
| `OAUTH_ISSUER` | 与 Gateway 配置一致的 HTTPS 发行地址，路径为 `/foundry-auth/` |
| `OAUTH_AUDIENCE`、`OAUTH_TENANT_ID`、`OAUTH_GRANTED_SCOPE` | Gateway 核验的受众、租户和已授权范围 |
| `GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET`、`ALLOWED_EMAILS` | Google 网页应用配置和逗号分隔的邮箱白名单。缺少任一项时关闭 Google 登录 |
| `OAUTH_WORKBENCH_CLIENT_ID`、`TOC_WORKSPACE_SUBJECT` | 启用 Google 登录时必填。白名单中的成员共用该工作台主体，JWT 的 email 保留各自的已验证邮箱 |
| `TOC_SERVICE_CLIENT_ID`、`TOC_SERVICE_SUBJECT`、`TOC_SERVICE_CLIENT_SECRET` | Ops 服务身份。未提供密钥时关闭服务令牌入口，配置密钥后必须显式指定客户端和主体 |

程序入口为 `node foundry/auth-broker/broker.mjs`。Google 回调地址为发行地址下的 `google/callback`，公钥地址为 `.well-known/jwks.json`。Ops Bridge 的 `OPS_FOUNDRY_AUTH_URL` 对应回环入口 `http://127.0.0.1:8788/foundry-auth/oauth/service-token`。服务仅支持明确配置的身份。切换前应核对旧安装依赖的默认配置并显式补齐，尤其是工作台主体、邮箱白名单和权限范围。

## 可选的 Nginx 配置

[foundry.locations](../../deploy/ops-live/foundry.locations) 对应登录服务 8788 和 Gateway 8787。在需要启用 Foundry 的环境，将片段放在 Nginx 配置目录内，在 `protocolx-passkeys.conf` 的 HTTPS `server` 块中按实际路径引用一次。已有同路径配置时应先核对，避免重复定义。

```nginx
include /etc/nginx/snippets/foundry.locations;
```

## 隔离验证

使用 Node 22 和现有的 Foundry 依赖。测试在临时目录生成密钥，仅访问回环 HTTP，Google 令牌与公钥响应由进程内模拟服务提供。

```sh
FOUNDRY_NODE_MODULES_ANCHOR=/path/to/foundry/package.json node --test foundry/auth-broker/broker.test.mjs
```
