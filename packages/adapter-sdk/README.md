# @soul-harness/adapter-sdk

Soul Harness 适配器 SDK：提供 stimulus 校验、nonce 生成、capability client 与内存 Registry 测试替身的类型/接口。

## 状态

**半成品（half-baked）**：P2 已验收，P3 未实现。仅供预览，不保证稳定性。

## 安装

```bash
npm install @soul-harness/adapter-sdk@half-baked
```

## 用法

```ts
import { createDelivery } from '@soul-harness/adapter-sdk';

const delivery = createDelivery({
  personaId: 'psn_00000000-0000-4000-8000-000000000000' as never,
  adapterId: 'cli' as never,
  source: 'cli.chat' as never,
  adapterEventRef: 'cli-0001' as never,
  payload: { kind: 'text.plain', version: 1, text: 'hello' } as never,
});
```

## 许可

LGPL-3.0-only

## 仓库

https://gitee.com/wblnn/soul_-harness_2.0

---

Adapter-side protocol helpers and an **in-memory Registry test double**.

> **Status:** SH-010 E1 only. This package does not mean SH-010 is implemented or accepted. It does not include Daemon transport, `POST /v1/stimuli`, capability issuance/verification, persistence, a CLI, or an E2E Mock Adapter.

## Responsibility

- validate a closed `soul.stimulus.input.v1` document (reject `receivedAt`)
- build one logical delivery with a cryptographically random `requestNonce`
- provide a client-side capability HTTP client
- provide the E0 §6.1 Registry port shape and an in-memory test implementation
- provide SDK-local errors that do not carry response bodies or payloads

## Hard boundaries

- **Workspace dependency:** `@soul-harness/contracts` only.
- **No dependency:** runtime, daemon, persistence.
- **No production Registry:** `createInMemoryAdapterRegistry` is a test double. It does not persist, issue tokens, verify capability hashes, or authorize HTTP.
- **No transport:** the client sends one request; Daemon routing is E3.
- **No platform adapters:** no DSH / Minecraft / QQ code.
- **No `receivedAt`:** only Ingress may generate it.
- **No content-derived nonce:** `generateRequestNonce` accepts no payload and uses 16 random bytes (128 bits).

## Registry placement (E1 decision)

E0 §8.5 says Registry wire types stay Daemon-local, and §8.6 keeps Daemon independent of adapter-sdk. Therefore:

- the E1 `AdapterRegistry` port + memory implementation live here as a **reference/test contract**;
- E2's production Registry is **Daemon-owned** and must not be created by importing this package;
- no `daemon → adapter-sdk` dependency is introduced by E1;
- if E2 needs a shared production Registry contract, that is a separate boundary decision and must stop/report, not be smuggled into this package.

## Usage

```ts
import {
  buildStimulusInput,
  createAdapterClient,
  createDelivery,
} from '@soul-harness/adapter-sdk';

const delivery = createDelivery({
  personaId,
  adapterId,
  source,
  adapterEventRef,
  payload: { kind: 'text', version: 1, text: '...' },
});

const client = createAdapterClient({
  endpoint: 'http://127.0.0.1:18700/v1/stimuli',
  capability: process.env.SOUL_ADAPTER_CAPABILITY!,
});

await client.send(delivery.stimulus);
// Retry the same `delivery.stimulus` to reuse requestNonce + adapterEventRef.
```

## Tests

```bash
pnpm --filter @soul-harness/adapter-sdk test
pnpm --filter @soul-harness/adapter-sdk typecheck
```
