/**
 * LinkSummaryBot - 公众号文章卡片自动总结
 *
 * 白名单会话(群/私聊)里收到公众号文章卡片时(群里无需 @bot):
 *   取卡片原始链接 →
 *     fetchContent=true  : 本地抓 mp.weixin 正文 → LLM 总结
 *     fetchContent=false : 直接把 URL 交给后端 LLM/接口总结
 *   → 发回该聊天(群里不 @ 人)。
 * 卡片检测与取链接由 vchat 提供(ctx.card.captureUrl)。
 */
function normalizeSessionName(name) {
    return (name || "").replace(/\(\d+\)$/, "").trim();
}

function matchesWhitelist(sessionName, whitelist) {
    if (!whitelist || whitelist.length === 0) return false;
    var n = normalizeSessionName(sessionName);
    for (var i = 0; i < whitelist.length; i++) {
        var c = normalizeSessionName(whitelist[i]);
        if (n === c || n.indexOf(c) > -1) return true;
    }
    return false;
}

function LinkSummaryBot(config) {
    this.name = "LinkSummaryBot";
    this.config = config || {};
    this.config.enabled = this.config.enabled === true;
    this.config.apiKey = this.config.apiKey || "";
    this.config.baseUrl = (this.config.baseUrl || "https://api.openai.com/v1").replace(/\/$/, "");
    this.config.endpoint = this.config.endpoint || (this.config.baseUrl + "/chat/completions");
    this.config.model = this.config.model || "gpt-3.5-turbo";
    this.config.requestTimeout = this.config.requestTimeout || 90000;
    this.config.fetchTimeout = this.config.fetchTimeout || 30000;
    this.config.customHeaders = this.config.customHeaders || {};
    this.config.whitelist = this.config.whitelist || [];
    // true: 机器人本地抓正文再总结; false: 只把 URL 交给后端
    this.config.fetchContent = this.config.fetchContent !== false;
    this.config.maxContentChars = this.config.maxContentChars || 6000;
    this.config.summaryPrompt = this.config.summaryPrompt ||
        "你是公众号文章总结助手。请用简洁中文概括文章核心内容，给出 3-6 条要点，不要寒暄、不要复述标题、不要编造原文没有的信息。";

    this.contexts = {}; // 去重：每个会话+用户的已处理卡片
    this.TTL = 20 * 60 * 1000;
}

LinkSummaryBot.prototype.buildHeaders = function () {
    var h = { "Authorization": "Bearer " + this.config.apiKey, "Content-Type": "application/json" };
    var ch = this.config.customHeaders || {};
    for (var k in ch) {
        if (ch.hasOwnProperty(k)) h[k] = ch[k];
    }
    return h;
};

LinkSummaryBot.prototype.handleAsync = function (ctx, callback) {
    if (!this.config.enabled) return false;

    var card = ctx.card;
    if (!card || !card.captureUrl) return false; // 不是卡片，交给后续插件

    var sessionName = normalizeSessionName(ctx.sessionName || ctx.sender || "");
    if (this.config.whitelist.length > 0 && !matchesWhitelist(sessionName, this.config.whitelist)) {
        console.log("[LinkSummary] Rejected: not in whitelist");
        return false;
    }

    var ctxKey = sessionName + "|" + (ctx.user || "");
    var store = this.contexts[ctxKey] || (this.contexts[ctxKey] = {});
    var dedupeKey = "card|" + (card.title || "");
    var now = new Date().getTime();

    if (store[dedupeKey] && (now - store[dedupeKey]) < this.TTL) {
        console.log("[LinkSummary] Dedupe: already handled card: " + (card.title || "").substring(0, 20));
        return true; // 已处理过，吃掉这条消息，避免其他插件再处理
    }

    // 立刻标记为已处理：即使后续取链接/抓取/总结失败，也不再反复点开文章(防 UI 循环)
    store[dedupeKey] = now;
    for (var k in store) {
        if (store.hasOwnProperty(k) && (now - store[k]) > this.TTL) delete store[k];
    }

    console.log("[LinkSummary] Handling card: " + (card.title || "").substring(0, 30));

    // 1. 同步取原始链接(会短暂打开文章页再返回聊天)
    var url = null;
    try {
        url = card.captureUrl();
    } catch (e) {
        console.error("[LinkSummary] captureUrl error: " + e);
    }
    if (!url || !/^https?:\/\//.test(url)) {
        console.warn("[LinkSummary] No url captured, skip");
        return true;
    }
    console.log("[LinkSummary] URL: " + url);

    // 不 @ 任何人的干净回复上下文
    var replyCtx = {
        sessionName: ctx.sessionName,
        sender: ctx.sender,
        user: "",
        isPrivate: ctx.isPrivate === true,
        text: "",
        rawText: "",
        quote: null,
        vchat: ctx.vchat
    };

    var self = this;
    var title = card.title || "";
    var fetchContent = this.config.fetchContent !== false;

    // 2. 异步总结 + 回复(网络耗时，不阻塞分发)
    //    fetchContent=true  → 本地抓正文再喂 LLM
    //    fetchContent=false → 只把 URL 喂给后端(适合后端可自行抓取/解析)
    threads.start(function () {
        try {
            var summary = "";
            if (fetchContent) {
                var content = self.fetchArticleText(url);
                if (!content) {
                    console.warn("[LinkSummary] Empty article content for: " + url);
                    return;
                }
                summary = self.summarize(title, content, null);
            } else {
                console.log("[LinkSummary] fetchContent=false, send URL to backend: " + url);
                summary = self.summarize(title, null, url);
            }
            if (!summary) {
                console.warn("[LinkSummary] Empty summary");
                return;
            }
            var head = title ? ("【公众号总结】" + title + "\n\n") : "【公众号总结】\n\n";
            if (callback) callback(replyCtx, head + summary);
        } catch (e) {
            console.error("[LinkSummary] Async error: " + e);
        }
    });

    return true;
};

LinkSummaryBot.prototype.fetchArticleText = function (url) {
    var res;
    try {
        res = http.get(url, {
            timeout: this.config.fetchTimeout,
            headers: {
                "User-Agent": "Mozilla/5.0 (Linux; Android 12; wv) AppleWebKit/537.36 (KHTML, like Gecko) Mobile Safari/537.36"
            }
        });
    } catch (e) {
        console.error("[LinkSummary] Fetch error: " + e);
        return "";
    }

    if (!res || res.statusCode < 200 || res.statusCode >= 300) {
        console.error("[LinkSummary] Fetch HTTP " + (res ? res.statusCode : "no-response"));
        return "";
    }

    var html = "";
    try {
        html = res.body.string();
    } catch (e) {
        console.error("[LinkSummary] Read body failed: " + e);
        return "";
    }
    return this.extractText(html);
};

/** @param {string} text @returns {string} */
function decodeArticleEntities(text) {
    return text
        .replace(/&nbsp;/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'");
}

/**
 * 微信多图帖把换行等字符编码在字符串中。仅解码文本，不执行网页脚本。
 * @param {string} value
 * @returns {string}
 */
function decodePictureText(value) {
    /** @param {string} token @returns {string} */
    function unescapeChar(token) {
        var ch = token.charAt(1);
        if (ch === "x" || ch === "u") return String.fromCharCode(parseInt(token.slice(2), 16));
        if (ch === "n") return "\n";
        if (ch === "r") return "\r";
        if (ch === "t") return "\t";
        return ch;
    }
    var text = value.replace(/\\(?:x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|[nrt'"\\/])/g, unescapeChar);
    return decodeArticleEntities(text).replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * 只对微信图片消息（item_show_type=8）读文案，普通文章的 description 通常只是摘要。
 * @param {string} html
 * @returns {string|null} null 表示不是图片消息；空串表示没有可总结的文案。
 */
function extractPicturePost(html) {
    var start = html.indexOf("window.cgiDataNew");
    var end = start < 0 ? -1 : html.indexOf("</script>", start);
    var data = end < 0 ? "" : html.substring(start, end);
    var type = /\bitem_show_type["']?\s*:\s*["']?(\d+)/.exec(data) ||
        /window\.item_show_type\s*=\s*["']?(\d+)/.exec(html);
    if (!type || type[1] !== "8") return null;

    // 限定在初始化数据块内查找，避免读到推荐文章或脚本模板。
    var field = /\bcontent_noencode["']?\s*:\s*(["'])/.exec(data);
    if (field) {
        var first = field.index + field[0].length;
        for (var i = first; i < data.length; i++) {
            if (data.charAt(i) === "\\") i++;
            else if (data.charAt(i) === field[1]) {
                var content = decodePictureText(data.substring(first, i));
                if (content) return content;
                break;
            }
        }
    }
    var headEnd = html.indexOf("</head>");
    var head = html.substring(0, headEnd < 0 ? 262144 : headEnd);
    var meta = /<meta\b[^>]*\b(?:name|property)\s*=\s*["'](?:og:)?description["'][^>]*>/i.exec(head);
    var attr = meta && /\bcontent\s*=\s*(["'])([\s\S]*?)\1/i.exec(meta[0]);
    return attr ? decodePictureText(attr[2]) : "";
}

/** @param {string} html @returns {string} */
LinkSummaryBot.prototype.extractText = function (html) {
    if (!html) return "";

    var pictureText = extractPicturePost(html);
    if (pictureText !== null) {
        if (!pictureText) console.error("[LinkSummary] Picture post has no readable caption");
        else console.log("[LinkSummary] Picture post chars=" + pictureText.length);
        return pictureText.substring(0, this.config.maxContentChars);
    }

    // 普通公众号文章仍使用原正文容器。
    var idx = html.indexOf('id="js_content"');
    var body = idx > -1 ? html.substring(idx) : html;
    body = body.replace(/<(script|style)[\s\S]*?<\/(script|style)>/gi, " ");
    var text = decodeArticleEntities(body.replace(/<[^>]+>/g, " "));
    return text.replace(/\s+/g, " ").trim().substring(0, this.config.maxContentChars);
};

/**
 * @param {string} title 文章标题
 * @param {string|null} content 正文(fetchContent=true 时传入)
 * @param {string|null} url 原文链接(fetchContent=false 时传入)
 */
LinkSummaryBot.prototype.summarize = function (title, content, url) {
    var userContent;
    if (url) {
        userContent = "文章标题：" + (title || "") + "\n\n文章链接：\n" + url;
    } else {
        userContent = "文章标题：" + (title || "") + "\n\n正文：\n" + (content || "");
    }

    var messages = [
        { role: "system", content: this.config.summaryPrompt },
        { role: "user", content: userContent }
    ];

    var res;
    try {
        res = http.postJson(this.config.endpoint, {
            model: this.config.model,
            messages: messages,
            stream: false
        }, {
            timeout: this.config.requestTimeout,
            headers: this.buildHeaders()
        });
    } catch (e) {
        console.error("[LinkSummary] LLM error: " + e);
        return "";
    }

    if (!res || res.statusCode < 200 || res.statusCode >= 300) {
        var rb = "";
        try { rb = res ? res.body.string() : ""; } catch (e) {}
        console.error("[LinkSummary] LLM HTTP " + (res ? res.statusCode : "no-response") + " " + rb.substring(0, 200));
        return "";
    }

    var raw = "";
    try { raw = res.body.string(); } catch (e) { return ""; }

    var bodyJson = null;
    try { bodyJson = JSON.parse(raw); } catch (e) { return raw.trim(); }

    if (bodyJson && bodyJson.choices && bodyJson.choices[0] && bodyJson.choices[0].message) {
        var c = bodyJson.choices[0].message.content;
        return (typeof c === "string") ? c.trim() : "";
    }
    return "";
};

export default LinkSummaryBot;
