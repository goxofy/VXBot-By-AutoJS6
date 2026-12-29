import { mediaReferers } from '../modules/media_referer.js';
import { assembleYoutubeVideo } from '../modules/youtube_hls.js';

/** @param {string} path @returns {string} 文件前 12 字节，不信任 URL 后缀或响应 MIME。 */
function filePrefix(path) {
    var input = new java.io.RandomAccessFile(path, "r");
    try {
        var prefix = "";
        for (var i = 0; i < 12; i++) {
            var b = input.read();
            if (b < 0) break;
            prefix += String.fromCharCode(b);
        }
        return prefix;
    } finally {
        input.close();
    }
}

/**
 * 在媒体扫描和进入发送队列之前，确认 Android 能读出视频轨道及有效时长。
 * @param {string} path
 * @param {boolean} requireAudio 合成的双轨视频必须有声音
 * @returns {boolean}
 */
function isPlayableMp4(path, requireAudio) {
    if (filePrefix(path).slice(4, 8) !== "ftyp") return false;
    var reader = new android.media.MediaMetadataRetriever();
    var keys = android.media.MediaMetadataRetriever;
    try {
        reader.setDataSource(path);
        return Number(reader.extractMetadata(keys.METADATA_KEY_DURATION)) > 0 &&
            Number(reader.extractMetadata(keys.METADATA_KEY_VIDEO_WIDTH)) > 0 &&
            (!requireAudio || String(reader.extractMetadata(keys.METADATA_KEY_HAS_AUDIO)) === "yes");
    } finally {
        reader.release();
    }
}

function VideoBot(config) {
    this.config = config || {};
    this.name = "VideoBot";

    var baseUrl = this.config.serverUrl || "http://127.0.0.1:8080";
    baseUrl = baseUrl.replace(/\/$/, "");

    this.apiUrl = this.config.apiUrl || (baseUrl + "/video/share/url/parse");
    this.triggerCommand = this.config.command || "下载";

    // 下载大小上限(MB)，默认 200MB。仅传 0 时不设上限。
    var maxDownloadMB = this.config.maxDownloadMB;
    if (maxDownloadMB === undefined || maxDownloadMB === null || maxDownloadMB === "") {
        maxDownloadMB = 200;
    } else {
        maxDownloadMB = Number(maxDownloadMB);
        if (!isFinite(maxDownloadMB) || maxDownloadMB < 0) {
            console.warn("[VideoBot] Invalid maxDownloadMB, use default 200MB: " + this.config.maxDownloadMB);
            maxDownloadMB = 200;
        }
    }
    this.maxDownloadBytes = maxDownloadMB * 1024 * 1024;
}

VideoBot.prototype.safeClose = function (closeable) {
    if (!closeable || !closeable.close) return;
    try {
        closeable.close();
    } catch (e) {
    }
};

VideoBot.prototype.cleanupFile = function (path) {
    if (!path) return;
    try {
        if (files.exists(path)) {
            files.remove(path);
        }
    } catch (e) {
        console.warn("[VideoBot] Cleanup failed: " + path + " " + e);
    }
};

VideoBot.prototype.shouldRetryDownloadStatus = function (statusCode) {
    return statusCode === 408 || statusCode === 429 || statusCode >= 500;
};

VideoBot.prototype.scanMediaFile = function (path) {
    var intent = new android.content.Intent(android.content.Intent.ACTION_MEDIA_SCANNER_SCAN_FILE);
    intent.setData(android.net.Uri.fromFile(new java.io.File(path)));
    context.sendBroadcast(intent);
};

/**
 * 解析严格的 Content-Range，避免把错位响应拼进临时文件。
 * @param {string} header
 * @returns {{start: number, end: number, total: number}|null}
 */
function parseContentRange(header) {
    var match = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(String(header || "").trim());
    if (!match) return null;
    var start = Number(match[1]);
    var end = Number(match[2]);
    var total = Number(match[3]);
    if (!isFinite(start) || !isFinite(end) || !isFinite(total) || end < start || total <= end) return null;
    return { start: start, end: end, total: total };
}

/**
 * 使用 OkHttp 流式下载视频；失败重试时尽量从 .part 文件续传。
 * @param {string} realUrl 真实视频地址
 * @param {string} savePath 最终保存路径
 * @param {string} [sourceUrl] 原始页面地址，用于 Referer
 * @returns {{path: string|null, error: string|null}}
 */
VideoBot.prototype.downloadVideoWithRetry = function (realUrl, savePath, sourceUrl) {
    // === okhttp 真流式下载：直接用 okhttp 的 byteStream 边读边写盘，绕开 AutoJS6
    //     http.get 可能的整体缓冲，内存恒定，避免大视频一次性进内存导致 OOM。===
    var maxAttempts = 4;
    var retryDelays = [0, 1000, 2000, 3000];
    var timeout = 180000;
    var bufferSize = 64 * 1024;
    var tempPath = savePath + ".part";
    var finalFile = new java.io.File(savePath);
    var tempFile = new java.io.File(tempPath);
    var configuredReferer = String(this.config.referer || "").trim();
    var refererCandidates = mediaReferers(realUrl, sourceUrl, configuredReferer);
    var userAgent = "Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36";
    var lastError = "视频下载失败，请稍后重试";

    files.ensureDir("/sdcard/DCIM/Camera/");

    importClass(okhttp3.OkHttpClient);
    importClass(okhttp3.Request);
    importClass(java.util.concurrent.TimeUnit);

    var client = new OkHttpClient.Builder()
        .connectTimeout(timeout, TimeUnit.MILLISECONDS)
        .readTimeout(timeout, TimeUnit.MILLISECONDS)
        .writeTimeout(timeout, TimeUnit.MILLISECONDS)
        .build();

    for (var attempt = 1; attempt <= maxAttempts; attempt++) {
        if (retryDelays[attempt - 1] > 0) {
            sleep(retryDelays[attempt - 1]);
        }

        // 第一次确保同名残留不会污染新任务；后续失败保留 .part 以便 Range 续传。
        if (attempt === 1) {
            this.cleanupFile(tempPath);
            this.cleanupFile(savePath);
        }

        var response = null;
        var body = null;
        var input = null;
        var output = null;
        var success = false;
        var discardPartial = false;
        var resumeBytes = tempFile.exists() ? Number(tempFile.length()) : 0;
        var refererIndex = Math.min(attempt - 1, refererCandidates.length - 1);
        var referer = refererCandidates[refererIndex];

        try {
            console.log("[VideoBot] (okhttp) Download attempt " + attempt + "/" + maxAttempts +
                ", resume=" + resumeBytes + ", referer=" + (referer || "<none>"));

            var requestBuilder = new Request.Builder()
                .url(realUrl)
                .header("User-Agent", userAgent)
                .header("Accept", "*/*")
                .header("Accept-Encoding", "identity")
                .header("Range", "bytes=" + resumeBytes + "-");
            if (referer) {
                requestBuilder.header("Referer", referer);
            }
            var request = requestBuilder.build();
            response = client.newCall(request).execute();

            var code = response.code();
            if (code !== 200 && code !== 206) {
                lastError = "视频下载失败: " + code;
                console.error("[VideoBot] Download failed: " + code + ", partial=" + resumeBytes +
                    ", referer=" + referer);
                var alternateRefererAvailable = code === 403 && attempt < maxAttempts &&
                    refererIndex < refererCandidates.length - 1;
                discardPartial = !this.shouldRetryDownloadStatus(code) && !alternateRefererAvailable;
                if (discardPartial) {
                    return { path: null, error: lastError };
                }
                continue;
            }

            // 服务器忽略 Range 时返回 200，必须从头覆盖，不能把完整文件追加到半截文件后。
            var append = resumeBytes > 0 && code === 206;
            if (resumeBytes > 0 && code === 200) {
                this.cleanupFile(tempPath);
                resumeBytes = 0;
            }

            body = response.body();
            if (!body) {
                throw new java.io.IOException("empty response body");
            }

            // 206 的 Content-Length 只是剩余长度，Content-Range 才是完整文件大小。
            var expectedLength = -1;
            try {
                expectedLength = Number(body.contentLength());
            } catch (e) {
            }
            var contentRange = "";
            try {
                contentRange = String(response.header("Content-Range") || "");
            } catch (e) {
            }
            var range = code === 206 ? parseContentRange(contentRange) : null;
            if (code === 206) {
                if (!range || range.start !== resumeBytes ||
                    (expectedLength >= 0 && expectedLength !== range.end - range.start + 1)) {
                    discardPartial = true;
                    throw new java.io.IOException("invalid resume Content-Range: " + contentRange);
                }
            }
            var expectedTotal = range ? range.total : expectedLength;
            var contentType = String(response.header("Content-Type") || "").split(";")[0].trim().toLowerCase();
            var host = String(response.request().url().host()).toLowerCase();

            if (this.maxDownloadBytes > 0 && expectedTotal > this.maxDownloadBytes) {
                var capMb = Math.round(this.maxDownloadBytes / 1024 / 1024);
                var vidMb = Math.round(expectedTotal / 1024 / 1024);
                console.warn("[VideoBot] Video too large: " + vidMb + "MB > cap " + capMb + "MB, skip");
                discardPartial = true;
                return { path: null, error: "视频太大(" + vidMb + "MB，上限 " + capMb + "MB)，已跳过下载" };
            }

            // 真流式：byteStream() 不会把整段视频读进内存；64KB 减少 JS/Java 桥接次数。
            input = new java.io.BufferedInputStream(body.byteStream(), bufferSize);
            output = new java.io.BufferedOutputStream(new java.io.FileOutputStream(tempFile, append), bufferSize);

            var buffer = java.lang.reflect.Array.newInstance(java.lang.Byte.TYPE, bufferSize);
            var bytesRead = 0;
            var totalBytes = resumeBytes;
            var oversized = false;

            while ((bytesRead = input.read(buffer)) !== -1) {
                if (bytesRead > 0) {
                    output.write(buffer, 0, bytesRead);
                    totalBytes += bytesRead;
                    if (this.maxDownloadBytes > 0 && totalBytes > this.maxDownloadBytes) {
                        oversized = true;
                        break;
                    }
                }
            }
            output.flush();

            this.safeClose(output);
            output = null;
            this.safeClose(input);
            input = null;
            this.safeClose(body);
            body = null;
            this.safeClose(response);
            response = null;

            if (oversized) {
                var capMb2 = Math.round(this.maxDownloadBytes / 1024 / 1024);
                console.warn("[VideoBot] Video exceeded cap " + capMb2 + "MB during stream, abort");
                discardPartial = true;
                return { path: null, error: "视频太大(超过 " + capMb2 + "MB)，已跳过下载" };
            }

            var actualLength = Number(tempFile.length());
            if (totalBytes <= 0 || actualLength <= 0) {
                throw new java.io.IOException("downloaded empty file");
            }
            if (expectedTotal > 0 && actualLength !== expectedTotal) {
                throw new java.io.IOException("downloaded size mismatch: expected=" + expectedTotal + ", actual=" + actualLength);
            }

            // 成功下载的可能是播放清单或错误页；不能按文件大小猜测，更不能把它当视频发给微信。
            var isPlaylist = filePrefix(tempPath).indexOf("#EXTM3U") === 0;
            try {
                if (isPlaylist) {
                    if (!/^(?:[a-z0-9-]+\.)+googlevideo\.com$/.test(host) || actualLength > 1024 * 1024) {
                        throw new Error("不支持的 HLS 清单");
                    }
                    console.log("[VideoBot] YouTube HLS: assembling video and audio");
                    assembleYoutubeVideo(String(files.read(tempPath)), client, tempPath, this.maxDownloadBytes);
                    actualLength = Number(tempFile.length());
                    if (this.maxDownloadBytes > 0 && actualLength > this.maxDownloadBytes) throw new Error("合成文件过大");
                }
                if (!isPlayableMp4(tempPath, isPlaylist)) throw new Error("无有效 MP4 视频轨道");
            } catch (formatError) {
                discardPartial = true;
                // 异常可能包含带签名的分片地址，不记录地址及响应正文。
                var reason = String(formatError).split(/https?:/i)[0].slice(0, 120);
                console.error("[VideoBot] Invalid media: hls=" + isPlaylist + ", type=" + contentType +
                    ", bytes=" + actualLength + ", reason=" + reason);
                return { path: null, error: isPlaylist ? "视频播放清单无法合成为可发送的 MP4，未发送" :
                    "下载内容不是可播放的 MP4 视频，未发送" };
            }

            this.cleanupFile(savePath);
            if (!tempFile.renameTo(finalFile)) {
                throw new java.io.IOException("rename temp file failed");
            }

            success = true;
            console.log("[VideoBot] Download Complete (okhttp), size=" + actualLength + " expected=" + expectedTotal);
            return { path: savePath, error: null };
        } catch (e) {
            lastError = "视频下载失败，请稍后重试";
            console.error("[VideoBot] Download attempt " + attempt + " failed: " + e);
        } finally {
            this.safeClose(output);
            this.safeClose(input);
            this.safeClose(body);
            this.safeClose(response);

            if (!success && discardPartial) {
                this.cleanupFile(tempPath);
                this.cleanupFile(savePath);
            }
        }
    }

    // 本次任务最终失败时不留下无主临时文件；同一任务内的重试会保留它续传。
    this.cleanupFile(tempPath);
    this.cleanupFile(savePath);
    return { path: null, error: lastError };
};

VideoBot.prototype.handleAsync = function (ctx, callback) {
    if (!ctx.text) return false;

    var lines = ctx.text.split('\n');
    var targetLine = null;

    for (var i = 0; i < lines.length; i++) {
        var line = lines[i].trim();
        if (line.indexOf(this.triggerCommand) === 0) {
            targetLine = line;
            console.log("[VideoBot] Found trigger line: " + line);
            break;
        }
    }

    if (!targetLine) {
        return false;
    }

    var content = targetLine.substring(this.triggerCommand.length).trim();
    if (!content) return false;

    console.log("[VideoBot] Triggered with: " + content);

    if (ctx.vchat && ctx.vchat.isChat()) {
        var originalMsg = ctx.text.length > 30 ? ctx.text.substring(0, 30) + "..." : ctx.text;
        var feedbackText = "Re: " + originalMsg + "\n------------------------------\n正在下载视频请稍候...";

        var feedbackSent;
        if (!ctx.isPrivate && ctx.user) {
            feedbackSent = ctx.vchat.sendAtText(ctx.user, feedbackText);
        } else {
            feedbackSent = ctx.vchat.sendText(feedbackText);
        }
        if (feedbackSent && ctx.markSendSucceeded) {
            ctx.markSendSucceeded("video-feedback");
        }
        console.log("[VideoBot] Sent sync feedback: " + (!!feedbackSent));
    }

    var self = this;
    threads.start(function () {
        try {
            var requestStartedAt = new Date().getTime();
            var requestUrl = self.apiUrl;
            var headers = {};

            var authMatch = requestUrl.match(/^(https?:\/\/)([^:@]+):([^:@]+)@(.+)$/);
            if (authMatch) {
                var protocol = authMatch[1];
                var user = authMatch[2];
                var pass = authMatch[3];
                var rest = authMatch[4];

                requestUrl = protocol + rest;
                var auth = android.util.Base64.encodeToString(java.lang.String(user + ":" + pass).getBytes(), 2);
                headers["Authorization"] = "Basic " + auth.trim();
                console.log("[VideoBot] Extracted Basic Auth credentials for user: " + user);
            }

            requestUrl += (requestUrl.indexOf("?") === -1 ? "?" : "&") + "url=" + encodeURIComponent(content);
            console.log("[VideoBot] Final Request URL: " + requestUrl);

            var res = http.get(requestUrl, {
                headers: headers,
                timeout: 120000
            });

            var bodyString = "";
            try {
                bodyString = res.body.string();
            } catch (e) {
                console.error("[VideoBot] Failed to read response body: " + e);
            }

            console.log("[VideoBot] Response Body (First 100 chars): " + bodyString.substring(0, 100));

            var body = null;
            try {
                body = JSON.parse(bodyString);
            } catch (e) {
                console.error("[VideoBot] JSON Parse Error. The server returned non-JSON content.");
                console.error("[VideoBot] Full Response: " + bodyString);
                callback(ctx, { type: "text", content: "接口返回格式错误，请检查日志" });
                return;
            }

            if (!body) {
                console.error("[VideoBot] Empty JSON object");
                callback(ctx, { type: "text", content: "解析失败: 空响应" });
                return;
            }

            var data = body;
            if (body.data && typeof body.data === 'object') {
                data = body.data;
            }

            if (data.video_url) {
                var realUrl = data.video_url;
                var videoTitle = data.title || body.title || "无标题";
                var fileName = "vxbot_video_" + new Date().getTime() + ".mp4";
                var savePath = "/sdcard/DCIM/Camera/" + fileName;
                var resolvedAt = new Date().getTime();

                console.log("[VideoBot] Downloading to: " + savePath);
                var downloadResult = self.downloadVideoWithRetry(realUrl, savePath, content);
                var downloadedAt = new Date().getTime();
                console.log("[VideoTiming] parse=" + (resolvedAt - requestStartedAt) +
                    "ms, download=" + (downloadedAt - resolvedAt) + "ms, total=" +
                    (downloadedAt - requestStartedAt) + "ms, size=" +
                    (downloadResult.path ? new java.io.File(downloadResult.path).length() : 0));
                if (downloadResult.path) {
                    self.scanMediaFile(downloadResult.path);
                    callback(ctx, {
                        type: "video",
                        path: downloadResult.path,
                        text: "下载完成: " + videoTitle
                    });
                } else {
                    callback(ctx, { type: "text", content: downloadResult.error || "视频下载失败，请稍后重试" });
                }
            } else {
                console.error("[VideoBot] No video_url found in response");
                console.error("[VideoBot] Parsed Data Object: " + JSON.stringify(data));
                callback(ctx, { type: "text", content: "未找到视频直链" });
            }

        } catch (e) {
            console.error("[VideoBot] Error: " + e);
            callback(ctx, { type: "text", content: "处理出错: " + e });
        }
    });

    return true;
};

export default VideoBot;
