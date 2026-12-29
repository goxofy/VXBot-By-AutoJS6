# VXBot · AutoJS6 微信机器人

VXBot 在 Android 手机上运行，通过 AutoJS6 无障碍服务读取微信界面、操作会话，并通过 Android 分享界面发送图片和视频。电脑上的 Node.js 用于构建、测试和运行可选的推送服务，**不是手机端运行环境**。

[快速开始](#快速开始) · [消息与指令](#消息与指令) · [配置参考](#配置参考) · [运行排查](#运行排查) · [开发与测试](#开发与测试)

> 仅供学习与技术研究，请在获授权的会话中使用，不要发送垃圾信息或骚扰他人。按启用的功能，消息、图片、文章内容或链接可能会发送给配置的外部服务。请妥善保管密钥，分享日志前移除会话名、消息内容和带签名的 URL。

## 快速开始

### 1. 准备环境

- **手机**：Android（建议 7.0+）、[AutoJS6](https://github.com/SuperMonster003/AutoJs6/releases)、已登录的中文微信。控件以微信 **8.0.39** 为适配基准；其他版本的菜单、控件 ID 和布局可能不同。
- **权限**：开启 AutoJS6 无障碍服务；按需授予通知使用权、文件/媒体访问和悬浮窗权限。保持微信可操作，避免系统限制 AutoJS6 后台运行。
- **电脑**：建议 Node.js 22 LTS 或更高版本，安装 npm。以下命令均在仓库根目录执行。

### 2. 构建并选择一个版本

```bash
npm install
npm run demo
```

| 命令 | 手机端文件 | 适用场景 |
| --- | --- | --- |
| `npm run demo` | `dist/VXBot.js` | 首次部署、查看插件注册、耗时和收发过程 |
| `npm run demo:error-only` | `dist/VXBot-error-only.js` | 日常运行。构建时把 `console.log` 和 `console.warn` 换成空函数，保留 `console.error`；AutoJS6 自身日志仍可能出现 |

两个版本使用相同的配置和业务代码。**一次只启动一个脚本**，升级时先停止旧脚本。`dist/` 是本地构建目录，不随 Git 分发。

### 3. 配置并部署

首次使用可直接保存以下最小配置为 `config.json`，替换测试好友名、密钥、接口和模型。这里只启用文字对话，方便先验证收发。更多选项见 [完整配置模板](config.json.example)。

```json
{
  "whitelist": ["测试好友"],
  "mentionString": "@机器人名",
  "asyncMode": true,
  "deferWhenUserActive": false,
  "plugins": {
    "openai": {
      "enabled": true,
      "baseUrl": "https://api.openai.com/v1",
      "apiKey": "替换为你的密钥",
      "model": "替换为后端支持的模型名"
    },
    "image": { "enabled": false },
    "video": { "enabled": false }
  }
}
```

1. 把选定的 `.js` 和 `config.json` 放到手机同一目录。脚本优先读取 `./config.json`，找不到时才读取 `/sdcard/VXBot/config.json`。本地文件格式错误时不会切换到全局配置。
2. 打开微信会话列表，在 AutoJS6 启动脚本，用白名单中的测试好友发送一条新消息。先用普通日志版确认配置路径和插件注册情况。
3. 修改配置只需重启脚本，不需要重新打包。升级时保留配置和推送游标文件；不要把真实的 `config.json` 提交到仓库。

**从模板开始时注意**：模板把 `deferWhenUserActive` 设为 `true`，屏幕亮着时发送队列可能等待 90 秒。专用测试机需要即时回复时可改为 `false`。模板中的模型名、地址和请求头只是示例，不用的插件请显式关闭。

## 消息与指令

| 功能 | 触发方式 | 依赖或限制 |
| --- | --- | --- |
| 对话、引用和语音 | 私聊文字、引用后提问；语音优先读已有转写，否则尝试微信「转文字」 | `OpenAIBot` 使用 OpenAI 兼容接口，按会话和发送者保留上下文 |
| 群聊 | `@机器人名 讲个笑话` | 配好 `mentionString`。回复时尝试原生 @ 发送者，匹配失败可退回普通文本 |
| 读图 | 私聊直接发图片；私聊或群聊引用图片再提问 | 群聊按 @ 规则触发，不自动分析群里单独发送的图片。视觉模型可独立配置 |
| 生图 / 改图 | `画图 一只橘猫`；引用图片后发 `改图 换成蓝色背景` | 需要启用 `imageEnabled` 并配置关键词；引用改图还需 `imageEditEnabled` |
| 随机图片 | `发图` | `ImageBot` 精确匹配，来源为 Picsum，不需要生图模型 |
| 视频下载 | `下载 https://…` 或 `下载 分享文案及链接` | `VideoBot` 需要独立解析服务。支持 MP4 及部分 YouTube HLS 点播 |
| 公众号总结 | 直接分享普通文章或多图帖卡片 | 开启 `linkSummary`，群聊无需 @；只总结可提取的文字，不对轮播图片做 OCR |
| 主动推送 | `daily`、`interval` 或 `stream` 任务 | 由 `scheduledPush` 主动入队，无需收到聊天指令 |

默认异步模式按 `ImageBot → VideoBot → LinkSummaryBot → OpenAIBot` 顺序分发，首个接收消息的插件负责处理。队列文字回复中的 `Re:` 是原消息的文字摘要，不是微信原生引用。合并转发的聊天记录不会展开逐条读取。

## 配置参考

以下默认值以 [demo.js](demo.js) 入口为准，省略字段和复制模板可能产生不同效果。

<details>
<summary>展开多插件配置示例（按需启用各插件和任务）</summary>


```json
{
  "whitelist": [
    "好友昵称",
    "群聊名称"
  ],
  "mentionString": "@机器人名",
  "polling": {
    "enabled": true,
    "interval": 500
  },
  "asyncMode": true,
  "deferWhenUserActive": false,
  "sendMaxHoldSeconds": 90,
  "voice": {
    "enabled": true
  },
  "plugins": {
    "openai": {
      "enabled": true,
      "apiKey": "sk-your-api-key-here",
      "imageApiKey": "",
      "baseUrl": "https://api.openai.com/v1",
      "imageBaseUrl": "",
      "endpoint": "",
      "model": "gpt-4o-mini",
      "requestTimeout": 90000,
      "contextTimeout": 1200000,
      "systemPrompt": "You are a helpful assistant.",
      "customHeaders": {},
      "blacklist": [],
      "visionApiKey": "",
      "visionBaseUrl": "",
      "visionEndpoint": "",
      "visionModel": "",
      "imageEnabled": true,
      "imageKeywords": [
        "画图",
        "生图",
        "改图"
      ],
      "imageBackend": "images",
      "imageEndpoint": "",
      "imageModel": "gpt-image-1",
      "imageSize": "1024x1024",
      "imageResponseFormat": "url",
      "imageEditEnabled": false,
      "imageEditEndpoint": "",
      "imageEditModel": "gpt-image-1",
      "imagePromptModel": "gpt-4o-mini",
      "imagePromptSystemPrompt": "你是一个文生图提示词优化器。"
    },
    "video": {
      "enabled": true,
      "serverUrl": "http://127.0.0.1:8080",
      "apiUrl": "",
      "command": "下载",
      "maxDownloadMB": 200
    },
    "image": {
      "enabled": true,
      "command": "发图"
    },
    "linkSummary": {
      "enabled": false,
      "model": "",
      "fetchContent": true,
      "fetchTimeout": 30000,
      "maxContentChars": 6000,
      "summaryPrompt": ""
    },
    "scheduledPush": {
      "enabled": false,
      "tickSeconds": 30,
      "requestTimeout": 30000,
      "jobs": [
        {
          "name": "weather_daily_text",
          "enabled": false,
          "target": {
            "sessionName": "天气测试群",
            "isPrivate": false
          },
          "schedule": {
            "type": "daily",
            "time": "08:30"
          },
          "request": {
            "method": "GET",
            "url": "https://example.com/weather",
            "headers": {
              "Authorization": "Bearer your-token"
            }
          },
          "extract": {
            "city": "data.city",
            "summary": "data.summary",
            "temp": "data.temp"
          },
          "message": {
            "type": "text",
            "template": "【天气】{{city}}\n{{summary}}\n温度：{{temp}}°C"
          },
          "dedupe": {
            "keyPath": "data.updated_at"
          }
        },
        {
          "name": "banner_interval_image",
          "enabled": false,
          "target": {
            "sessionName": "图片测试群",
            "isPrivate": false
          },
          "schedule": {
            "type": "interval",
            "everyMinutes": 60
          },
          "request": {
            "method": "GET",
            "url": "https://example.com/banner"
          },
          "message": {
            "type": "image",
            "imageUrlPath": "data.image_url"
          },
          "dedupe": {
            "keyPath": "data.version"
          }
        },
        {
          "name": "telegram_channel_stream",
          "enabled": false,
          "target": {
            "sessionName": ["频道转发群", "东海龙宫"],
            "isPrivate": false
          },
          "schedule": {
            "type": "stream",
            "longPollSeconds": 25,
            "reconnectDelayMs": 3000,
            "cursorFile": "/sdcard/VXBot/push_cursor_telegram.json"
          },
          "request": {
            "url": "http://192.168.1.100:8093/pull",
            "headers": {}
          }
        }
      ]
    }
  }
}
```

</details>

### 顶层配置

> **请显式设置白名单。** 空数组并不代表拒绝所有消息，尽管启动日志中有相反的提示。轮询、对话和公众号插件在列表为空时放行。通知入口会尝试打开未读会话，发图和下载插件本身不另查白名单；主动推送按任务目标发送。不要把白名单当作所有入口统一的访问控制。

| 参数 | 类型 | 如何填写 | 可选值 / 默认行为 |
| :--- | :--- | :--- | :--- |
| `whitelist` | `string[]` | 填微信列表中的好友昵称或群聊名。匹配时去掉末尾的 `(人数)`，允许会话名包含配置值。 | 默认 `[]`；避免空字符串和过短的名称，以免误匹配。 |
| `mentionString` | `string` | 群聊中实际出现的 @ 文本，例如 `@机器人名`。 | 默认 `""`，不做严格 @ 过滤；配置后还会检查「有人@我」标记。公众号卡片例外。 |
| `deferWhenUserActive` | `boolean` | 亮屏时暂缓消费发送队列，不影响插件在当前会话里直接发送的进度提示。 | 省略为 `false`；模板为 `true`。判断依据是屏幕是否点亮，不是最近触摸时间。 |
| `sendMaxHoldSeconds` | `number` | 亮屏时发送队列最长暂缓时间，单位秒。 | 默认 `90`；填 `0` 也回退到 `90`。要关闭延迟请使用上面的开关。 |
| `polling.enabled` | `boolean` | 是否开启轮询扫描未读会话。 | `true` / `false`；默认 `true`。 |
| `polling.interval` | `number` | 轮询间隔，单位毫秒。 | 默认 `500`；常用 `500`、`1000`、`2000`；越小越及时，但更耗资源。 |
| `asyncMode` | `boolean` | 是否调用插件的 `handleAsync`。 | 默认 `true`，建议保持。`false` 仅走同步 `handle`，发图、下载、公众号总结等仅有异步入口的插件不会按上述方式运行。 |
| `voice.enabled` | `boolean` | 对没有转写文本的语音，尝试调用微信「转文字」。已有转写按文字处理。 | 默认 `true`。主要用于私聊；群聊仍受 @ 过滤限制，菜单和转写控件依赖微信版本。 |

### `plugins.openai` 配置

| 参数 | 类型 | 如何填写 | 可选值 / 默认行为 |
| :--- | :--- | :--- | :--- |
| `enabled` | `boolean` | 是否启用 OpenAIBot。 | `true` / `false`；默认 `true`（不填也启用，填 `false` 才关闭）。 |
| `apiKey` | `string` | 主聊天模型使用的 API Key。填你的 OpenAI 兼容后端密钥。 | 必填；默认 `""`。若同时配置了 `imageApiKey` / `visionApiKey`，三者可不同。 |
| `baseUrl` | `string` | 主聊天模型的接口根地址。 | 例如 `https://api.openai.com/v1`、`http://127.0.0.1:3000/v1`；默认 `https://api.openai.com/v1`。 |
| `endpoint` | `string` | 主聊天模型的完整接口地址。 | 默认 `""`：自动用 `baseUrl + "/chat/completions"`；代理路径非标准时直接填完整 URL。 |
| `model` | `string` | 普通文本聊天默认使用的模型名。读图默认也用它，除非单独配置 `visionModel`。 | 默认 `gpt-3.5-turbo`；可填任意后端支持的模型 ID，例如 `gpt-4o-mini`、`gpt-5.4`、`claude-sonnet-4-6`、`grok-4`。 |
| `requestTimeout` | `number` | 单次 HTTP 请求超时，单位毫秒。 | 默认 `90000`；常用 `90000`、`180000`、`360000`。 |
| `contextTimeout` | `number` | 上下文过期时间，也决定已回复消息的去重窗口。 | 入口默认 `1200000`（20 分钟）；上下文保存在内存中，重启后清空。 |
| `systemPrompt` | `string` | 主聊天系统提示词。 | 留空使用 `"You are a helpful assistant."`。 |
| `customHeaders` | `object` | 主聊天请求额外 Header。 | 默认 `{}`；常见用于会话路由、鉴权透传。 |
| `blacklist` | `string[]` | 可选，会话黑名单。 | 默认 `[]`：不额外屏蔽。黑名单优先于 OpenAIBot 响应。 |

异步对话按会话和发送者区分上下文。文字按内容去重，图片优先按消息实例区分。除了 5 秒内的重复处理、进行中的请求和已回复记录，上游失败后同一条消息还有 90 秒冷却期；冷却结束后再次读到消息才可能重试。模板中的 `failureCooldown` 目前没有被 `demo.js` 传给插件，改这个值不会调整冷却时间。

### 读图（视觉）单独配置

主聊天和视觉可以使用不同模型或服务。`vision*` 留空时复用主聊天的模型、密钥和根地址，**不继承自定义 `endpoint`**。如果后端路径非标准，请显式填写 `visionEndpoint`。

| 参数 | 类型 | 如何填写 | 可选值 / 默认行为 |
| :--- | :--- | :--- | :--- |
| `visionModel` | `string` | 读图使用的视觉模型名。 | 留空时回退到 `model`。例如 `gpt-4o`、`gemini-2.5-flash`。 |
| `visionApiKey` | `string` | 视觉后端的 API Key。 | 留空时回退到 `apiKey`。 |
| `visionBaseUrl` | `string` | 视觉后端根地址。 | 留空时回退到 `baseUrl`。 |
| `visionEndpoint` | `string` | 视觉后端完整接口地址。 | 留空时自动推导为 `visionBaseUrl + "/chat/completions"`。 |

> 说明：读图始终走 `chat/completions` 的多模态消息格式（`image_url`）。视觉请求不会带 `customHeaders`（避免把主后端的路由头发到独立后端）。常见用法：`model` 用 grok 处理文字，`visionModel` 用 gpt-4o / gemini 处理读图。

### 生图 / 改图 / 读图相关配置

`OpenAIBot` 现在支持三类图片能力：
- **文生图**：直接发“画图 / 生图 ...”之类关键词请求
- **图改图**：引用图片后，再发“改图 / 图改图 ...”之类关键词请求
- **读图**：私聊里直接发图片，或引用图片后发送普通文本问题

| 参数 | 类型 | 如何填写 | 可选值 / 默认行为 |
| :--- | :--- | :--- | :--- |
| `imageEnabled` | `boolean` | 是否启用生图 / 改图能力。 | `true` / `false`；默认 `false`（需显式开启）。 |
| `imageKeywords` | `string[]` | 生图触发关键词数组。 | 默认 `[]`；例如 `['画图','生图','改图','图改图']`；命中任一关键词即进入图片请求分支。 |
| `imageApiKey` | `string` | 图片后端使用的 API Key。 | 默认 `""`：回退到 `apiKey`。 |
| `imageBaseUrl` | `string` | 图片后端根地址。 | 默认 `""`：回退到 `baseUrl`。 |
| `imageBackend` | `string` | 图片后端协议类型。 | `"images"` / `"chat"`；默认 `"images"`。`"chat"` 暂时只兼容本项目已适配的 [flow2api](https://github.com/TheSmallHanCat/flow2api) 这类调用格式。 |
| `imageEndpoint` | `string` | 图片生成接口完整地址。 | 默认 `""`：自动推导——`images` 模式为 `imageBaseUrl + "/images/generations"`，`chat` 模式为 `imageBaseUrl + "/chat/completions"`。 |
| `imageModel` | `string` | 图片生成模型名。 | 默认 `""`：回退到 `model`；可填任意后端支持的模型 ID，例如 `gpt-image-1`。 |
| `imageSize` | `string` | 生成图片尺寸。 | 默认 `""`（不传该字段，由后端决定）；常见 `1024x1024`、`1024x1536`、`1536x1024`、`2048x2048`；是否支持取决于后端。 |
| `imageResponseFormat` | `string` | 图片返回格式。 | 默认 `""`（不传该字段）；常见 `"url"`、`"b64_json"`；`chat` 后端通常会忽略该字段。 |
| `imageEditEnabled` | `boolean` | 是否启用图改图。 | `true` / `false`；默认 `false`（关闭时引用图片也会退回文生图）。 |
| `imageEditEndpoint` | `string` | 图改图接口完整地址。 | 默认 `""`：自动推导——`images` 模式为 `imageBaseUrl + "/images/edits"`，`chat` 模式默认复用 `imageEndpoint`。 |
| `imageEditModel` | `string` | 图改图模型名。 | 默认 `""`：回退到 `imageModel`。 |
| `imagePromptModel` | `string` | 生图提示词润色模型。 | 默认 `""`：回退到 `model`。 |
| `imagePromptSystemPrompt` | `string` | 生图提示词润色用的系统提示词。 | 默认 `""`：使用内置默认提示词。 |

### `imageBackend` 怎么选

| 场景 | 推荐填写 |
| :--- | :--- |
| 后端支持标准 OpenAI `POST /images/generations` 和 `POST /images/edits` | `imageBackend: "images"` |
| 后端把生图 / 改图都做成 `POST /chat/completions`，并且返回格式与 [flow2api](https://github.com/TheSmallHanCat/flow2api) 兼容 | `imageBackend: "chat"` |

> 注意：`imageBackend: "chat"` 目前不是泛化兼容所有 chat 型生图后端，而是仅保证兼容本项目当前已经适配过的 `flow2api` 风格输入 / 输出格式。

### `plugins.video` 配置

| 参数 | 类型 | 如何填写 | 可选值 / 默认行为 |
| :--- | :--- | :--- | :--- |
| `enabled` | `boolean` | 是否启用 VideoBot。 | `true` / `false`；默认 `true`（不填也启用）。 |
| `serverUrl` | `string` | 解析服务基地址。 | 默认 `http://127.0.0.1:8080`；未填写 `apiUrl` 时自动拼接 `/video/share/url/parse`。 |
| `apiUrl` | `string` | 视频解析接口完整地址。 | 默认 `""`：按 `serverUrl + "/video/share/url/parse"` 推导；上游接口路径变化时可直接填写新地址。 |
| `command` | `string` | 视频插件触发指令。 | 默认 `下载`；取首个以指令开头的行，指令后同一行需有链接或分享文案。 |
| `maxDownloadMB` | `number` | 单个视频下载大小上限，按 1024² 字节计算。 | 默认 `200`；`0` 表示不限大小。直链按响应长度预检并在写盘时再次检查。 |

**解析服务需要另行部署**，仓库中的 `stream_api.js` 不是视频解析器。机器人向 `apiUrl`（或由 `serverUrl` 拼出的地址）发起 GET 请求，查询参数 `url` 为编码后的分享文案。返回 JSON 需包含 `data.video_url` 或顶层 `video_url`，例如：

```json
{"data":{"title":"示例视频","video_url":"https://cdn.example.com/video.mp4"}}
```

解析和下载是两步：**手机**必须能访问解析接口和最终媒体地址。解析器若在电脑或服务器上，`127.0.0.1` 应换成手机可达的地址。

- **直链**：OkHttp 以 64 KiB 缓冲流式写入 `.part`，最多尝试 4 次。首次请求 `Range: bytes=0-`，不带 `Referer`。遇到 403 且还有候选来源时再尝试带 `Referer`；抖音依次尝试 `www.douyin.com`、`v.douyin.com`、`www.iesdouyin.com`。`demo.js` 未透传 `plugins.video.referer`，不支持从配置强制覆盖此顺序。
- **续传**：仅在同一任务的重试之间保留部分文件。返回 `206` 时校验 `Content-Range`，返回 `200` 时从头覆盖；不是并行分片下载，也不支持跨重启续传。
- **YouTube 多码率 HLS**：若返回 `#EXTM3U` 主清单，手机选择长边不超过 1280 的 H.264 TS 视频及匹配的独立 AAC 音轨，下载分片后用 Android 原生媒体接口合成 MP4。仅支持 `googlevideo.com` 子域的未加密点播，每轨最多 256 段。直播、加密清单及其他分片格式不在支持范围内。请预留约两倍视频大小的空间。
- **分享**：在媒体扫描前检查 MP4 文件头、视频宽度和时长；双轨合成还检查音轨与时长偏差。无法验证时回复文字，不把清单或错误页作为视频发送。微信分享操作返回成功后，发送循环约 2 分钟后清理本地视频；点击发送不等于对方已收到。

### `plugins.image` 配置

| 参数 | 类型 | 如何填写 | 可选值 / 默认行为 |
| :--- | :--- | :--- | :--- |
| `enabled` | `boolean` | 是否启用随机发图插件。 | `true` / `false`；默认 `true`（不填也启用）。 |
| `command` | `string` | 发图插件触发指令。 | 默认 `发图`；精确匹配该指令才触发。 |

### `plugins.linkSummary` 配置

在 `plugins` 下启用 `linkSummary` 即可使用。默认复用 `plugins.openai` 的后端设置，也可以给总结插件单独指定模型和接口。

```json
{
  "plugins": {
    "linkSummary": {
      "enabled": true,
      "fetchContent": true,
      "fetchTimeout": 30000,
      "maxContentChars": 6000
    }
  }
}
```

直接分享公众号卡片后，机器人会短暂打开文章、复制链接，再回到会话。群聊无需 @，总结直接发回原会话，不 @ 分享者。只粘贴 URL、引用卡片提问和分享「合并转发」不是这个插件的直接触发方式。

| 模式 | 处理方式 |
| --- | --- |
| `fetchContent: true`，普通公众号文章 | 手机抓取网页，优先从 `js_content` 提取正文，再交给模型。 |
| `fetchContent: true`，公众号多图帖 | 根据网页中的 `item_show_type=8` 识别，不依赖卡片外观。优先读取 `content_noencode`，缺失时尝试 `description` 或 `og:description`，还原换行和转义字符。只总结配文，**不逐张识别图片**；没有可读配文时跳过。 |
| `fetchContent: false` | 传标题和链接给后端，手机不抓正文。后端必须能访问并解析网页；本地多图帖提取逻辑不参与。 |

取链接依赖微信控件（如 `b3o`、`by3`）。同一会话中同一分享者发来的同标题卡片会去重 20 分钟，**复制链接或抓取失败也会计入**。测试时可换一篇不同标题的文章，或只重启一次脚本再试。

| 参数 | 类型 | 如何填写 | 可选值 / 默认行为 |
| :--- | :--- | :--- | :--- |
| `enabled` | `boolean` | 是否启用 LinkSummaryBot。 | `true` / `false`；默认 `false`（需显式开启）。 |
| `model` | `string` | 总结使用的模型名。 | 默认 `""`：回退到 `plugins.openai.model`。 |
| `fetchContent` | `boolean` | 是否由机器人本地抓取公众号正文再交给后端。 | `true` / `false`；默认 `true`：`summaryPrompt + 标题 + 正文`；`false`：`summaryPrompt + 标题 + URL`，不本地抓正文。 |
| `fetchTimeout` | `number` | 抓取文章网页的超时，单位毫秒。 | 默认 `30000`；仅 `fetchContent=true` 时生效。 |
| `maxContentChars` | `number` | 喂给模型的正文最大字符数(超出截断)。 | 默认 `6000`；仅 `fetchContent=true` 时生效。 |
| `summaryPrompt` | `string` | 总结用的系统提示词。 | 默认 `""`：使用内置默认提示词。 |
| `apiKey` / `baseUrl` / `endpoint` | `string` | 可选，单独指定总结后端。 | 分别回退到 `plugins.openai` 对应值。主聊天已填写 `endpoint` 时，改用另一后端需显式设置总结的 `endpoint`。 |
| `requestTimeout` | `number` | 模型请求超时（毫秒），与抓网页的 `fetchTimeout` 独立。 | 优先使用插件值，再取 `plugins.openai.requestTimeout`，否则 `90000`。 |
| `customHeaders` | `object` | 总结后端额外请求头。 | 省略时复用 `plugins.openai.customHeaders`；如需隔离，显式设为 `{}`。 |

### `plugins.scheduledPush` 配置

`ScheduledPushBot` 用于**主动推送**：`daily` / `interval` 按计划拉取外部 API，解析 JSON 后推送文本或图片；`stream` 用独立长轮询线程实时拉取消息流，适合 Telegram 频道 → VX 群转发。

> 注意：`daily` / `interval` 支持 **JSON API**、`GET/POST(JSON)`、**文本 / 图片** 两类推送；暂不支持 cron、multipart、自定义 JS 表达式。`stream` 的消息类型由服务端逐条返回，当前支持文本、图片、视频；图片 / 视频依赖手机可访问 `mediaUrl`。

| 参数 | 类型 | 如何填写 | 可选值 / 默认行为 |
| :--- | :--- | :--- | :--- |
| `enabled` | `boolean` | 是否启用 ScheduledPushBot。 | `true` / `false`；默认 `false`（必须显式填 `true` 才启用）。 |
| `tickSeconds` | `number` | 调度线程扫描间隔，单位秒。 | 默认 `30`；常用 `30`、`60`；须 ≤ 60，否则可能整分钟跳过。越小越准时但更频繁轮询。 |
| `requestTimeout` | `number` | 默认 HTTP 请求超时，单位毫秒。 | 默认 `30000`；job 内可用 `request.timeout` 单独覆盖。 |
| `jobs` | `object[]` | 定时推送任务数组。 | 默认 `[]`：不执行任何定时推送。 |

### `plugins.scheduledPush.jobs[]` 配置

| 参数 | 类型 | 如何填写 | 可选值 / 默认行为 |
| :--- | :--- | :--- | :--- |
| `name` | `string` | 任务唯一名称。 | 必填；建议全局唯一，便于日志排查；重名 job 会被跳过。 |
| `enabled` | `boolean` | 是否启用该任务。 | `true` / `false`；默认 `true`（job 内不填也启用）。 |
| `target.sessionName` | `string` / `string[]` | 目标会话名；stream 转发可填数组一次扇出到多个群。 | 必填；建议与 VX 会话列表显示名称一致；缺失则该 job 被跳过。 |
| `target.isPrivate` | `boolean` | 标记目标是私聊还是群聊。 | `true` / `false`；默认 `false`；仅语义说明，发送仍按 `sessionName` 搜索会话。 |
| `targets` | `object[]` | 可选，多目标高级写法，每项含 `sessionName` / `isPrivate`。 | 默认不填；适合同一 job 同时发私聊和群聊，或每个目标 `isPrivate` 不同。 |
| `schedule.type` | `string` | 调度模式。 | `"daily"` / `"interval"` / `"stream"`；`stream` 为独立长轮询线程，不走 `tickSeconds`。 |
| `schedule.time` | `string` | 每日固定时间。 | `daily` 模式必填，格式 `"HH:MM"`（24 小时制），例如 `"08:30"`。 |
| `schedule.everyMinutes` | `number` | 按时间段触发，启动后的首次扫描就可能发送。 | `interval` 模式必填，须 > 0，例如 `30`、`60`、`180`；缺失或非正数会导致任务校验失败。 |
| `schedule.longPollSeconds` | `number` | stream 长轮询 hold 秒数。 | `stream` 模式使用；默认 `25`，服务端 demo 上限 `60`。 |
| `schedule.reconnectDelayMs` | `number` | stream 请求失败后的重连等待，单位毫秒。 | 默认 `3000`。 |
| `schedule.cursorFile` | `string` | stream 游标持久化文件。 | 默认 `/sdcard/VXBot/push_cursor_<job>.json`；用于避免重启 VXBot 后重复拉取旧消息。 |
| `request.method` | `string` | HTTP 请求方法。 | `daily` / `interval` 支持 `GET`（默认）或 `POST`；手机端 `stream` 固定使用 `GET`。 |
| `request.url` | `string` | 接口地址。 | 必填；`daily/interval` 应返回 JSON；`stream` 应指向 `/pull` 长轮询接口。 |
| `request.headers` | `object` | 请求头。 | 默认 `{}`；常用于 `Authorization`、自定义鉴权。 |
| `request.body` | `object` | POST 请求 JSON body。 | 默认 `{}`；仅 `POST` 模式使用；第一版只支持 JSON 对象。 |
| `request.timeout` | `number` | `daily` / `interval` 接口超时（毫秒）。 | 默认回退到插件级 `requestTimeout`（`30000`）。`stream` 的 `/pull` 超时为 `longPollSeconds × 1000 + 10000` 毫秒。 |
| `extract` | `object` | 模板变量映射。 | 默认 `{}`；键是变量名，值是 JSON 路径，例如 `"city": "data.city"`。 |
| `message.type` | `string` | 推送消息类型。 | `"text"` / `"image"`；默认 `"text"`。 |
| `message.template` | `string` | 文本模板。 | `text` 模式必填；支持 `{{var}}` 替换。 |
| `message.imageUrlPath` | `string` | 图片 URL 对应的 JSON 路径。 | `image` 模式必填，例如 `"data.image_url"`。 |
| `dedupe.keyPath` | `string` | 数据去重 key 对应的 JSON 路径。 | 默认 `""`（不去重）；填了之后接口数据没变时会跳过重复推送。 |

### `extract` 和模板怎么写

第一版不做 JSONPath/JMESPath，只支持**简单路径取值**：
- 对象字段：`data.city`
- 数组索引：`data.items.0.title`

模板只支持 `{{变量名}}` 替换，例如：

```json
{
  "extract": {
    "city": "data.city",
    "summary": "data.summary",
    "temp": "data.temp"
  },
  "message": {
    "type": "text",
    "template": "【天气】{{city}}\n{{summary}}\n温度：{{temp}}°C"
  }
}
```

### Telegram 频道实时转发 (`schedule.type="stream"`)

[stream_api.js](plugin_api_demo/stream_api.js) 是 Node.js 转发服务，**不会直接登录 Telegram**。它轮询另外部署的频道 JSON 服务（例如 `tg-lite-listener`），把消息放进内存队列。手机通过 `/pull` 长轮询，收到媒体地址后自行下载。服务端示例没有内置鉴权，请只在可信网络中使用，不要把 `/push`、`/pull` 直接暴露到公网。

在电脑或服务器上启动：

```bash
node plugin_api_demo/stream_api.js
```

不配置源时，默认读取 `http://localhost:34567/json/zaihuapd?limit=1`。单个源仍可通过 `TG_SOURCE_URL` 指定；多个源使用 `TG_SOURCE_URLS`，值为 **JSON 字符串数组**：

```bash
TG_SOURCE_URLS='["http://localhost:34567/json/zaihuapd?limit=1","http://localhost:34567/json/ce_observe?limit=1"]' \
node plugin_api_demo/stream_api.js
```

- 只启动一个 Node 服务：每个源独立轮询和去重，再汇入同一个 `/pull` 消息队列；一个源失败不会阻塞其他源。
- **手机端继续使用原来的一个 stream 任务**，不用修改 `request.url`、目标会话或 `cursorFile`。服务器 IP 和 `PORT` 保持原值即可；所有源发往该任务配置的目标会话。
- 配置优先级：`TG_SOURCE_URLS` > `TG_SOURCE_URL` > 默认源。重复 URL 会去重；无效 JSON、空数组或非 HTTP/HTTPS 地址会报错并退出，避免错误配置下继续运行。
- 每个源默认使用自己的 `chats[0].title` 作为消息前缀；设置 `TG_CHANNEL_NAME` 时会覆盖所有源的显示名。
- `TG_POLL_SECONDS` 默认 `5` 秒；`TG_SKIP_HISTORY=1` 会对每个源分别跳过首次取到的消息。`TG=0` 仍只保留手动 `/push` 注入功能。
- `limit=1` 每次只取最新一条，轮询间隔内若出现多条新消息，中间消息可能漏掉；如果上游支持，可以调大 `limit` 并缩短轮询间隔，但这不等于完整的历史补拉。

**手机端配置**：同时打开 `plugins.scheduledPush.enabled` 和对应任务的 `enabled`。示例服务默认监听 `8093`，仓库配置模板里写的是 `8092`，请以实际 `PORT` 为准。手机的 `request.url` 填电脑或服务器的可达地址，不要填 `0.0.0.0`、`localhost` 或 `127.0.0.1`。

```json
{
  "plugins": {
    "scheduledPush": {
      "enabled": true,
      "jobs": [{
        "name": "telegram_channel_stream",
        "enabled": true,
        "target": { "sessionName": ["测试群"] },
        "schedule": { "type": "stream", "longPollSeconds": 25 },
        "request": { "url": "http://192.168.1.100:8093/pull" }
      }]
    }
  }
}
```

服务端 `GET /pull?after=123&timeout=25` 的响应示例（`cursor` 指向本批最后一条消息）：

```json
{
  "cursor": 125,
  "messages": [
    { "id": 124, "type": "text", "text": "【频道】正文" },
    { "id": 125, "type": "image", "text": "说明文字", "mediaUrl": "http://.../image.jpg" }
  ]
}
```

运行机制与故障自愈：

- 服务端 `stream_api.js` 的消息队列和队列 id 是**内存态**，Node 服务重启后 `lastId` 会从 0 重新开始。
- 手机端把游标写入 `schedule.cursorFile`，不同任务请用不同路径。游标在处理完一批消息后推进，**不是微信送达回执**；单条下载失败可能被跳过。媒体消息如有说明文字，先发送文字再发文件。服务端给单条消息指定 `target` 时，会覆盖任务默认目标。
- 服务端已加入 **stale cursor 自愈**：如果手机请求的 `after` 大于当前服务端 `lastId`，说明服务端大概率重启过；服务端会返回当前 `lastId` 让手机游标自动回落，避免一直 `pending=0`、永远收不到新消息。
- `after<=0` 表示“从现在开始订阅”，不会回灌已有内存队列，避免重启 VXBot 后刷历史。
- 服务端会打印 `/pull` 访问日志，例如：`[pull] from=... after=267 timeout=25 lastId=2 pending=0`；看到 `after > lastId` 时会打印 stale cursor reset 日志。
- 没有 Telegram 上游时可用 `TG=0 node plugin_api_demo/stream_api.js`。首次订阅时如果队列为空，先注入一条占位消息，等日志出现 `after=1` 后再注入测试消息，否则首条可能被当作历史跳过。

```bash
# 在服务端另开终端，仅在目标为测试会话时执行。若队列已有消息，可跳过第一条。
curl -X POST http://127.0.0.1:8093/push -H 'Content-Type: application/json' -d '{"type":"text","text":"初始化游标"}'
# 等手机的 /pull 请求带上非零 after，再执行：
curl -X POST http://127.0.0.1:8093/push -H 'Content-Type: application/json' -d '{"type":"text","text":"【自测】stream push test"}'
```

排查顺序：

1. API 端看到 `[queue] +#...`：说明消息已进入服务端 `/pull` 队列。
2. API 端看到 `[pull] from=...`：说明 AutoJS6 手机端确实在长轮询。
3. 手机端看到 `[ScheduledPush] Stream <job>: forwarded ...`：说明手机已拉到消息并进入发送队列。
4. 手机端看到 `Processing Send Task for: ...`：说明 VXBot 开始执行微信发送；若之后失败，多半是会话名、微信搜索 UI、媒体下载或分享 Intent 问题。

服务端回归测试使用模拟上游和计时器，不依赖真实 Telegram 服务或 Android 设备：

```bash
node tests/stream_api.test.js
```

### `ScheduledPushBot` 使用建议

- **文本推送**：适合天气、公告、新闻摘要、值班状态、监控摘要。
- **图片推送**：适合海报、横幅、日报封面等接口直接返回图片 URL 的场景。
- **daily 模式**：适合每天固定时间播报，例如 `08:30` 天气。
- **interval 模式**：适合每隔 N 分钟轮询接口，例如每 60 分钟检查一次公告更新。
- **去重建议**：只要接口里有更新时间、版本号、文章 ID 等字段，就尽量填 `dedupe.keyPath`，避免内容没变还重复推送。
- **会话名建议**：`target.sessionName` 最好直接填 VX 会话列表里肉眼看到的名称，避免搜索失败。


## 运行排查

诊断时使用普通日志版，停止旧脚本后再切换。仅错误日志版看不到下面的大部分过程信息。

| 现象 | 怎么查 |
| --- | --- |
| 改了配置没有生效 | 核对启动日志显示的配置路径、插件注册和开关。脚本同目录的文件优先于全局配置。 |
| 群聊不回、回复很慢 | 先检查会话名和 `mentionString`，再看 `Ignored batch (Strict Mention)`、`[Dedupe]` 和亮屏暂缓设置。 |
| 回复后停在搜索页 | 查看 `[SendTiming]` 的 `recheck`、`returnHome` 和 `home`。快速返回会识别聊天页、键盘收起后的状态、搜索结果和底部标签；无法确认页面时停止，避免误退。 |
| 公众号没有总结 | `[LinkSummary] No url captured` 表示未读到链接；`Empty article content` 表示没有取到可用正文；`Picture post chars=` 是已提取的配文字数；`LLM HTTP` 则应检查总结接口。先确认 `fetchContent` 和去重窗口。 |
| 视频很慢或未收到 | `[VideoTiming]` 的 `parse` 是解析接口时间，`download` 包括下载及必要的 HLS 合成，`total` 不包含排队和微信上传。`Download failed: 403` 是媒体请求被拒绝，`Invalid media` 是内容或轨道校验未通过。 |
| 视频已下载但分享失败 | 核对手机剩余空间、媒体权限、会话搜索结果及微信分享页。`sent=true` 或分享按钮点击成功都不证明对方已收到。 |

## 开发与测试

```bash
# Node.js 22+，在项目根目录执行。测试模拟手机环境、网络和计时器。
node --test --test-concurrency=1 tests/*.test.js

# 只验证公众号普通文章、多图帖、无文案和 URL 模式
node tests/link_summary.test.js
```

`npm test` 是旧的本地打包命令，依赖未跟踪的 `test/test.js`，不是上述回归测试入口。Node 测试不能代替 Android 真机验证；修改 UI 或媒体逻辑后，请在测试会话里核对实际收发、回到首页和音视频播放。

| 入口或目录 | 用途 |
| --- | --- |
| [demo.js](demo.js)、[config.json.example](config.json.example) | 手机端入口、配置加载、插件注册和启动示例 |
| [package.json](package.json)、[vxbot_log_noop.js](vxbot_log_noop.js) | esbuild 构建命令和仅错误日志版的空函数 |
| [src/bot.js](src/bot.js) | 通知与轮询、消息分发、去重、发送队列和视频延迟清理 |
| [src/modules/vchat.js](src/modules/vchat.js) | 微信 UI 适配、读取消息、复制链接、控制分享和返回首页 |
| [src/modules/media_referer.js](src/modules/media_referer.js)、[src/modules/youtube_hls.js](src/modules/youtube_hls.js) | 视频请求来源选择、YouTube 轨道下载和合成 |
| [src/plugins/](src/plugins/) | 对话、随机图片、视频、公众号总结及定时推送；实际启用顺序以 `demo.js` 为准 |
| [plugin_api_demo/](plugin_api_demo/)、[tests/](tests/) | 推送服务示例及 Node 回归测试 |

## 🙏 致谢
特别感谢 [tmkook/vchat](https://github.com/tmkook/vchat) 项目提供的基础思路与核心代码实现。

## 📄 License
MIT