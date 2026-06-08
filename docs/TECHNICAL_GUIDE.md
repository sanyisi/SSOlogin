# SSO 统一登录系统技术指南

本文档面向开发、部署、第三方平台接入和后续维护人员，说明系统架构、关键模块、认证流程、数据库设计、安全策略、第三方接入、部署流程和交付注意事项。

## 1. 总体架构

```text
浏览器 / 第三方业务系统
   │
   ├─ React 前端 client/
   │   ├─ 登录页
   │   ├─ 管理后台
   │   ├─ OAuth 回调页
   │   ├─ MFA 设置页
   │   └─ 密码设置页
   │
   └─ Express 后端 server/
       ├─ 认证中心：账号密码、JWT、Refresh Token、Session
      ├─ SAML IdP：Metadata、SSO、SLO、Assertion
      ├─ 普通 token 回跳登录：/auth/login?redirect=...
      ├─ OAuth：企业微信、钉钉、飞书
       ├─ 管理 API：用户、部门、应用、设置、日志
       ├─ 第三方资料接口：/auth/profile
       ├─ MySQL：业务数据、日志、配置
       └─ Redis：Session、Refresh Token、限流、Token 撤销
```

默认端口：

| 服务 | 端口 |
|---|---|
| 前端 Vite | 5173 |
| 后端 HTTP | 3001 |
| 后端 HTTPS | 3443 |
| Redis | 6379 |
| MySQL | 3306 |

## 2. 后端模块

### 2.1 `server/src/index.js`

职责：

- 加载环境变量。
- 初始化 Express、Helmet、CORS、JSON Body、Cookie。
- 配置 Session，优先使用 Redis，异常时可回退内存存储。
- 注册路由：`auth`、`saml`、`users`、`apps`、`mfa`、`oauth`、`settings`、`sync`。
- 启动 HTTP/HTTPS 服务。
- 启动第三方同步定时任务和日志清理定时任务。

关键点：

- 生产环境禁止使用默认 `JWT_SECRET` 和 `SESSION_SECRET`。
- CORS 白名单会动态读取系统设置中的服务端/客户端地址。
- Redis 在开发环境可选，生产环境建议必需。

### 2.2 `server/src/models/db.js`

职责：

- 提供数据库连接与 `prepare().get/all/run()` 封装。
- 支持 MySQL，保留 SQLite 兼容逻辑。
- 初始化表结构。
- 初始化默认管理员和 SAML 证书。
- 提供本地密码状态判断 `hasUserSetPassword()`。

本地密码判断规则：

```js
合法 bcrypt password_hash && password_manual = 1
```

只有满足上面条件才认为用户已设置本地密码。

### 2.3 `server/src/models/settings.js`

职责：

- 维护默认系统配置。
- 创建/读取 `system_settings`。
- 提供 `getServerUrl()` 和 `getClientUrl()`。
- 对第三方配置支持环境变量回退。

重要配置：

| 配置 | 说明 |
|---|---|
| `server_protocol/server_host/server_port` | 后端服务地址 |
| `client_protocol/client_host/client_port` | 前端服务地址 |
| `allow_profile_contact_edit` | 第三方同步账号联系方式编辑总开关 |
| `register_email_verification_required` | 注册邮箱验证码开关 |
| `wechat_work_*` | 企业微信配置 |
| `feishu_*` | 飞书配置 |
| `dingtalk_*` | 钉钉配置 |
| `smtp_*` | 邮件发送配置 |

### 2.4 `server/src/routes/auth.js`

职责：

- 登录、注册、退出、刷新 Token、当前用户、SSO Session 检查。
- 普通 token 回跳登录入口 `/auth/login?redirect=...`。
- 密码重置、邮箱验证码、修改密码。
- 第三方平台完整授权资料接口 `/auth/profile`。
- 登录成功/失败日志。

关键点：

- 登录/退出日志操作者应写真实用户 `display_name`，而不是 `system`。
- 注册写入 `source='local'` 和 `password_manual=1`。
- 第三方账号首次设置密码不要求旧密码；已设置后修改必须校验旧密码。
- `/auth/profile` 需要 Bearer Token，返回完整非敏感用户资料。

### 2.5 `server/src/routes/users.js`

职责：

- 用户 CRUD、状态、角色、编辑资料。
- 部门管理与用户部门关系。
- 登录日志、审计日志、统计、导出、清理。
- 管理员重置密码。

关键点：

- 面向用户展示的登录人/操作者统一使用 `display_name`。
- 登录统计要排除 `sync_%` 同步记录。
- 日期过滤建议使用表别名，例如 `ll.created_at`，避免 JOIN 字段歧义。

### 2.6 `server/src/routes/sync.js`

职责：

- 企业微信、钉钉、飞书组织/用户拉取同步。
- 本地用户推送到第三方通讯录。
- 定时同步。

关键点：

- 第三方同步自动创建用户：`password_manual=0`，不生成随机密码。
- 空手机号、占位邮箱不得覆盖真实联系方式。
- 本地账号推送第三方后仍保持 `source='local'`。
- 第三方同步时间使用上海时区 24 小时制展示。

### 2.7 `server/src/routes/oauth.js`

职责：

- 企业微信扫码登录。
- 钉钉、飞书 OAuth 登录。
- OAuth state 校验和回调处理。

关键点：

- OAuth 自动创建账号应视为第三方账号，`password_manual=0`。
- 企业微信已有有效邮箱 + 有效手机号时应跳过二次验证。
- 判断有效联系方式时应使用项目规定的邮箱/手机号正则。

## 3. 前端模块

### 3.1 `client/src/hooks/useAuth.jsx`

职责：

- 保存和清理 Access Token / Refresh Token。
- 设置 Axios Authorization Header。
- 401 自动刷新 Token。
- 初始化时优先校验本地 Token，失败后回退 `session-check`。
- 提供 `login()`、`logout()`、`updateUser()`。

### 3.2 `client/src/pages/LoginPage.jsx`

职责：

- 账号密码登录。
- 注册与邮箱验证码。
- 密码重置。
- 第三方登录按钮展示。
- 登录页样式读取。
- 支持 `redirect` 参数；登录成功后优先跳回第三方平台并携带 `token/provider`。

### 3.3 `client/src/pages/AdminPage.jsx`

职责：

- 用户、部门、应用、设置、第三方同步、日志审计等后台功能。
- 用户控制台应用列表支持“SSO 登录”：普通 token 回跳应用直接打开 ACS URL 并附加 token；SAML 应用继续提交 SAMLResponse。
- 展示当前登录人 `display_name`。
- 第三方账号联系方式编辑权限控制。

### 3.4 `client/src/pages/PasswordSetup.jsx`

职责：

- 第三方账号首次设置本地密码。
- 已有本地密码用户修改密码。
- 成功后刷新用户状态。

## 4. 数据库设计

### 4.1 核心表

| 表 | 说明 |
|---|---|
| `users` | 用户主表 |
| `departments` | 部门表 |
| `user_departments` | 用户-部门关系 |
| `sso_apps` | SSO 应用配置 |
| `login_logs` | 登录日志 |
| `audit_logs` | 审计日志 |
| `password_reset_tokens` | 密码重置令牌 |
| `email_verification_codes` | 邮箱验证码 |
| `oauth_connections` | OAuth 账号绑定 |
| `saml_certs` | SAML 证书 |
| `saml_sessions` | SAML 会话 |
| `system_settings` | 系统设置 |

### 4.2 `users` 关键字段

| 字段 | 说明 |
|---|---|
| `username` | 登录用户名 |
| `email` | 邮箱，空值应使用 NULL 或有效邮箱，避免唯一索引冲突 |
| `password_hash` | bcrypt 密码哈希，不对第三方平台输出 |
| `password_manual` | 是否人工设置本地密码 |
| `display_name` | 页面和日志展示名 |
| `source` | `local`、`wechat`、`dingtalk`、`feishu` 等来源 |
| `wechat_userid` | 企业微信用户 ID |
| `dingtalk_userid` | 钉钉用户 ID |
| `email_manual` | 邮箱是否人工维护 |
| `phone_manual` | 手机号是否人工维护 |
| `manager_id` | 上级用户 ID |

### 4.3 脱敏初始化 SQL

交付 SQL：

```text
sql/sso_sanitized_admin_only.sql
```

特点：

- 删除并重建业务表。
- 仅插入 `admin` 管理员账号。
- 不包含真实用户、组织、登录日志、审计日志、验证码、第三方绑定、第三方密钥。
- 默认管理员密码：`Admin@123`。

导入方式：

```bash
mysql -u root -p sso < sql/sso_sanitized_admin_only.sql
```

## 5. 第三方平台接入指南

### 5.1 普通 token 回跳模式

适合内部 Web 平台快速接入。

#### 第一步：第三方平台跳转到 SSO 登录页

```text
https://sso.example.com/auth/login?redirect=https%3A%2F%2Fapp.example.com%2Fsso%2Fcallback
```

参数说明：

| 参数 | 说明 |
|---|---|
| `redirect` | 第三方平台回调地址，需 URL 编码 |

#### 第二步：用户登录 SSO

用户可以使用：

- 本地账号密码；
- MFA；
- 企业微信；
- 钉钉；
- 飞书。

#### 第三步：SSO 回跳第三方平台

登录成功后，SSO 会跳转到：

```text
https://app.example.com/sso/callback?token=<access_token>&provider=simple
```

参数说明：

| 参数 | 说明 |
|---|---|
| `token` | SSO Access Token |
| `provider` | 登录来源，普通账号密码为 `simple` |

#### 第四步：第三方平台获取完整用户资料

```http
GET https://sso.example.com/auth/profile
Authorization: Bearer <access_token>
```

返回示例：

```json
{
  "success": true,
  "authorized": true,
  "scope": "full",
  "scopes": [
    "profile:read",
    "contact:read",
    "organization:read",
    "third_party_accounts:read",
    "security_status:read"
  ],
  "user": {
    "id": "用户ID",
    "username": "用户名",
    "email": "邮箱",
    "phone": "手机号",
    "displayName": "显示名称",
    "avatar": "头像",
    "role": "角色",
    "department": "部门",
    "jobTitle": "职位",
    "employeeId": "工号",
    "source": "账号来源",
    "thirdPartyAccounts": [],
    "createdAt": "创建时间",
    "updatedAt": "更新时间",
    "mfaEnabled": false,
    "lastLogin": "最后登录时间",
    "emailManual": true,
    "phoneManual": true,
    "passwordSet": true,
    "managerId": "上级ID",
    "managerUsername": "上级用户名",
    "managerDisplayName": "上级显示名"
  }
}
```

错误返回：

```json
{
  "error": "Token 无效或已过期",
  "code": "INVALID_TOKEN"
}
```

接入建议：

- 第三方平台拿到 token 后，应由后端调用 `/auth/profile` 换取用户资料。
- 第三方平台应建立自己的登录态，不建议长期保存 SSO Access Token。
- URL 中的 token 使用后建议立即从浏览器地址栏清理。
- 如第三方平台只需要基础校验，也可以调用 `/auth/verify`。

#### 证书管理系统接入示例

证书管理系统采用普通 token 回跳模式，不解析 SAMLResponse。后台应用配置建议如下：

| 配置项 | 本地联调值 | 正式部署值 |
|---|---|---|
| 应用名称 | `证书管理系统` | `证书管理系统` |
| Logo 文字 | `ZS` | `ZS` |
| 应用首页 | `http://localhost:3002/` | `https://域名/` |
| ACS URL | `http://localhost:3002/api/auth/sso/callback` | `https://域名/api/auth/sso/callback` |
| SLO URL | 可留空 | 可留空 |
| Entity ID | `http://localhost:3002` | `https://域名` |

本地联调时，SSO 服务地址通常为：

| 服务 | 地址 |
|---|---|
| SSO 前端 | `http://127.0.0.1:5173` |
| SSO 后端 | `http://127.0.0.1:3001` |
| 登录入口 | `http://127.0.0.1:3001/auth/login` |
| 用户资料接口 | `http://127.0.0.1:3001/auth/profile` |

证书管理系统本地联调环境变量示例：

```env
SSO_BASE_URL=http://127.0.0.1:3001
SSO_LOGIN_URL=http://127.0.0.1:3001/auth/login
SSO_REDIRECT_PARAM=redirect
SSO_USER_INFO_URL=http://127.0.0.1:3001/auth/profile
SSO_CALLBACK_PATH=/api/auth/sso/callback
```

#### 应用列表“SSO 登录”按钮规则

用户在 SSO 前端应用列表点击“SSO 登录”时：

- 如果应用 `ACS URL` 包含 `/api/auth/sso/callback`，前端按普通 token 回跳方式打开：

```text
<acs_url>?token=<sso_token>&provider=simple
```

- 其他应用默认按 SAML 方式调用 `/saml/assertion`，并向应用 ACS URL POST `SAMLResponse`。

该规则用于兼容普通 token 回跳应用和标准 SAML 应用。

### 5.2 SAML 2.0 接入模式

适合支持 SAML 的企业系统。

| 配置项 | 值 |
|---|---|
| IdP Metadata | `{serverUrl}/saml/metadata` |
| SSO URL | `{serverUrl}/saml/sso` |
| SLO URL | `{serverUrl}/saml/slo` |
| 证书 | `{serverUrl}/saml/cert` 或 Metadata 中的证书 |
| SP EntityID | 在后台应用管理中配置 |
| ACS URL | 第三方平台 SAML 回调地址 |

SAML Response 当前包含：

```text
NameID = email
username
email
displayName
role
```

### 5.3 全局 SSO Session 检查

接口：

```http
GET /auth/session-check
```

用途：

- 第三方系统检查浏览器是否已有 SSO 登录态。
- 依赖浏览器携带 `sso_session` Cookie。
- 适合统一域名或已正确配置跨站 Cookie 的场景。

## 6. 认证与会话流程

### 6.1 账号密码登录

1. 用户提交用户名和密码。
2. 后端查询用户并检查状态。
3. 校验 bcrypt 密码。
4. 如启用 MFA，进入 MFA 验证。
5. 签发 Access Token 和 Refresh Token。
6. 写入登录日志和审计日志。
7. 前端保存 Token。
8. 如果存在 `redirect`，回跳第三方平台；否则进入 SSO 后台/仪表盘。

### 6.2 Token 刷新

1. 前端请求返回 401。
2. Axios 拦截器调用 `/auth/refresh`。
3. 后端校验 Refresh Token，并执行轮换。
4. 前端用新 Access Token 重试原请求。
5. 刷新失败则清理本地 Token 并跳转登录页。

### 6.3 退出登录

1. 前端调用 `/auth/logout`。
2. 后端撤销 Refresh Token。
3. 清理 Session / Cookie。
4. 写入真实用户的退出日志。

## 7. 第三方账号与本地密码

### 7.1 来源规则

| 场景 | `source` | `password_manual` |
|---|---|---|
| 网站注册 | `local` | `1` |
| 后台创建用户 | `local` | `1` |
| 管理员重置密码 | 不改变来源 | `1` |
| 用户本人首次设置密码 | 不改变来源 | `1` |
| 企业微信同步创建 | `wechat` | `0` |
| 钉钉同步创建 | `dingtalk` | `0` |
| 飞书同步创建 | `feishu` | `0` |
| OAuth 自动创建 | 对应第三方 | `0` |
| 本地账号推送第三方 | 保持 `local` | 保持原值 |

### 7.2 修改密码规则

- `hasUserSetPassword(user) === false`：首次设置密码，不要求旧密码。
- `hasUserSetPassword(user) === true`：修改密码，必须校验旧密码。

### 7.3 联系方式保护

- 第三方同步时，空手机号和占位邮箱不能覆盖真实值。
- 已人工维护的邮箱/手机号优先保留。
- 企业微信登录已有有效邮箱 + 有效手机号时跳过二次验证。

## 8. API 汇总

### 8.1 基础接口

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/health` | 否 | 健康检查 |
| GET | `/api/info` | 否 | 系统信息与 SAML EntityID |

### 8.2 认证接口 `/auth`

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| POST | `/auth/login` | 否 | 账号密码登录 |
| GET | `/auth/login` | 否 | 简单重定向登录，供测试 SP 或轻量接入使用 |
| POST | `/auth/register` | 否 | 用户注册 |
| POST | `/auth/logout` | 可选 | 退出登录并撤销 refresh token |
| POST | `/auth/refresh` | 否 | Refresh Token 轮换 |
| GET | `/auth/verify` | Bearer Token | 校验 Access Token，返回 JWT 基础信息 |
| GET | `/auth/me` | Bearer Token / SSO Cookie | 当前登录用户完整信息，供 SSO 前端使用 |
| GET | `/auth/profile` | Bearer Token / SSO Cookie | 第三方平台完整授权用户资料接口 |
| GET | `/auth/session-check` | SSO Cookie | 全局会话检查 |

### 8.3 管理接口

| 前缀 | 说明 |
|---|---|
| `/api/users` | 用户、部门、日志、审计、统计 |
| `/api/apps` | SSO 应用管理 |
| `/api/settings` | 系统设置、登录页配置、公开注册选项 |
| `/api/mfa` | TOTP MFA |
| `/saml` | SAML IdP |
| `/oauth` | 企业微信、钉钉、飞书 OAuth |
| `/api/sync` | 第三方组织/用户同步 |

## 9. 安全配置建议

### 9.1 必改项

生产环境必须配置：

```env
NODE_ENV=production
SESSION_SECRET=强随机字符串
JWT_SECRET=强随机字符串
REDIS_REQUIRED=true
USE_REDIS=true
```

### 9.2 HTTPS 与 Cookie

- 本地可使用自签名证书。
- 生产环境必须使用可信 CA 证书。
- Cookie 在跨站 SSO 场景中通常需要 `SameSite=None; Secure`。
- 如果使用反向代理，需要正确透传 `X-Forwarded-Proto` 和 Host。

### 9.3 日志与敏感信息

- 登录日志和审计日志不得记录密码、验证码、Token、第三方密钥。
- 导出日志时注意 CSV 注入防护。
- 交付 SQL 不应包含真实用户、手机号、邮箱、登录 IP、User-Agent、第三方绑定信息。
- `server/.env` 不应提交或交付。
- 不允许在脚本中硬编码数据库密码、SMTP 密码或第三方 Secret。

### 9.4 `/auth/profile` 安全边界

该接口返回完整非敏感用户资料，但不会返回：

```text
password_hash
mfa_secret
验证码
Refresh Token
企业微信/钉钉/飞书应用密钥
SMTP 密码
```

第三方平台应在服务端调用该接口，避免在前端长期暴露 Access Token。

## 10. 部署流程

1. 准备 MySQL、Redis、Node.js。
2. 创建数据库 `sso`。
3. 导入 `sql/sso_sanitized_admin_only.sql`。
4. 安装依赖。
5. 配置 `server/.env`。
6. 构建前端：

```bash
cd client
npm run build
```

7. 启动后端：

```bash
cd server
NODE_ENV=production npm start
```

8. 配置反向代理，将正式域名转发到前端静态资源和后端 API。
9. 登录后台，立即修改 admin 密码。
10. 重新配置服务地址、SMTP、企业微信、钉钉、飞书、SAML 应用。
11. 执行登录、Token 刷新、MFA、OAuth、SAML、日志、同步、`/auth/profile` 回归测试。

## 11. 运维检查清单

### 11.1 每次发布前

- [ ] `.env` 不含默认密钥。
- [ ] 代码中没有硬编码数据库密码或第三方 Secret。
- [ ] Redis 连接正常。
- [ ] MySQL 连接池正常。
- [ ] `/health` 返回正常。
- [ ] 前端能正常登录。
- [ ] `/auth/me` 返回 `displayName` 和正确 `passwordSet`。
- [ ] `/auth/profile` 使用 Bearer Token 可以返回用户资料。
- [ ] 第三方平台 `redirect` 回跳可以正常携带 token。
- [ ] 管理后台统计、登录日志、审计日志正常。
- [ ] SAML Metadata 地址与后台服务地址一致。
- [ ] 第三方同步不会覆盖人工维护联系方式。

### 11.2 每次导入脱敏 SQL 后

- [ ] 仅存在 admin 用户。
- [ ] 修改默认密码。
- [ ] 重配第三方和 SMTP 密钥。
- [ ] 检查 `system_settings` 服务地址。
- [ ] 检查 SAML 证书是否已生成或系统启动后自动生成。

## 12. 常见问题

### 12.1 登录后没有跳回第三方平台，直接进入 SSO 主页

检查：

- 登录页 URL 是否包含 `redirect` 参数。
- `redirect` 是否经过 URL 编码。
- 第三方回调地址是否在允许范围内。
- 前端是否已重新构建并部署最新版本。

正确示例：

```text
/login?redirect=https%3A%2F%2Fapp.example.com%2Fsso%2Fcallback
```

### 12.2 第三方平台拿到 token 后如何获取用户资料

调用：

```http
GET /auth/profile
Authorization: Bearer <token>
```

如果只想验证 token，可调用：

```http
GET /auth/verify
Authorization: Bearer <token>
```

### 12.3 admin 登录提示密码错误

检查：

- 数据库中 `admin.password_hash` 是否为合法 bcrypt。
- `password_manual` 是否为 `1`。
- `source` 是否为 `local`。
- 是否曾被第三方同步错误覆盖。

### 12.4 第三方账号显示“已有密码”

检查：

- 第三方创建账号是否写了 `password_manual=0`。
- 前端是否使用 `/auth/me` 的最新 `passwordSet`。
- 后端是否统一使用 `hasUserSetPassword()`。

### 12.5 同步时间显示不对

检查：

- 后端格式化是否使用 `Asia/Shanghai`。
- 是否使用 24 小时制。
- 数据库时间是否被当作 UTC/本地时间重复转换。

### 12.6 企业微信仍要求二次验证

检查：

- 邮箱是否满足有效邮箱正则。
- 手机号是否满足有效手机号正则。
- 判断逻辑是否要求“有效邮箱 + 有效手机号”同时成立。
- 是否出现占位邮箱或空手机号。

### 12.7 Redis 中文路径启动异常

Windows 中文路径下某些 Redis 配置文件可能编码异常。建议：

- 生产环境使用独立 Redis 服务。
- 开发环境直接运行 `redis-server.exe --port 6379`，避免加载乱码配置。

## 13. 交付说明

当前交付重点：

- 代码保留完整功能。
- 数据库导出使用脱敏初始化 SQL：`sql/sso_sanitized_admin_only.sql`。
- README 提供安装、启动、配置、第三方平台接入入口。
- 本技术指南提供后续维护和第三方系统接入依据。

如果需要进一步删除项目无关文件，由于项目位于桌面目录且涉及删除操作，应先确认具体文件清单，再执行备份和小批量删除。
