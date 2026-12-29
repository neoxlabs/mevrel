# @mevrel/kernel

> **Neox 的纯发动机** — provider-agnostic agent 引擎。零 Neox 假设:不带 HMAC / native addon / sqlite / routing.json / 内置业务工具 / server / cloud。

第三方(devops / commerce / colony worker)只装这个发动机就能"直连模型干净跑";Neox 整车 `@mevrel/core` 在它之上加全套内饰。

## 定位

```
@mevrel/kernel   ← 纯引擎: StreamedRunner / 工具派发协议 / provider HTTP / context 压缩 / 事件 / 权限钩子接口 / 模型 profile
        ▲ 依赖
@mevrel/core     ← 在 kernel 上加 Neox 专属: HMAC签名 / 内置工具 / sqlite / 项目记忆 / native / routing / server / cloud
        ▲ 依赖
@mevrel/sdk      ← 门面: 默认走 kernel(直连模型干净跑), 可选开 core 增强
```

## 抽离状态 (见 内部设计文档)

- **Phase 1 ✅** — StreamedRunner 在 neox-core 内原地解耦完成: runner 闭包 0 脏边(无 sqlite/工具/config/skills引擎)。
- **Phase 3 🔨 进行中** — 物理建包 + 把 kernel-clean 闭包(~120 文件)从 neox-core 搬入本包。
  - 已入: `core/promptHints` → `prompt/editHints`、`core/kernelConfigBridge` → `config/configBridge`。
  - 待入: StreamedRunner + toolOrchestration + models + types + 上下文压缩 + 权限 + profiles。

> 本包 private + UNLICENSED(发布给第三方前需定 license)。
