# 企业 SSO 统一登录系统

企业 SSO 统一登录系统是一个面向企业内部应用的统一身份认证中心，提供统一登录、统一用户资料、统一审计和第三方组织同步能力。系统支持本地账号、SAML 2.0、第三方 OAuth、MFA 多因子认证、用户与组织管理、应用管理、登录日志、审计日志、Redis 会话与限流。

## 1. 功能特性

- 本地账号登录、注册、密码重置、首次设置密码、修改密码。
- JWT Access Token、Refresh Token 轮换、退出登录 Token 撤销。
- Express Session 与 `sso_session` 全局会话 Cookie。
- SAML 2.0 IdP：Metadata、SSO、SLO、SAML Response、证书接口。
- 普通 token 回跳接入：`/auth/login?redirect=...`、`/auth/profile`，适合不解析 SAMLResponse 的内部业务系统。
- 第三方 OAuth 登录：企业微信、钉钉、飞书。
- 第三方组织同步：企业微信、钉钉、飞书用户和部门同步。
- 本地账号推送到第三方通讯录：企业微信、钉钉、飞书。
- 第三方平台完整授权资料接口：`GET /auth/profile`。
- MFA：TOTP 动态口令、二维码绑定、启用/禁用。
- 管理后台：用户、部门、SSO 应用、系统设置、登录日志、审计日志、日志导出。
- 安全能力：Redis 登录失败锁定、全局 API 限流、Access Token 黑名单、CORS 白名单、HTTPS 支持。
- 日志清理：登录日志和审计日志支持保留周期与定时清理。

## 2. 技术栈

| 层级 | 技术 |
|---|---|
| 前端 | React 18、Vite 5、React Router、Axios、lucide-react |
| 后端 | Node.js、Express、express-session、JWT、bcryptjs |
| 数据库 | MySQL 8 主用，SQLite 备用兼容 |
| 缓存/会话 | Redis、ioredis、connect-redis |
| SAML | node-forge、xml-crypto、xml2js、xmlbuilder2 |
| 邮件/MFA | nodemailer、speakeasy、qrcode |
| 定时任务 | node-cron |

## 3. 目录结构

```text
sso-system/
├─ client/                 # React + Vite 前端
│  ├─ src/
│  │  ├─ pages/            # 登录页、后台、回调页、MFA、密码设置等
│  │  ├─ hooks/            # useAuth 与 Token 自动刷新
│  │  ├─ components/       # 公共组件
│  │  ├─ App.jsx
│  │  └─ main.jsx
│  └─ package.json
├─ server/                 # Express 后端
│  ├─ src/
│  │  ├─ index.js          # 服务入口、CORS、Session、路由、HTTP/HTTPS
│  │  ├─ middleware/       # 认证中间件
│  │  ├─ models/           # DB、Redis、设置、审计、邮件、日志清理
│  │  └─ routes/           # auth/users/apps/settings/saml/oauth/mfa/sync
│  ├─ scripts/             # 数据库、迁移、维护脚本
│  ├─ uploads/             # 上传资源
│  ├─ .env.example         # 环境变量模板
│  └─ package.json
├─ sql/
│  └─ sso_sanitized_admin_only.sql  # 脱敏初始化 SQL，仅保留 admin
├─ docs/
│  └─ TECHNICAL_GUIDE.md   # 技术指南与接入指南
├─ redis/                  # Windows Redis 可执行文件
├─ start.bat               # Windows 一键启动脚本
├─ package.json
└─ README.md
```

## 4. 环境要求

- Node.js 22.x 或以上。
- MySQL 8.x，默认数据库名：`sso`。
- Redis 6.x 或以上；开发环境可选，生产环境建议必需。
- Windows 环境可使用项目内 `redis/redis-server.exe`。

## 5. 快速开始

### 5.1 安装依赖

```bash
npm run install:all
```

等价于：

```bash
npm install
cd server && npm install
cd ../client && npm install
```

### 5.2 配置环境变量

复制后端环境变量模板：

```bash
cd server
cp .env.example .env
```

核心配置示例：

```env
PORT=3001
CLIENT_URL=http://localhost:5173
SESSION_SECRET=change-this-to-random-string
JWT_SECRET=change-this-to-random-string
JWT_EXPIRES_IN=1h

DB_TYPE=mysql
DB_HOST=localhost
DB_PORT=3306
DB_USER=root
DB_PASS=your_mysql_password
DB_NAME=sso

REDIS_URL=redis://localhost:6379
USE_REDIS=true
REDIS_REQUIRED=false
REDIS_KEY_PREFIX=sso:
```

注意：

- `server/.env` 是本地运行文件，不应作为交付文件或提交到仓库。
- 生产环境必须使用强随机 `SESSION_SECRET` 与 `JWT_SECRET`。
- 数据库密码、SMTP 密码、企业微信/钉钉/飞书密钥只允许写在部署环境或 `.env` 中，不得写死到代码里。

### 5.3 初始化数据库

创建数据库：

```sql
CREATE DATABASE sso DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
```

导入脱敏初始化 SQL：

```bash
mysql -u root -p sso < sql/sso_sanitized_admin_only.sql
```

该 SQL 仅保留默认管理员账号，不包含真实用户、日志、第三方同步数据或敏感配置。

默认账号：

| 用户名 | 密码 | 角色 |
|---|---|---|
| `admin` | `Admin@123` | 管理员 |

导入后请立即修改管理员密码。

### 5.4 启动 Redis

Windows：

```bash
redis/redis-server.exe --port 6379
```

开发环境可临时关闭 Redis：

```env
USE_REDIS=false
REDIS_REQUIRED=false
```

生产环境建议开启并强制要求 Redis：

```env
USE_REDIS=true
REDIS_REQUIRED=true
```

### 5.5 启动服务

根目录并发启动：

```bash
npm run dev
```

分别启动：

```bash
cd server
npm start
```

```bash
cd client
npm run dev
```

访问地址：

| 服务 | 地址 |
|---|---|
| 前端 | `http://localhost:5173` |
| 后端 HTTP | `http://localhost:3001` |
| 健康检查 | `http://localhost:3001/health` |
| SAML Metadata | `http://localhost:3001/saml/metadata` |

## 6. 常用命令

```bash
# 安装全部依赖
npm run install:all

# 前后端并发开发
npm run dev

# 后端开发模式
cd server && npm run dev

# 后端生产启动
cd server && npm start

# 前端开发模式
cd client && npm run dev

# 前端生产构建
cd client && npm run build
```

## 7. 第三方平台接入

### 7.1 普通 token 回跳接入

适合内部 Web 系统快速接入 SSO。

第三方平台把用户重定向到 SSO 登录页：

```text
https://sso.example.com/auth/login?redirect=https%3A%2F%2Fapp.example.com%2Fsso%2Fcallback
```

用户登录成功后，SSO 会跳回第三方平台：

```text
https://app.example.com/sso/callback?token=<access_token>&provider=simple
```

第三方平台拿到 `token` 后调用完整授权资料接口：

```http
GET https://sso.example.com/auth/profile
Authorization: Bearer <access_token>
```

成功返回：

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
    "mfaEnabled": false,
    "passwordSet": true,
    "managerId": "上级ID",
    "managerDisplayName": "上级显示名"
  }
}
```

安全边界：

- `/auth/profile` 需要 Bearer Token。
- 不返回 `password_hash`、`mfa_secret`、验证码、Refresh Token、第三方应用密钥、SMTP 密码。
- 第三方平台应在服务端保存登录态，不建议把 SSO token 长期暴露在浏览器地址栏。

#### 7.1.1 证书管理系统接入示例

证书管理系统采用普通 token 回跳方式，不解析 SAMLResponse。后台应用配置建议如下：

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

证书管理系统应配置：

```env
SSO_BASE_URL=http://127.0.0.1:3001
SSO_LOGIN_URL=http://127.0.0.1:3001/auth/login
SSO_REDIRECT_PARAM=redirect
SSO_USER_INFO_URL=http://127.0.0.1:3001/auth/profile
SSO_CALLBACK_PATH=/api/auth/sso/callback
```

#### 7.1.2 应用列表“SSO 登录”按钮规则

用户在 SSO 前端应用列表点击“SSO 登录”时：

- 如果应用 `ACS URL` 包含 `/api/auth/sso/callback`，前端按普通 token 回跳打开：

```text
<acs_url>?token=<sso_token>&provider=simple
```

- 其他应用默认按 SAML 方式调用 `/saml/assertion`，再向应用 ACS URL POST `SAMLResponse`。

这个规则用于兼容普通 token 回跳应用和标准 SAML 应用。

### 7.2 SAML 接入

适合支持 SAML 2.0 的企业系统。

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

### 7.3 全局会话检查

第三方系统如需检查浏览器是否已有 SSO 登录态，可调用：

```http
GET /auth/session-check
```

该接口依赖浏览器携带 `sso_session` Cookie，适合与同域或可信跨域 Cookie 配置配合使用。

## 8. API 概览

### 8.1 基础接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 健康检查 |
| GET | `/api/info` | 系统信息与 SAML EntityID |

### 8.2 认证 `/auth`

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/auth/login` | 账号密码登录 |
| GET | `/auth/login` | 简单重定向登录，供测试 SP 或轻量接入使用 |
| POST | `/auth/register` | 注册 |
| POST | `/auth/logout` | 退出登录 |
| POST | `/auth/refresh` | Refresh Token 轮换 |
| GET | `/auth/verify` | 校验 Access Token，返回 JWT 基础信息 |
| GET | `/auth/me` | 当前登录用户完整信息，供 SSO 前端使用 |
| GET | `/auth/profile` | 第三方平台完整授权用户资料接口，需 Bearer Token |
| GET | `/auth/session-check` | 全局会话检查 |

### 8.3 管理 `/api/users`

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/users` | 用户列表 |
| POST | `/api/users` | 创建用户 |
| GET | `/api/users/stats` | 统计数据 |
| GET | `/api/users/logs` | 登录日志 |
| GET | `/api/users/audit-logs` | 审计日志 |
| POST | `/api/users/logs/cleanup` | 清理过期日志 |

### 8.4 应用、设置、第三方同步

| 前缀 | 说明 |
|---|---|
| `/api/apps` | SSO 应用管理 |
| `/api/settings` | 系统设置、登录页配置、公开注册选项 |
| `/api/mfa` | TOTP MFA |
| `/saml` | SAML IdP |
| `/oauth` | 企业微信、钉钉、飞书 OAuth |
| `/api/sync` | 第三方组织/用户同步 |

## 9. 关键配置说明

### 9.1 服务地址

后台系统设置中维护服务端与客户端地址：

- `server_protocol`、`server_host`、`server_port`
- `client_protocol`、`client_host`、`client_port`

`SAML_ENTITY_ID` 建议留空，让系统按服务地址自动生成：

```text
{serverUrl}/saml/metadata
```

### 9.2 第三方账号密码规则

- 本地注册、后台创建、管理员重置、本人设置/修改密码：`password_manual=1`。
- 企业微信、钉钉、飞书同步或 OAuth 自动创建账号：`password_manual=0`，不生成随机本地密码。
- 判断用户是否设置本地密码时，必须同时满足：合法 bcrypt `password_hash` 且 `password_manual=1`。
- 本地账号推送到企业微信、钉钉、飞书后仍保持 `source='local'`，不会改变本地密码属性。

### 9.3 Redis Key

| Key 模式 | 用途 |
|---|---|
| `sso:sess:*` | Express Session |
| `sso:refresh:*` | Refresh Token 数据 |
| `sso:user_refresh_tokens:*` | 用户 Refresh Token 集合 |
| `sso:ratelimit:*` | 登录/全局限流 |
| `sso:login:fail:*` | 登录失败计数 |
| `sso:login:lock:*` | 登录锁定状态 |
| `sso:token:revoke:user:*` | 用户级 Access Token 撤销时间戳 |

## 10. 生产部署建议

- 使用正式域名和可信 HTTPS 证书。
- 设置 `NODE_ENV=production`。
- 设置强随机 `SESSION_SECRET`、`JWT_SECRET`。
- 设置 `REDIS_REQUIRED=true` 并使用稳定 Redis 服务。
- 检查 CORS 白名单和后台服务地址。
- 导入脱敏 SQL 后立即修改默认管理员密码。
- 在后台重新配置 SMTP、企业微信、钉钉、飞书、SAML 应用等敏感配置。
- 配置数据库备份、日志保留周期和自动清理策略。
- 发布前执行完整回归测试，覆盖登录、MFA、OAuth、同步、SAML、日志和限流。

## 11. 交付文件

- `sql/sso_sanitized_admin_only.sql`：脱敏初始化 SQL，仅保留 admin 用户。
- `docs/TECHNICAL_GUIDE.md`：技术指南与第三方接入说明。
- `README.md`：项目说明、部署入口和接入入口。
