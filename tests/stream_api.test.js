const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");

const script = readFileSync(join(__dirname, "../plugin_api_demo/stream_api.js"), "utf8");
const SOURCE_A = "http://localhost:34567/json/zaihuapd?limit=1";
const SOURCE_B = "http://localhost:34567/json/ce_observe?limit=1";
const MULTI_SOURCE_ENV = { TG_SOURCE_URLS: JSON.stringify([SOURCE_A, SOURCE_B]) };

/** @typedef {EventEmitter & { statusCode: number, resume: () => void }} UpstreamResponse */
/** @typedef {{ id: number, type: string, text: string, mediaUrl?: string, target?: unknown }} QueuedMessage */
/** @typedef {{ cursor: number, messages: QueuedMessage[] }} PullPayload */
/** @typedef {EventEmitter & { url: string, method: string, socket: { remoteAddress: string }, destroy: () => void }} IncomingRequest */
/** @typedef {{ statusCode: number, body: string, writeHead: (status: number, headers?: Record<string, string>) => ServerResponse, end: (body: string) => ServerResponse }} ServerResponse */
/** @typedef {(req: IncomingRequest, res: ServerResponse) => void} RequestHandler */
/** @typedef {{ callback: () => void, milliseconds: number }} Timer */

class StartupExit extends Error {
  /** @param {number} code */
  constructor(code) {
    super("startup exit " + code);
    this.code = code;
  }
}

// 请求和计时器均由测试控制，不启动子进程、不访问真实频道、不占用端口。
class PendingRequest extends EventEmitter {
  /**
   * @param {string} url
   * @param {(response: UpstreamResponse) => void} onResponse
   */
  constructor(url, onResponse) {
    super();
    this.url = url;
    this.onResponse = onResponse;
    this.settled = false;
    this.timeoutMs = 0;
    /** @type {(() => void) | null} */
    this.onTimeout = null;
  }

  /**
   * @param {number} milliseconds
   * @param {() => void} callback
   * @returns {PendingRequest}
   */
  setTimeout(milliseconds, callback) {
    this.timeoutMs = milliseconds;
    this.onTimeout = callback;
    return this;
  }

  /**
   * @param {Error} error
   * @returns {PendingRequest}
   */
  destroy(error) {
    this.settled = true;
    this.emit("error", error);
    return this;
  }

  /**
   * @param {unknown} payload
   * @param {number} [statusCode]
   * @returns {void}
   */
  respond(payload, statusCode = 200) {
    assert.equal(this.settled, false, "请求不应重复响应");
    this.settled = true;
    const response = Object.assign(new EventEmitter(), {
      statusCode,
      /** @returns {void} */
      resume() {}
    });
    this.onResponse(response);
    response.emit("data", JSON.stringify(payload));
    response.emit("end");
  }
}

/** @returns {ServerResponse} */
function createResponse() {
  return {
    statusCode: 0,
    body: "",
    /**
     * @param {number} status
     * @returns {ServerResponse}
     */
    writeHead(status) {
      this.statusCode = status;
      return this;
    },
    /**
     * @param {string} body
     * @returns {ServerResponse}
     */
    end(body) {
      this.body = body;
      return this;
    }
  };
}

/** @returns {Promise<void>} */
async function flushMicrotasks() {
  await new Promise((resolve) => setImmediate(resolve));
}

/**
 * @typedef {object} DemoRuntime
 * @property {PendingRequest[]} requests
 * @property {(string | number)[]} ports
 * @property {string[]} errors
 * @property {number | null} exitCode
 * @property {(url: string) => PendingRequest} latestRequest
 * @property {() => Promise<void>} advancePolls
 * @property {(path: string, method?: string, body?: unknown) => ServerResponse} request
 * @property {() => { lastId: number, messages: QueuedMessage[] }} snapshot
 */

/**
 * @param {Record<string, string>} [env]
 * @returns {DemoRuntime}
 */
function startDemo(env = {}) {
  /** @type {PendingRequest[]} */
  const requests = [];
  /** @type {(string | number)[]} */
  const ports = [];
  /** @type {string[]} */
  const errors = [];
  /** @type {Map<number, Timer>} */
  const timers = new Map();
  /** @type {RequestHandler | null} */
  let handler = null;
  let nextTimer = 0;
  /** @type {number | null} */
  let exitCode = null;

  /**
   * @param {string} url
   * @param {unknown} options
   * @param {(response: UpstreamResponse) => void} onResponse
   * @returns {PendingRequest}
   */
  function get(url, options, onResponse) {
    const request = new PendingRequest(url, onResponse);
    requests.push(request);
    return request;
  }

  const http = {
    get,
    /**
     * @param {RequestHandler} listener
     * @returns {{ listen: (port: string | number, callback: () => void) => void }}
     */
    createServer(listener) {
      handler = listener;
      return {
        /**
         * @param {string | number} port
         * @param {() => void} callback
         * @returns {void}
         */
        listen(port, callback) {
          ports.push(port);
          callback();
        }
      };
    }
  };

  /**
   * @param {() => void} callback
   * @param {number} milliseconds
   * @returns {number}
   */
  function setFakeTimeout(callback, milliseconds) {
    const id = ++nextTimer;
    timers.set(id, { callback, milliseconds });
    return id;
  }

  const context = vm.createContext({
    /**
     * @param {string} name
     * @returns {unknown}
     */
    require(name) {
      if (name === "http") return http;
      if (name === "https") return { get };
      if (name === "url") return require("node:url");
      throw new Error("unexpected require: " + name);
    },
    process: {
      env: { ...env },
      /**
       * @param {number} code
       * @returns {never}
       */
      exit(code) { throw new StartupExit(code); }
    },
    console: {
      /** @returns {void} */
      log() {},
      /**
       * @param {...unknown} args
       * @returns {void}
       */
      error(...args) { errors.push(args.join(" ")); }
    },
    setTimeout: setFakeTimeout,
    setInterval: setFakeTimeout,
    /**
     * @param {number} id
     * @returns {void}
     */
    clearTimeout(id) { timers.delete(id); }
  });

  try { vm.runInContext(script, context, { filename: "stream_api.js" }); }
  catch (error) {
    if (!(error instanceof StartupExit)) throw error;
    exitCode = error.code;
  }

  return {
    requests,
    ports,
    errors,
    exitCode,
    /**
     * @param {string} url
     * @returns {PendingRequest}
     */
    latestRequest(url) {
      const request = requests.filter((item) => item.url === url).at(-1);
      assert.ok(request, "应已请求源 " + url);
      return request;
    },
    /** @returns {Promise<void>} */
    async advancePolls() {
      const pollMs = (parseInt(env.TG_POLL_SECONDS || "5", 10) || 5) * 1000;
      for (const [id, timer] of Array.from(timers.entries())) {
        if (timer.milliseconds !== pollMs) continue;
        timers.delete(id);
        timer.callback();
      }
      await flushMicrotasks();
    },
    /**
     * @param {string} path
     * @param {string} [method]
     * @param {unknown} [body]
     * @returns {ServerResponse}
     */
    request(path, method = "GET", body) {
      assert.ok(handler, "服务应已启动");
      const req = Object.assign(new EventEmitter(), {
        url: path,
        method,
        socket: { remoteAddress: "127.0.0.1" },
        /** @returns {void} */
        destroy() {}
      });
      const response = createResponse();
      handler(req, response);
      if (body !== undefined) req.emit("data", JSON.stringify(body));
      req.emit("end");
      return response;
    },
    /** @returns {{ lastId: number, messages: QueuedMessage[] }} */
    snapshot() {
      return JSON.parse(vm.runInContext("JSON.stringify({ lastId, messages })", context));
    }
  };
}

/**
 * @param {number} id
 * @param {string} title
 * @param {string} [text]
 * @returns {{ chats: { title: string }[], messages: { id: number, message: string }[] }}
 */
function channelPayload(id, title, text = "正文") {
  return { chats: [{ title }], messages: [{ id, message: text }] };
}

/**
 * @param {ServerResponse} response
 * @returns {PullPayload}
 */
function pullPayload(response) {
  assert.equal(response.statusCode, 200);
  return JSON.parse(response.body);
}

test("无源配置时保留默认频道和端口", () => {
  const demo = startDemo();
  assert.deepEqual(demo.requests.map((request) => request.url), [SOURCE_A]);
  assert.deepEqual(demo.ports, [8093]);
  assert.equal(demo.exitCode, null);
});

test("旧单源配置、端口和显示名仍然有效", async () => {
  const demo = startDemo({ TG_SOURCE_URL: SOURCE_B, PORT: "8092", TG_CHANNEL_NAME: "自定义频道" });
  assert.deepEqual(demo.requests.map((request) => request.url), [SOURCE_B]);
  assert.deepEqual(demo.ports, ["8092"]);
  demo.latestRequest(SOURCE_B).respond(channelPayload(1, "原频道"));
  await flushMicrotasks();
  assert.equal(demo.snapshot().messages[0].text, "【自定义频道】\n正文");
});

test("多源优先于单源，规范化并去除重复 URL，仍只监听一次", () => {
  const demo = startDemo({
    TG_SOURCE_URL: "not a URL",
    TG_SOURCE_URLS: JSON.stringify([" " + SOURCE_A + " ", SOURCE_A, SOURCE_B])
  });
  assert.deepEqual(demo.requests.map((request) => request.url), [SOURCE_A, SOURCE_B]);
  assert.deepEqual(demo.ports, [8093]);
});

test("配置允许 HTTPS 源", () => {
  const source = "https://example.com/json/channel?limit=1";
  const demo = startDemo({ TG_SOURCE_URLS: JSON.stringify([source]) });
  assert.deepEqual(demo.requests.map((request) => request.url), [source]);
});

test("非法源配置在监听前明确报错退出，不回退默认频道", () => {
  const values = ["", "bad JSON", "null", "{}", "[]", '[""]', '["  "]', "[123]", '["invalid"]', '["ftp://example.com/json/a"]', JSON.stringify([SOURCE_A, "invalid"])];
  for (const value of values) {
    const demo = startDemo({ TG_SOURCE_URLS: value });
    assert.equal(demo.exitCode, 1, value);
    assert.deepEqual(demo.ports, [], value);
    assert.deepEqual(demo.requests, [], value);
    assert.match(demo.errors.join("\n"), /配置错误/, value);
  }
  assert.equal(startDemo({ TG_SOURCE_URL: "invalid" }).exitCode, 1);
});

test("TG=0 忽略未使用的源配置，仍支持 /push 和 /pull", () => {
  const demo = startDemo({ TG: "0", TG_SOURCE_URLS: "invalid" });
  assert.equal(demo.exitCode, null);
  assert.deepEqual(demo.requests, []);
  assert.deepEqual(demo.ports, [8093]);
  demo.request("/push", "POST", { text: "手动一", target: { sessionName: "测试群" } });
  demo.request("/push", "POST", { text: "手动二" });
  const payload = pullPayload(demo.request("/pull?after=1"));
  assert.equal(payload.cursor, 2);
  assert.equal(payload.messages[0].text, "手动二");
  assert.deepEqual(demo.snapshot().messages[0].target, { sessionName: "测试群" });
});

test("跨源相同消息 ID 和较小消息 ID 都能进入统一队列", async () => {
  const demo = startDemo(MULTI_SOURCE_ENV);
  demo.latestRequest(SOURCE_A).respond(channelPayload(100, "频道甲"));
  await flushMicrotasks();
  demo.latestRequest(SOURCE_B).respond(channelPayload(100, "频道乙"));
  await flushMicrotasks();
  assert.deepEqual(demo.snapshot().messages, [
    { id: 1, type: "text", text: "【频道甲】\n正文" },
    { id: 2, type: "text", text: "【频道乙】\n正文" }
  ]);
  assert.deepEqual(pullPayload(demo.request("/pull?after=1")), {
    cursor: 2,
    messages: [{ id: 2, type: "text", text: "【频道乙】\n正文" }]
  });

  await demo.advancePolls();
  demo.latestRequest(SOURCE_A).respond(channelPayload(500, "频道甲"));
  await flushMicrotasks();
  demo.latestRequest(SOURCE_B).respond(channelPayload(101, "频道乙"));
  await flushMicrotasks();
  assert.deepEqual(demo.snapshot().messages.map((message) => message.id), [1, 2, 3, 4]);
  assert.equal(demo.snapshot().messages[3].text, "【频道乙】\n正文");
});

test("各源重复和旧消息不重发，其他源仍可推进游标", async () => {
  const demo = startDemo(MULTI_SOURCE_ENV);
  demo.latestRequest(SOURCE_A).respond(channelPayload(100, "甲"));
  demo.latestRequest(SOURCE_B).respond(channelPayload(10, "乙"));
  await flushMicrotasks();
  await demo.advancePolls();
  demo.latestRequest(SOURCE_A).respond({ messages: [{ id: 99, message: "旧" }, { id: 100, message: "重复" }] });
  demo.latestRequest(SOURCE_B).respond(channelPayload(11, "乙", "新消息"));
  await flushMicrotasks();
  assert.equal(demo.snapshot().lastId, 3);
  assert.equal(demo.snapshot().messages[2].text, "【乙】\n新消息");
});

test("跳过历史按各源首次成功读取分别锚定", async () => {
  const demo = startDemo({ ...MULTI_SOURCE_ENV, TG_SKIP_HISTORY: "1" });
  demo.latestRequest(SOURCE_A).respond(channelPayload(100, "甲"));
  demo.latestRequest(SOURCE_B).respond({}, 503);
  await flushMicrotasks();
  assert.equal(demo.snapshot().lastId, 0);
  await demo.advancePolls();
  demo.latestRequest(SOURCE_A).respond(channelPayload(101, "甲"));
  demo.latestRequest(SOURCE_B).respond(channelPayload(10, "乙"));
  await flushMicrotasks();
  assert.equal(demo.snapshot().lastId, 1);
  await demo.advancePolls();
  demo.latestRequest(SOURCE_A).respond(channelPayload(101, "甲"));
  demo.latestRequest(SOURCE_B).respond(channelPayload(11, "乙"));
  await flushMicrotasks();
  assert.equal(demo.snapshot().lastId, 2);
  assert.equal(demo.snapshot().messages[1].text, "【乙】\n正文");
});

test("源失败可重试，未完成的请求不阻塞另一个源", async () => {
  const demo = startDemo(MULTI_SOURCE_ENV);
  const stalled = demo.latestRequest(SOURCE_A);
  assert.equal(stalled.timeoutMs, 20000);
  demo.latestRequest(SOURCE_B).respond(channelPayload(1, "乙"));
  await flushMicrotasks();
  await demo.advancePolls();
  assert.equal(demo.requests.filter((request) => request.url === SOURCE_A).length, 1);
  demo.latestRequest(SOURCE_B).respond(channelPayload(2, "乙"));
  await flushMicrotasks();
  assert.equal(demo.snapshot().lastId, 2);

  assert.ok(stalled.onTimeout);
  stalled.onTimeout();
  await flushMicrotasks();
  assert.match(demo.errors.join("\n"), /\[tg\]\[zaihuapd\].*request timeout/);
  await demo.advancePolls();
  demo.latestRequest(SOURCE_A).respond(channelPayload(1, "甲"));
  await flushMicrotasks();
  assert.equal(demo.snapshot().lastId, 3);
});

test("无效上游数据只影响当前源，随后仍可恢复", async () => {
  const demo = startDemo(MULTI_SOURCE_ENV);
  demo.latestRequest(SOURCE_A).respond(null);
  demo.latestRequest(SOURCE_B).respond(channelPayload(1, "乙"));
  await flushMicrotasks();
  assert.equal(demo.snapshot().lastId, 1);
  assert.match(demo.errors.join("\n"), /\[tg\]\[zaihuapd\].*轮询失败/);
  await demo.advancePolls();
  demo.latestRequest(SOURCE_A).respond(channelPayload(1, "甲"));
  await flushMicrotasks();
  assert.equal(demo.snapshot().lastId, 2);
});

test("不同源的文字、图片、视频保留手机消费契约", async () => {
  const demo = startDemo(MULTI_SOURCE_ENV);
  demo.latestRequest(SOURCE_A).respond({
    chats: [{ title: "甲" }],
    messages: [{ id: 1, message: "<b>说明</b>", media: [
      { type: "photo", url: "http://example.com/a.jpg" },
      { type: "video", url: "http://example.com/a.mp4" }
    ] }]
  });
  demo.latestRequest(SOURCE_B).respond(channelPayload(1, "乙"));
  await flushMicrotasks();
  assert.deepEqual(demo.snapshot().messages, [
    { id: 1, type: "image", text: "【甲】\n说明", mediaUrl: "http://example.com/a.jpg" },
    { id: 2, type: "video", text: "", mediaUrl: "http://example.com/a.mp4" },
    { id: 3, type: "text", text: "【乙】\n正文" }
  ]);
});

test("没有频道标题时分别回退到源 slug，显式显示名覆盖全部源", async () => {
  for (const name of ["", "统一显示名"]) {
    const demo = startDemo({ ...MULTI_SOURCE_ENV, TG_CHANNEL_NAME: name });
    demo.latestRequest(SOURCE_A).respond({ messages: [{ id: 1, message: "甲正文" }] });
    demo.latestRequest(SOURCE_B).respond({ messages: [{ id: 1, message: "乙正文" }] });
    await flushMicrotasks();
    assert.equal(demo.snapshot().messages[0].text, "【" + (name || "zaihuapd") + "】\n甲正文");
    assert.equal(demo.snapshot().messages[1].text, "【" + (name || "ce_observe") + "】\n乙正文");
  }
});

test("多源 /pull 保留首次订阅、旧游标回落和长轮询唤醒", async () => {
  const demo = startDemo(MULTI_SOURCE_ENV);
  demo.latestRequest(SOURCE_A).respond(channelPayload(1, "甲"));
  await flushMicrotasks();
  assert.deepEqual(pullPayload(demo.request("/pull?after=0")), { cursor: 1, messages: [] });
  assert.deepEqual(pullPayload(demo.request("/pull?after=99")), { cursor: 1, messages: [] });
  const held = demo.request("/pull?after=1&timeout=25");
  assert.equal(held.body, "");
  demo.latestRequest(SOURCE_B).respond(channelPayload(1, "乙"));
  await flushMicrotasks();
  assert.deepEqual(pullPayload(held), {
    cursor: 2,
    messages: [{ id: 2, type: "text", text: "【乙】\n正文" }]
  });
});
