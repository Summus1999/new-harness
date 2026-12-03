---
description: "Suggest an editable follow-up after a reply."
kind: "package-bundle"
---

# Next message suggestions

English | [中文](README.zh.md)

## Summary

After a reply, an empty message box can show one suggestion. Insert it to start a draft, or ignore it and type your own message.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

Open **Plugins → More → Next message suggestions** to enable this experimental plugin. It is off by default. Each prediction sends recent conversation text to the current model provider and can incur charges. The Session log retains a copy of the request even after you disable the plugin.

Press **Tab** in the editor or select the suggestion to insert it. Edit the draft before sending, or undo the insertion in one step. Press **Esc** or start typing to dismiss the suggestion. Accepting a suggestion never sends it.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

The main composer watches live completions. The Host accepts one owner request per completed turn across all tabs. It reads complete exchanges from a Session projection and writes `plugin:composer-prediction/request` before calling the provider. A new turn, a changed draft, or a hidden page cancels pending work. Insertion requires the original draft revision.

Configure `composer-prediction` in `cordis.yml`. The default delay is 250 ms (`idleDelayMs`), within a 3,000 ms deadline from turn completion (`timeoutMs`). Each Host allows one concurrent call (`maxConcurrent`) and 30 calls per rolling hour (`maxCallsPerHour`). Excess requests are skipped.

-----

<a id="further-exploration"></a>
## Further Exploration

- [Manage optional plugins](../../client/ui-plugin-manager/README.md#use-this-package)
- [Compose messages](../../client/ui-conversation/README.md#shell-and-standard-props)

-----

<a id="model-experience"></a>
## Model Experience

### Predict a follow-up

#### What the model sees

A separate request asks the model to predict one user message or abstain. Its input contains up to two complete exchanges (`maxExchanges`) of human text and final replies. It excludes unsent drafts, reasoning, tool output, and attachment data. Visible text can still contain sensitive excerpts.

#### Token effect

The instruction and serialized exchanges share an 8,192-byte UTF-8 budget (`maxInputBytes`). The provider can generate up to 96 tokens (`maxOutputTokens`). Cancelled or discarded calls may consume paid tokens.

#### KV Cache effect

The prediction has its own instruction and short transcript. It leaves the main conversation's prompt prefix unchanged.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The short history can omit earlier constraints. Review the text before sending. The plugin skips oversized exchanges and rejects multi-line suggestions and lines longer than 80 Unicode code points (`maxChars`).

<a id="dev-note"></a>
### Dev Note

Host limits reset after a restart. They do not cap spending across processes.
