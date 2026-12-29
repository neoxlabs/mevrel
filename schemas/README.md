# schemas/ — Provider / Model / Protocol 真相源

> 这个目录是**真相源**. 客户端 + 网关 + admin 都从这里读. DB 是 cache + override.
> 设计文档: [`内部设计文档`](../内部设计文档).

## 目录

```
schemas/
├── README.md          ← 本文件
├── protocols/         ← 协议规范 (openai-chat / anthropic-messages / ...)
├── providers/         ← 接入服务 (OpenRouter / selfhosted / Anthropic-direct / ...)
└── models/            ← 模型清单 (claude-opus-4-8 / gpt-5.5 / ...)
```

## 加新 model 流程

1. 复制最接近的 yaml 改一份, 文件名 = `id` + `.yaml`
2. 必填:
   - `id`, `display_name`, `family`, `context_window`, `max_output_tokens`
   - `upstream_slugs.<provider_id>` 至少 1 个
   - `capabilities.*` 老实声明 (别瞎填 `supported: true`)
   - `pricing.input/output_per_mtok` (USD per million)
   - `availability` (`ga` / `preview` / `hidden`)
3. 跑 `npm run schema:lint` 校验
4. PR review 合并

## 加新 provider 流程

1. 复制最接近的 provider yaml
2. 必填: `id`, `slug`, `base_url`, `protocol`, `auth`, `features`
3. 至少在一个 model 的 `upstream_slugs` 引用它 (否则没意义)
4. PR review

## 加新 protocol 流程

> 极少发生 — 通常 anthropic-messages / openai-chat / gemini 三种就够.

新 protocol 需要客户端 + 网关同时实现适配器, 不是改 yaml 就能完事.

## 安全门禁

CI 会做:
- yaml 字段校验 (zod schema)
- 字段值 sanity (pricing>0 / context_window>=8192 / upstream_slugs 非空)
- 至少一个 channel 跑 conformance test 通过 (单轮 + 多轮 + tool_call + cache_hit)
- 任一项 fail → block merge

## 不在这里放什么

- 秘密 (API key, HMAC secret) → DB `api_key_enc` + env
- 用户级偏好 → DB `users` 表
- 运行时计数 → admin / Redis

---

## 工具

- `npm run schema:lint` — 校验 yaml 字段 + 交叉引用 (Phase 1)
- `node scripts/schema-sync.mjs > /tmp/sync.sql` — 生成 yaml → DB 的幂等 SQL (Phase 4)
  - 只 sync schema 字段 (display_name / pricing / upstream_slug / base_url / api_endpoint)
  - **不**碰 admin 管的 override (api_key_enc / weight / priority / enabled / max_rpm)
  - 用 INSERT...ON CONFLICT DO UPDATE 反复跑都安全
- Gateway Go 端读 yaml: 见 `内部设计文档` (Phase 3, 待实施)
