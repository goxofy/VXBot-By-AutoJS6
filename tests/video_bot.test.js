const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");

const refererSource = readFileSync(join(__dirname, "../src/modules/media_referer.js"), "utf8")
  .replace(/^export /gm, "") + "\nglobalThis.mediaReferers = mediaReferers; globalThis.mediaReferer = mediaReferer;";
const videoSource = readFileSync(join(__dirname, "../src/plugins/video_bot.js"), "utf8");

/** @param {string} value @returns {object} */
function fakeJavaUrl(value) {
  const parsed = new URL(String(value));
  return {
    getProtocol: () => parsed.protocol.slice(0, -1),
    getHost: () => parsed.hostname,
    getPort: () => parsed.port ? Number(parsed.port) : -1,
    getAuthority: () => parsed.host
  };
}

/** @returns {{mediaReferer: Function, mediaReferers: Function}} */
function loadMediaReferer() {
  const sandbox = {
    java: { net: { URL: fakeJavaUrl } },
    URL,
    globalThis: {}
  };
  vm.createContext(sandbox);
  vm.runInContext(refererSource, sandbox, { filename: "src/modules/media_referer.js" });
  return sandbox.globalThis;
}

for (const [site, share, fallback] of [
  ["抖音跨 CDN", "下载 https://v.douyin.com/abc123", "https://www.douyin.com/"],
  ["X", "下载 https://x.com/user/status/1", "https://x.com/"],
  ["普通来源不泄露路径和查询参数", "下载 https://example.test/watch/123?token=secret", "https://example.test/"],
  ["无分享页", "", "https://cdn.example.test/"]
]) {
  test(`${site}：首次不带 Referer，拒绝后回退到对应站点`, () => {
    const { mediaReferers } = loadMediaReferer();
    const refs = mediaReferers("https://cdn.example.test/video.mp4", share);
    assert.deepEqual(Array.from(refs.slice(0, 2)), ["", fallback]);
  });
}

test("抖音返回 403 时有多个合法 Referer 可依次重试", () => {
  const { mediaReferers } = loadMediaReferer();
  assert.deepEqual(
    Array.from(mediaReferers("https://v5-se-sjy-daily-cold.douyinvod.com/video.mp4", "下载 https://v.douyin.com/abc123").slice(0, 4)),
    ["", "https://www.douyin.com/", "https://v.douyin.com/", "https://www.iesdouyin.com/"]
  );
});

test("显式 Referer 只使用配置值，不自动切换来源", () => {
  const { mediaReferers } = loadMediaReferer();
  assert.deepEqual(Array.from(mediaReferers("https://cdn.example.test/video.mp4", "https://x.com/1", "https://custom.example/")), ["", "https://custom.example/"]);
});

test("无效媒体地址不伪造 Referer", () => {
  const { mediaReferer } = loadMediaReferer();
  assert.throws(() => mediaReferer("not-a-url", "没有链接"), /无效的媒体下载地址/);
});

test("视频下载实现使用 64KB 缓冲、Referer 和 Range 续传", () => {
  assert.match(videoSource, /var bufferSize = 64 \* 1024;/);
  assert.match(videoSource, /\.header\("Referer", referer\)/);
  assert.match(videoSource, /\.header\("User-Agent", userAgent\)/);
  assert.match(videoSource, /\.header\("Range", "bytes=" \+ resumeBytes \+ "-"\)/);
  assert.match(videoSource, /\.header\("Accept-Encoding", "identity"\)/);
  assert.match(videoSource, /var maxAttempts = 4;/);
  assert.match(videoSource, /new java\.io\.FileOutputStream\(tempFile, append\)/);
  assert.match(videoSource, /downloadVideoWithRetry\(realUrl, savePath, content\)/);
});

test("续传只接受匹配的 206 Content-Range，避免拼接损坏文件", () => {
  assert.match(videoSource, /parseContentRange\(contentRange\)/);
  assert.match(videoSource, /range\.start !== resumeBytes/);
  assert.match(videoSource, /expectedLength !== range\.end - range\.start \+ 1/);
  assert.match(videoSource, /if \(!success && discardPartial\)/);
});
