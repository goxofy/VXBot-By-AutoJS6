const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const hls = readFileSync(join(__dirname, '../src/modules/youtube_hls.js'), 'utf8').replace(/^export /gm, '');
const video = readFileSync(join(__dirname, '../src/plugins/video_bot.js'), 'utf8')
  .replace(/^import .*;$/gm, '').replace('export default VideoBot;', '');
const cdn = 'https://manifest.googlevideo.com/';
const sample = `#EXTM3U
#EXT-X-MEDIA:URI="${cdn}other",TYPE=AUDIO,GROUP-ID="233"
#EXT-X-MEDIA:URI="${cdn}audio",TYPE=AUDIO,GROUP-ID="234",DEFAULT=YES
#EXT-X-STREAM-INF:CODECS="avc1.42,mp4a.40.2",RESOLUTION=360x640,AUDIO="233"
${cdn}small
#EXT-X-STREAM-INF:CODECS="avc1.4D401F,mp4a.40.2",RESOLUTION=720x1280,AUDIO="234"
${cdn}video
#EXT-X-STREAM-INF:CODECS="avc1.640028,mp4a.40.2",RESOLUTION=1080x1920,AUDIO="234"
${cdn}large`;
const playlist = `#EXTM3U\n#EXTINF:4.1,\n${cdn}one.ts\n#EXT-X-ENDLIST`;
const runtime = vm.createContext({});
vm.runInContext(hls, runtime);

test('YouTube 竖屏清单选 720p 和同一分组的 AAC', () => {
  assert.deepEqual({ ...runtime.selectYoutubeTracks(sample) }, { video: cdn + 'video', audio: cdn + 'audio' });
  const track = runtime.parseYoutubeTrack(playlist);
  assert.deepEqual(Array.from(track.segments), [cdn + 'one.ts']);
  assert.equal(track.durationUs, 4100000);
});

test('拒绝直播、加密、跨域及只包含不支持编码的清单', () => {
  assert.throws(() => runtime.parseYoutubeTrack(playlist.replace('#EXT-X-ENDLIST', '')));
  assert.throws(() => runtime.parseYoutubeTrack(playlist.replace('#EXTINF', '#EXT-X-KEY:METHOD=AES-128\n#EXTINF')));
  assert.throws(() => runtime.parseYoutubeTrack(playlist.replace(cdn, 'https://a.googlevideo.com.example.net/')));
  assert.throws(() => runtime.selectYoutubeTracks(sample.replace(/avc1/g, 'vp09')));
});

/**
 * 执行真实解析回调、下载、文件检查和入队判定。模拟手机文件及媒体 API，不访问网络。
 * @param {string} data
 * @param {{width?:number, audio?:boolean, mux?:boolean}} [options]
 * @returns {{reply:object, scanned:number, disk:Map<string,string>, assembled:number}}
 */
function exercise(data, options = {}) {
  const disk = new Map();
  let scanned = 0, assembled = 0, reply;
  class File {
    /** @param {string} path */
    constructor(path) { this.path = path; }
    /** @returns {boolean} */
    exists() { return disk.has(this.path); }
    /** @returns {number} */
    length() { return disk.get(this.path)?.length || 0; }
    /** @param {File} dest @returns {boolean} */
    renameTo(dest) { disk.set(dest.path, disk.get(this.path)); return disk.delete(this.path); }
  }
  class Metadata {
    static METADATA_KEY_DURATION = 'duration';
    static METADATA_KEY_VIDEO_WIDTH = 'width';
    static METADATA_KEY_HAS_AUDIO = 'audio';
    /** @returns {void} */
    setDataSource() {}
    /** @param {string} key @returns {number|string} */
    extractMetadata(key) { return { duration: 71000, width: options.width ?? 720, audio: options.audio === false ? 'no' : 'yes' }[key]; }
    /** @returns {void} */
    release() {}
  }
  const response = {
    code: () => 200, header: () => 'video/mp4', request: () => ({ url: () => ({ host: () => 'manifest.googlevideo.com' }) }),
    body: () => ({ contentLength: () => data.length, byteStream: () => data }), close: () => {}
  };
  class Builder {
    /** @returns {Builder} */
    connectTimeout() { return this; }
    /** @returns {Builder} */
    readTimeout() { return this; }
    /** @returns {Builder} */
    writeTimeout() { return this; }
    /** @returns {Builder} */
    url() { return this; }
    /** @returns {Builder} */
    header() { return this; }
    /** @returns {object} */
    build() { return { newCall: () => ({ execute: () => response }) }; }
  }
  const io = {
    File, IOException: Error,
    /** @param {string} path @returns {object} */
    RandomAccessFile: function (path) {
      let i = 0;
      return { read: () => disk.get(path).charCodeAt(i++) || -1, close: () => {} };
    },
    /** @returns {object} */
    BufferedInputStream: function () {
      let done = false;
      return { read: () => { if (done) return -1; done = true; return data.length; } };
    },
    /** @param {File} file @returns {File} */
    FileOutputStream: function (file) { return file; },
    /** @param {File} file @returns {object} */
    BufferedOutputStream: function (file) { return { write: () => disk.set(file.path, data), flush: () => {} }; }
  };
  const sandbox = vm.createContext({
    console: { log() {}, error() {}, warn() {} }, threads: { start: fn => fn() }, sleep() {},
    http: { get: () => ({ body: { string: () => JSON.stringify({ data: { video_url: cdn + 'test' } }) } }) },
    files: { ensureDir() {}, exists: p => disk.has(p), remove: p => disk.delete(p), read: p => disk.get(p) },
    android: { media: { MediaMetadataRetriever: Metadata } },
    java: { io, util: { concurrent: {} }, lang: { Byte: {}, reflect: { Array: { newInstance: () => [] } } } },
    importClass() {}, okhttp3: {}, OkHttpClient: { Builder }, Request: { Builder }, TimeUnit: {},
    mediaReferers: () => [''],
    /** @param {string} text @param {object} client @param {string} path @returns {void} */
    assembleYoutubeVideo(text, client, path) {
      assembled++;
      runtime.selectYoutubeTracks(text);
      if (!options.mux) throw new Error('unsupported');
      disk.set(path, '1234ftypisom');
    }
  });
  vm.runInContext(video, sandbox);
  const bot = new sandbox.VideoBot({});
  bot.scanMediaFile = () => { scanned++; };
  bot.handleAsync({ text: '下载 https://youtube.com/shorts/example' }, (_, result) => { reply = result; });
  return { reply, scanned, disk, assembled };
}

test('HTTP 200 且长度匹配的 11719 字节清单、错误页和无视频轨道文件都不能当 MP4 发送', () => {
  for (const data of [sample.padEnd(11719), '<html>error</html>', '1234ftypisom']) {
    const result = exercise(data, { width: 0 });
    assert.equal(result.reply.type, 'text');
    assert.match(result.reply.content, /未发送/);
    assert.equal(result.scanned, 0);
    assert.equal(result.disk.size, 0);
  }
});

test('手机端合成按时间交错写入、每轨归零，提取器提前结束不报成功', () => {
  const written = [];
  let released = 0;
  class Extractor {
    /** @param {string} path @returns {void} */
    setDataSource(path) { this.path = path; this.times = path === 'v' ? [33000, 133000] : [0, 50000, 150000]; }
    /** @returns {number} */
    getTrackCount() { return 1; }
    /** @returns {object} */
    getTrackFormat() { return { getString: () => this.path === 'v' ? 'video/avc' : 'audio/mp4a-latm' }; }
    /** @returns {void} */
    selectTrack() {}
    /** @returns {number} */
    getSampleTime() { return this.times[0]; }
    /** @returns {number} */
    getSampleFlags() { return 1; }
    /** @returns {number} */
    readSampleData() { return 10; }
    /** @returns {boolean} */
    advance() { this.times.shift(); return this.times.length > 0; }
    /** @returns {void} */
    release() { released++; }
  }
  class Muxer {
    static OutputFormat = { MUXER_OUTPUT_MPEG_4: 0 };
    /** @param {object} format @returns {string} */
    addTrack(format) { return format.getString(); }
    /** @returns {void} */
    start() {}
    /** @param {string} track @param {object} buf @param {object} info @returns {void} */
    writeSampleData(track, buf, info) { written.push([track, info.pts]); }
    /** @returns {void} */
    stop() {}
    /** @returns {void} */
    release() { released++; }
  }
  class BufferInfo {
    /** @param {number} offset @param {number} size @param {number} pts @returns {void} */
    set(offset, size, pts) { this.pts = pts; }
  }
  const sandbox = vm.createContext({
    android: { media: { MediaExtractor: Extractor, MediaMuxer: Muxer, MediaCodec: { BufferInfo } } },
    java: { nio: { ByteBuffer: { allocateDirect: () => ({ clear() {} }) } } }
  });
  vm.runInContext(hls, sandbox);
  sandbox.muxTracks(['v', 'a'], 'out', [200000, 200000]);
  assert.deepEqual(written, [['video/avc', 0], ['audio/mp4a-latm', 0], ['audio/mp4a-latm', 50000],
    ['video/avc', 100000], ['audio/mp4a-latm', 150000]]);
  assert.throws(() => sandbox.muxTracks(['v', 'a'], 'out', [71000000, 200000]), /时长不完整/);
  assert.equal(released, 6);
});

test('合成后仍然没有音轨时拒绝入队', () => {
  const result = exercise(sample, { mux: true, audio: false });
  assert.equal(result.assembled, 1);
  assert.equal(result.reply.type, 'text');
  assert.equal(result.scanned, 0);
  assert.equal(result.disk.size, 0);
});

test('合成的双轨文件与普通 MP4 均只扫描一次，后者不进入合成流程', () => {
  for (const data of [sample, '1234ftypisom']) {
    const result = exercise(data, { mux: true });
    assert.equal(result.assembled, data === sample ? 1 : 0);
    assert.equal(result.reply.type, 'video');
    assert.equal(result.scanned, 1);
    assert.equal(result.disk.get(result.reply.path), '1234ftypisom');
    assert.equal(result.disk.size, 1);
  }
});
