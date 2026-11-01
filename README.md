# 计算机考研 408 提分系统

面向计算机考研学生的 408 专业课提分平台。项目采用 React + TypeScript + NestJS + Prisma + PostgreSQL，覆盖智能诊断、学习计划、题库训练、错题复习、模拟考试、提分报告、教研后台和管理看板。

## 架构

```mermaid
flowchart LR
    subgraph Web["apps/web (React + TypeScript + Vite)"]
        UI[学习控制台 / 知识目录 / 错题复习 / 模拟考试]
    end
    subgraph API["apps/api (NestJS)"]
        AUTH[认证 / 邀请制 / 角色]
        STUDY[智能诊断 / 学习计划 / 提分报告]
        QB[题库训练 / 错题 / 模拟考试]
        IMPORT[题目导入 CSV/XLSX/PDF]
        TUTOR[AI Tutor]
    end
    subgraph Shared["packages/shared"]
        SH[共享类型与纯函数]
    end
    subgraph Data["数据层"]
        PG[(PostgreSQL<br/>Prisma ORM)]
    end
    UI -->|REST| API
    API --> SH
    API --> PG
    LLM[(DeepSeek 等<br/>AI API)] -.-> TUTOR
```

- **monorepo**：`apps/web`（前端）、`apps/api`（后端）、`packages/shared`（共享逻辑）由 npm workspaces 统一管理。
- **测试**：`node --test` 单测 + 集成测试（PostgreSQL）+ 浏览器 UI 验证（`verify:ui` 生成截图）。
- **CI/CD**：GitHub Actions 运行单测、集成测试、备份校验和前后端构建后发布静态站点。

## 技术栈

| 层 | 技术 |
|---|---|
| 前端 | React、TypeScript、Vite |
| 后端 | NestJS、TypeScript |
| 数据 | PostgreSQL、Prisma ORM |
| AI | DeepSeek（AI Tutor）、Tencent OCR（PDF 解析） |
| 工程 | npm workspaces、Docker、GitHub Actions |

## 本地运行

```bash
# 安装依赖
npm install

# 静态预览（前端构建产物）
npm start
```

### 管理员题库文档导入

管理员可使用 CSV/XLSX 模板导入题目；PDF 需要明确来源与处理权确认，并在审核页逐题确认。详见 [管理员导入手册](docs/admin/question-document-import.md) 和 [PDF 基准与发布门禁](docs/operations/question-import-benchmark.md)。在管理员验收三份合法 PDF 的实际质量、成本和耗时前，生产环境仅允许小型 PDF 测试文件，Excel/CSV 不受此限制。

内置 starter 题库（320 道自编题）的批量入库与验证流程见[内容入库手册](docs/operations/content-import-runbook.md)。

静态预览打开 `http://localhost:4173`。使用本地 API 和 PostgreSQL 进行全栈开发时运行：

```bash
npm run dev:migration
```

## 验证

```bash
npm test
npm run verify:ui
npm run check:local
```

`verify:ui` 会调用本机 Chrome 生成桌面和移动端截图：

- `assets/render-desktop.png`
- `assets/render-mobile.png`

### Tencent Cloud Lighthouse small-pilot deployment

The current recommended route for a 10–20 person temporary public-IP pilot—including deployment, backup, upgrade, and rollback—is the [Tencent Cloud deployment guide](docs/deploy-to-tencent-ip.md). It uses temporary HTTP only; do not reuse passwords or handle highly sensitive data before moving to a registered domain and HTTPS.

## 部署

前端构建产物位于 `apps/web/dist`：

- Build command: `npm run build:web`
- 本地完整检查：`npm run check:local`
- Output directory: `apps/web/dist`
- 独立域名设置：`VITE_PUBLIC_BASE_PATH=/`
- 公网 API 设置：`VITE_API_BASE_URL=https://<api-domain>`

可靠内测需要同时部署 NestJS API 和 PostgreSQL。GitHub Pages 未配置公网 API 时仅作为明确标识的静态演示站。

### GitHub Pages

仓库包含 `.github/workflows/deploy-pages.yml`，它在推送 `codex/deployment-ready` 分支时运行单元测试、PostgreSQL 集成测试、备份校验和前后端构建，再发布静态站点。

> **注意（历史 / 已废弃）**：`codex/deployment-ready` 是**旧默认分支**，不是当前开发分支（`feature/v3-product-refactor`），也不是生产发布路径。当前的**生产部署由项目所有者人工执行**（腾讯云服务器 + `deploy/tencent-ip/deploy.sh`，见 `docs/g1-production-deployment-runbook.md`）；Agent 不执行生产服务器操作（`AGENTS.md` §11 RULE-13）。**不要把"推送到该分支"理解为"推送即部署"。**

首次使用时，在 GitHub 仓库页面进入 `Settings` → `Pages`，将 Source 设置为 `GitHub Actions`。发布完成后，页面地址通常是：

`https://pluto12367.github.io/kaoyan-408-score-boost/`

当前体验地址：

`https://pluto12367.github.io/kaoyan-408-score-boost/`

## 体验材料

- 部署清单：`docs/deployment-checklist.md`
- 学生体验任务：`docs/student-trial-guide.md`
- 问卷模板：`docs/survey-template.md`
- 隐私说明：`docs/privacy-notice.md`

## 封闭体验链接

- 系统体验地址：`https://pluto12367.github.io/kaoyan-408-score-boost/`
- 反馈问卷地址：`https://wj.qq.com/s2/27160624/40fe/`
