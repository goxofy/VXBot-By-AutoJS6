/**
 * 只处理 YouTube 点播的明文 H.264 TS + 独立 AAC 音轨，不执行清单中的任意 URL。
 * @param {string} url
 * @returns {string}
 */
function googleMediaUrl(url) {
    if (!/^https:\/\/(?:[a-z0-9-]+\.)+googlevideo\.com(?::443)?\/[^\s\\]+$/i.test(url)) {
        throw new Error("不支持的 YouTube 分片地址");
    }
    return url;
}

/** @param {string} text @returns {string[]} */
function playlistLines(text) {
    var lines = text.trim().split(/\r?\n/);
    if (lines[0] !== "#EXTM3U" || /#EXT-X-(?:KEY|SESSION-KEY|MAP|BYTERANGE|DISCONTINUITY|GAP|I-FRAMES-ONLY)\b/.test(text)) {
        throw new Error("清单无效、已加密或分片格式暂不支持");
    }
    return lines;
}

/**
 * 按 AUDIO 分组配对，长边不超过 1280，避免手机处理高清大文件。
 * @param {string} text
 * @returns {{video:string,audio:string}}
 */
export function selectYoutubeTracks(text) {
    var lines = playlistLines(text);
    var audio = {};
    var best = null;
    var pixels = 0;
    for (var i = 1; i < lines.length; i++) {
        var line = lines[i];
        if (!/^#EXT-X-MEDIA:/.test(line) || !/[:,]TYPE=AUDIO(?:,|$)/.test(line)) continue;
        var group = /[:,]GROUP-ID="(\d+)"/.exec(line);
        var uri = /[:,]URI="([^"]+)"/.exec(line);
        if (group && uri && (!audio[group[1]] || /,DEFAULT=YES\b/.test(line))) audio[group[1]] = uri[1];
    }
    for (var j = 1; j < lines.length - 1; j++) {
        var info = lines[j];
        if (!/^#EXT-X-STREAM-INF:/.test(info) || !/CODECS="avc1\.[^",]+,\s*mp4a\.40\.2"/.test(info)) continue;
        var id = /[:,]AUDIO="(\d+)"/.exec(info);
        var res = /[:,]RESOLUTION=(\d+)x(\d+)/.exec(info);
        if (!res || !id || !audio[id[1]] || Math.max(+res[1], +res[2]) > 1280) continue;
        var area = Number(res[1]) * Number(res[2]);
        if (area > pixels) {
            pixels = area;
            best = { video: googleMediaUrl(lines[j + 1]), audio: googleMediaUrl(audio[id[1]]) };
        }
    }
    if (!best) throw new Error("未找到可合成的 H.264 / AAC 轨道");
    return best;
}

/** @param {string} text @returns {{segments:string[], durationUs:number}} */
export function parseYoutubeTrack(text) {
    var lines = playlistLines(text);
    var segments = [];
    var durationUs = 0;
    if (lines[lines.length - 1] !== "#EXT-X-ENDLIST") throw new Error("暂不支持直播清单");
    for (var i = 1; i < lines.length; i++) {
        if (!lines[i] || lines[i][0] === "#") continue;
        var duration = /^#EXTINF:(\d+(?:\.\d+)?),/.exec(lines[i - 1]);
        if (!duration || !(Number(duration[1]) > 0) || segments.length >= 256) throw new Error("分片数量或结构不支持");
        durationUs += Math.round(Number(duration[1]) * 1000000);
        segments.push(googleMediaUrl(lines[i]));
    }
    if (!segments.length) throw new Error("清单缺少媒体分片");
    return { segments: segments, durationUs: durationUs };
}

/**
 * 限定每一跳的目标域名。音频分片的 ID3 时间戳不是 AAC 帧，合并前去掉。
 * @param {object} client 不自动跳转的 OkHttpClient
 * @param {string} url
 * @param {object} output Java OutputStream
 * @param {number} limit 剩余字节数
 * @param {object} buffer Java byte[]
 * @param {"aac"|"ts"|"playlist"} kind
 * @returns {number}
 */
function copyPart(client, url, output, limit, buffer, kind) {
    for (var hop = 0; hop <= 4; hop++) {
        var request = new okhttp3.Request.Builder().url(googleMediaUrl(url)).header("Accept-Encoding", "identity").build();
        var response = client.newCall(request).execute();
        try {
            var status = response.code();
            if (status === 301 || status === 302 || status === 303 || status === 307 || status === 308) {
                url = String(response.header("Location") || "");
                continue;
            }
            if (status !== 200 || !response.body()) throw new Error("分片请求失败 HTTP " + status);
            var length = Number(response.body().contentLength());
            if (length > limit) throw new Error("超过下载大小上限");
            var input = new java.io.DataInputStream(response.body().byteStream());
            var count = 0;
            if (kind === "aac") {
                input.readFully(buffer, 0, 10);
                count = 10;
                if (buffer[0] === 73 && buffer[1] === 68 && buffer[2] === 51) {
                    var skip = 0;
                    for (var i = 6; i < 10; i++) {
                        if (buffer[i] < 0) throw new Error("无效 ID3 长度");
                        skip = skip * 128 + buffer[i];
                    }
                    if (skip > buffer.length || skip + 10 > limit) throw new Error("音频标签过大");
                    input.readFully(buffer, 0, skip);
                    count += skip;
                    input.readFully(buffer, 0, 10);
                    count += 10;
                }
                if ((buffer[0] & 255) !== 255 || (buffer[1] & 246) !== 240) throw new Error("不是 ADTS 音频");
                if (count > limit) throw new Error("超过下载大小上限");
                output.write(buffer, 0, 10);
            }
            var n;
            while ((n = input.read(buffer)) !== -1) {
                if (!count && kind === "ts" && buffer[0] !== 71) throw new Error("不是 TS 视频分片");
                count += n;
                if (count > limit) throw new Error("超过下载大小上限");
                output.write(buffer, 0, n);
            }
            if (!count || (length >= 0 && count !== length)) throw new Error("分片不完整");
            return count;
        } finally {
            response.close();
        }
    }
    throw new Error("分片重定向过多");
}

/**
 * 两个本地轨道按时间交错写入，不在脚本里解码视频或把整段读入内存。
 * @param {string[]} paths
 * @param {string} destination
 * @param {number[]} durations 清单声明的各轨时长（微秒）
 * @returns {void}
 */
function muxTracks(paths, destination, durations) {
    var inputs = [];
    var tracks = [];
    var start = [];
    var muxer = null;
    try {
        muxer = new android.media.MediaMuxer(destination, android.media.MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
        for (var i = 0; i < 2; i++) {
            var extractor = new android.media.MediaExtractor();
            inputs.push(extractor);
            extractor.setDataSource(paths[i]);
            var wanted = i === 0 ? "video/avc" : "audio/mp4a-latm";
            for (var t = 0; t < extractor.getTrackCount(); t++) {
                var format = extractor.getTrackFormat(t);
                if (String(format.getString("mime")) !== wanted) continue;
                extractor.selectTrack(t);
                tracks.push(muxer.addTrack(format));
                start.push(Number(extractor.getSampleTime()));
                break;
            }
            if (tracks.length !== i + 1 || start[i] < 0) throw new Error("设备无法读取 " + wanted);
        }
        var buffer = java.nio.ByteBuffer.allocateDirect(2 * 1024 * 1024);
        var info = new android.media.MediaCodec.BufferInfo();
        muxer.start();
        var next = [0, 0];
        var last = [0, 0];
        while (next[0] !== Infinity || next[1] !== Infinity) {
            var index = next[0] <= next[1] ? 0 : 1;
            var input = inputs[index];
            buffer.clear();
            var size = input.readSampleData(buffer, 0);
            if (size <= 0) throw new Error("读取媒体帧失败");
            info.set(0, size, Math.max(0, next[index]), input.getSampleFlags() & 1);
            muxer.writeSampleData(tracks[index], buffer, info);
            last[index] = Math.max(last[index], next[index]);
            next[index] = input.advance() ? Number(input.getSampleTime()) - start[index] : Infinity;
        }
        muxer.stop();
        // 部分设备的 TS 提取器可能在中途返回 EOF；允许最后一帧和清单舍入的时间差。
        for (var k = 0; k < 2; k++) {
            if (Math.abs(durations[k] - last[k]) > 500000) throw new Error("媒体轨道时长不完整: " + k);
        }
    } finally {
        for (var j = 0; j < inputs.length; j++) inputs[j].release();
        if (muxer) muxer.release();
    }
}

/**
 * @param {string} master
 * @param {object} originalClient
 * @param {string} destination 本次下载的 .part 文件
 * @param {number} maxBytes
 * @returns {void}
 */
export function assembleYoutubeVideo(master, originalClient, destination, maxBytes) {
    var selected = selectYoutubeTracks(master);
    var urls = [selected.video, selected.audio];
    var paths = [];
    var durations = [];
    var client = originalClient.newBuilder().followRedirects(false).build();
    var remaining = maxBytes || Infinity;
    var buffer = java.lang.reflect.Array.newInstance(java.lang.Byte.TYPE, 65536);
    try {
        for (var i = 0; i < urls.length; i++) {
            var playlist = new java.io.ByteArrayOutputStream();
            copyPart(client, urls[i], playlist, 1024 * 1024, buffer, "playlist");
            var track = parseYoutubeTrack(String(playlist.toString("UTF-8")));
            durations.push(track.durationUs);
            var parts = track.segments;
            var temp = java.io.File.createTempFile("vxbot_", i === 0 ? ".ts" : ".aac", context.getCacheDir());
            paths.push(String(temp.getAbsolutePath()));
            var out = new java.io.BufferedOutputStream(new java.io.FileOutputStream(temp), 65536);
            try {
                for (var j = 0; j < parts.length; j++) {
                    remaining -= copyPart(client, parts[j], out, remaining, buffer, i === 1 ? "aac" : "ts");
                }
            } finally {
                out.close();
            }
        }
        muxTracks(paths, destination, durations);
    } finally {
        for (var k = 0; k < paths.length; k++) files.remove(paths[k]);
    }
}
