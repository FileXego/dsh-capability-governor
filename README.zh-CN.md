# dsh-capability-governor — MVP 0.1

DeepSeek Harness（DSH）的人机共享 Capability Governor。

> **描述能力，治理存在，隐藏实现。**

这一版刻意只管理 **已经被信任、已经在当前 Session 中定义的 Dynamic Cordis Plugin**。它不会自行搜索 npm、安装未知代码，也不会重写 DSH 自己的插件运行器。

## 这一版已经有什么

核心只有一个权威服务：

```text
ctx.capabilityGovernor
```

模型只得到三个统一工具：

```text
capability_list
capability_request
capability_release
```

人类只需要一个直接命令：

```text
/capability [id] [off|ask|auto|on]
```

因此模型不需要学习每个插件的特殊“开关 API”，UI 以后也不需要针对每个插件重做一套界面。

## 四种治理模式

| 模式 | 含义 | 模型权限 |
|---|---|---|
| `off` | 人明确禁用 | 不可启动 |
| `ask` | 默认的人类闸门 | 可以请求；通过官方 `ctx.approval` 弹出一次性批准（无应答方时回退为 `approval-required`） |
| `auto` | 模型按任务动态管理 | 可以启动，也可以释放 |
| `on` | 人固定开启 | 立即尝试启动，模型不能关闭 |

原则只有一个：

```text
Human Policy > Model Request
```

## Policy 与 Runtime 是两个东西

例如：

```text
mode  = auto
state = inactive
```

这完全正常。它表示：

> 模型被允许在需要时启动这个能力，但它现在没有运行。

运行态只做五级投影：

```text
inactive
starting
active
stopping
failed
```

DSH 上游更细的 `starting-host / client-pending / awaiting-approval / waiting / ...` 不泄漏到 Governor 的公共接口里。

## 架构

```text
                 Human
                   │
             /capability
                   │
                   ▼
              ┌──────────┐
Model tools ──▶│ Governor │
              └────┬─────┘
                   │
            policy + reconcile
                   │
                   ▼
         DynamicCordisRuntime
                   │
                   ▼
        DSH dynamicCordisRunner
```

Governor 是“谁有权让能力存在”的权威入口；DSH runtime 仍然是“插件实际上有没有在运行”的真实来源。

## 构建

要求：

- Node.js 22.19+
- 当前 DSH developer-preview 环境
- 选定的 DSH composition 中存在 `@deepseek-ai/dsh-cordis-host-runner`

在项目目录执行：

```bash
npm install
npm run build
npm test
```

## 装入 DSH

先构建，再把本地目录加入你实际使用的 profile：

```bash
dsh plugin --profile <你的-profile> add /absolute/path/to/dsh-capability-governor
```

检查最终组合：

```bash
dsh --profile <你的-profile> --dump-config
```

然后按你原来的方式启动 DSH。

## 人类手动控制

列出当前 Session 的能力：

```text
/capability
```

看一个能力：

```text
/capability <pluginId>
```

允许模型动态管理：

```text
/capability <pluginId> auto
```

固定开启：

```text
/capability <pluginId> on
```

禁止：

```text
/capability <pluginId> off
```

恢复“先问我”：

```text
/capability <pluginId> ask
```

## 模型侧的典型过程

```text
1. capability_list({ query: "github" })
2. capability_request({ id: "..." })
3. 下一 Agent Step 看到新挂载能力的 tools
4. 完成任务
5. capability_release({ id: "..." })
```

Governor 不调用额外 LLM。任务语义仍由主模型判断，Governor 只做确定性的权限与生命周期决策。

## 复杂度

```text
Policy lookup                  O(1) average
Request/Release policy         O(1)
Capability enumeration/filter  O(N)
额外 LLM roundtrip             0
向量库/数据库                  0
```

第一版的重点不是把微秒级 `Map.get()` 换成 Rust，而是同时压低：

```text
运行复杂度
上下文复杂度
模型认知复杂度
开发维护复杂度
```

## 安全边界

`auto` 只允许模型管理 **已经进入 Dynamic Cordis registry 的代码**。

第一版故意不做：

```text
自动 npm search
自动下载未知插件
自动执行陌生第三方代码
```

“安装/信任”和“已经信任后的启停”是两条不同的安全边界。

## MVP 0.1 暂时没有

- Profile provider 的运行时启停（profile 的 release 仅记录意图，不卸载 provider）；
- Turn / Session / Profile Lease 与 TTL；
- embedding 语义检索；
- 多 Provider 自动排名；
- 自动 npm/Git 安装；
- React 管理面板。

这些都可以以后挂在同一个 `CapabilityGovernorService` 后面，不需要改模型现在看到的三个工具。

> 说明：Policy 意图（mode）已通过官方 `ctx.settings` 持久化。Dynamic Cordis
> 的 plugin id 是每个 session 重新 mint 的，因此其 mode 无法在重启后真正恢复；
> 而 profile 插件声明 `config.capabilities` 后，其 capability id 是稳定的，
> 持久化意图即可真正跨重启生效。

## 当前状态

本项目针对 DSH `0.1.0-rc.x` developer-preview service seams。上游仍可能 breaking change，因此 runtime adapter 被刻意隔离在 `src/runtime.ts`：以后 DSH 改接口，优先只改这一层。
