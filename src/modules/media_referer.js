/**
 * 只取 HTTP(S) 来源站点，不向下载端传递用户信息、路径、查询签名或片段。
 * @param {string} value
 * @returns {string}
 */
function originOf(value) {
    try {
        var url = new java.net.URL(String(value));
        var protocol = String(url.getProtocol()).toLowerCase();
        var host = String(url.getHost()).toLowerCase();
        var port = Number(url.getPort());
        if ((protocol !== "http" && protocol !== "https") || !host || port > 65535) return "";
        if (!/^(?:[a-z0-9._-]+|\[[a-f0-9:.]+\])$/.test(host)) return "";
        return protocol + "://" + host + (port >= 0 ? ":" + port : "") + "/";
    } catch (e) {
        return "";
    }
}

/**
 * 生成下载 Referer 候选列表。403 时可换同一来源的合法站点 Referer 重试。
 * @param {string} mediaUrl
 * @param {string} [shareText]
 * @param {string} [configured]
 * @returns {string[]}
 */
export function mediaReferers(mediaUrl, shareText, configured) {
    var explicit = String(configured || "").trim();
    if (explicit) return ["", explicit];

    var match = String(shareText || "").match(/https?:\/\/[^\s<>"'，。！？；、）】]+/i);
    var source = match ? originOf(match[0]) : "";
    var target = originOf(mediaUrl);
    var result = [];
    var add = function (value) {
        if (value !== undefined && value !== null && result.indexOf(value) === -1) result.push(value);
    };

    // 先模拟浏览器直接打开签名 CDN 地址：不发送 Referer。
    add("");
    var isDouyin = /douyin|douyinvod/.test(source) || /douyin|douyinvod/.test(target);
    if (isDouyin) {
        // 不同抖音 CDN 节点对来源页校验不一致，按常见来源依次尝试。
        add("https://www.douyin.com/");
        add("https://v.douyin.com/");
        add("https://www.iesdouyin.com/");
        add(source);
        add(target);
    } else if (/x\.com|twitter\.com|t\.co/.test(source) || target === "https://video.twimg.com/") {
        add("https://x.com/");
        add("https://twitter.com/");
        add("");
        add(source);
        add(target);
    } else {
        if (source) add(source);
        add(target);
        add("");
    }

    if (result.length === 0 || result.every(function (item) { return !item; })) {
        throw new Error("无效的媒体下载地址");
    }
    return result;
}

/**
 * 返回默认下载 Referer，兼容旧调用方。
 * @param {string} mediaUrl
 * @param {string} [shareText]
 * @returns {string}
 */
export function mediaReferer(mediaUrl, shareText) {
    return mediaReferers(mediaUrl, shareText)[0];
}
