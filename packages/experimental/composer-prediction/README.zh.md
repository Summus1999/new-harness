---
description: "回复结束后，为下一条消息提供可编辑的建议。"
kind: "package-bundle"
---

# 下一条输入建议

[English](README.md) | 中文

## 概述

回复结束后，空输入框里最多显示一条建议。你可以把它插入草稿，也可以忽略它，直接输入自己的消息。

## 目录

- [使用此包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [进一步了解](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用此包

在**插件 → 更多 → 下一条输入建议**中启用这个默认关闭的实验插件。每次预测都会把近期对话文本发送给当前模型提供商，可能产生费用。会话日志会保留请求副本，停用插件后仍然保留。

在输入框中按 **Tab** 或点按建议即可插入。你可以编辑草稿后再发送，也可以一次撤销整条插入。按 **Esc** 或直接输入即可关闭建议。采纳建议不会发送消息。

-----

<a id="understand-the-implementation"></a>
## 了解实现

主输入框监听实时完成的轮次。每轮结束后，即使有多个标签页，Host 也只接受一次来自所有者的请求。它从会话投影中读取完整问答，写入 `plugin:composer-prediction/request` 后再调用提供商。开启新一轮、改动草稿或隐藏页面都会取消在途请求。插入时会核对原草稿版本。

在 `cordis.yml` 中配置 `composer-prediction`。默认等待 250 毫秒（`idleDelayMs`），从轮次结束起算的总时限为 3,000 毫秒（`timeoutMs`）。每个 Host 最多同时处理一次调用（`maxConcurrent`），滚动一小时内最多调用 30 次（`maxCallsPerHour`）。超过限制就跳过。

-----

<a id="further-exploration"></a>
## 进一步了解

- [管理可选插件](../../client/ui-plugin-manager/README.zh.md#use-this-package)
- [编写消息](../../client/ui-conversation/README.zh.md#shell-and-standard-props)

-----

<a id="model-experience"></a>
## 模型体验

### 预测下一条输入

#### 模型收到的内容

独立请求要求模型预测一条用户消息，也允许留空。默认最多提供两组完整问答（`maxExchanges`），只包含真人输入的文本和最终回复。未发送的草稿、推理、工具输出及附件数据均不参与预测。可见文本中仍可能有敏感摘录。

#### Token 影响

系统指令和序列化问答合计最多占用 8,192 个 UTF-8 字节（`maxInputBytes`）。提供商最多生成 96 个 token（`maxOutputTokens`）。取消调用或丢弃结果仍可能产生费用。

#### KV Cache 影响

预测请求使用独立的指令和简短的对话记录。主对话的提示词前缀保持不变。

## 已知限制与待办工作

<a id="known-limitations-and-deferred-work"></a>

- 短历史可能遗漏早期限制条件，请在发送前核对内容。插件会跳过超出预算的问答，丢弃多行建议或超过 80 个 Unicode 码点（`maxChars`）的建议。

<a id="dev-note"></a>
### 开发备注

Host 重启后会重置限流计数。该限制无法控制多个进程的总费用。
