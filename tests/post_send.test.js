const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");

const vchatSource = readFileSync(join(__dirname, "../src/modules/vchat.js"), "utf8")
  .replace("export default {", "globalThis.vchat = {");
const botSource = readFileSync(join(__dirname, "../src/bot.js"), "utf8")
  .replace("import vchat from './modules/vchat.js';", "")
  .replace("export { Bot };", "globalThis.Bot = Bot;");

/** @typedef {typeof import('../src/modules/vchat.js').default} Vchat */
/** @typedef {InstanceType<typeof import('../src/bot.js').Bot>} BotInstance */
/** @typedef {{now: number}} Clock */
/** @typedef {{vchat: Vchat, Bot: typeof import('../src/bot.js').Bot, clock: Clock, sleeps: number[], logs: string[]}} Runtime */
/** @typedef {Array<object> & {selfBoundaryKey?: string}} MessageBatch */

/**
 * 执行真实源码，只替换模块外壳与 AutoJS 环境，不启动线程、不访问手机或网络。
 * @param {Record<string, unknown>} [globals]
 * @returns {Runtime}
 */
function createRuntime(globals = {}) {
  const clock = { now: 0 };
  const sleeps = [];
  const logs = [];
  class FakeDate extends Date {
    /** @returns {FakeDate} */
    constructor() { super(clock.now); }
    /** @returns {number} */
    static now() { return clock.now; }
  }
  const sandbox = {
    Date: FakeDate,
    console: {
      /** @param {...unknown} args @returns {void} */
      log(...args) { logs.push(args.join(" ")); },
      /** @param {...unknown} args @returns {void} */
      warn(...args) { logs.push(args.join(" ")); },
      /** @param {...unknown} args @returns {void} */
      error(...args) { logs.push(args.join(" ")); }
    },
    /** @param {number} ms @returns {void} */
    sleep(ms) { sleeps.push(ms); clock.now += ms; },
    /** @param {number} min @returns {number} */
    random(min) { return min; },
    /** @returns {string} */
    currentPackage() { return "com.tencent.mm"; },
    /** @returns {never} */
    back() { throw new Error("Unexpected back()"); },
    device: {
      width: 1080,
      height: 2400,
      /** @returns {void} */
      cancelKeepingAwake() {}
    },
    ...globals
  };
  vm.createContext(sandbox);
  vm.runInContext(vchatSource, sandbox, { filename: "src/modules/vchat.js" });
  vm.runInContext(botSource, sandbox, { filename: "src/bot.js" });
  return { vchat: sandbox.vchat, Bot: sandbox.Bot, clock, sleeps, logs };
}

/** @param {Runtime} runtime @returns {BotInstance} */
function createBot(runtime) {
  const bot = new runtime.Bot();
  bot.asyncMode = true;
  bot.queueLock = {
    /** @returns {void} */
    lock() {},
    /** @returns {void} */
    unlock() {}
  };
  runtime.vchat.isChat = () => true;
  runtime.vchat.isGroupChat = () => false;
  return bot;
}

/** @param {string} [boundary] @returns {MessageBatch} */
function emptyBatch(boundary = "") {
  const batch = [];
  if (boundary) batch.selfBoundaryKey = boundary;
  return batch;
}

/** @returns {MessageBatch} */
function incomingBatch() {
  const batch = [{ sender: "Alice", text: "hello", rect: { top: 10, bottom: 40 } }];
  batch.selfBoundaryKey = "new-self";
  return batch;
}

test("发送后已读到自己消息边界：不空转，仍推进去重 generation", () => {
  const runtime = createRuntime();
  const bot = createBot(runtime);
  let reads = 0;
  runtime.vchat.getRecentMessages = () => { reads++; return emptyBatch("new-self"); };
  bot.markSessionSendSucceeded("Alice", "text");
  bot.readAndDispatch("Alice", false, true);
  const state = bot.getSessionDedupeState("Alice");
  assert.equal(reads, 1);
  assert.equal(runtime.clock.now, 0);
  assert.equal(state.generation, 1);
  assert.equal(state.pendingSend, false);
  assert.equal(state.lastBoundaryKey, "new-self");
});

test("发送后列表尚未加载：保留重试，之后读到边界才停止", () => {
  const runtime = createRuntime();
  const bot = createBot(runtime);
  let reads = 0;
  runtime.vchat.getRecentMessages = () => ++reads < 3 ? [] : emptyBatch("new-self");
  bot.readAndDispatch("Alice", false, true);
  assert.equal(reads, 3);
  assert.deepEqual(runtime.sleeps, [500, 500]);
});

test("普通进聊天仍保留五次读取，但最后一次不再无效睡眠", () => {
  const runtime = createRuntime();
  const bot = createBot(runtime);
  let reads = 0;
  runtime.vchat.getRecentMessages = () => { reads++; return emptyBatch("old-self"); };
  bot.readAndDispatch("Alice", false);
  assert.equal(reads, 5);
  assert.deepEqual(runtime.sleeps, [500, 500, 500, 500]);
});

test("发送后始终读不到有效列表：不误判为已加载", () => {
  const runtime = createRuntime();
  const bot = createBot(runtime);
  let reads = 0;
  runtime.vchat.getRecentMessages = () => { reads++; return []; };
  bot.readAndDispatch("Alice", false, true);
  assert.equal(reads, 5);
  assert.equal(runtime.clock.now, 2000);
});

test("发送后仍派发新消息，异步回调仍加入发送队列", () => {
  const runtime = createRuntime();
  const bot = createBot(runtime);
  runtime.vchat.getRecentMessages = incomingBatch;
  let handled = 0;
  bot.plugins = [{
    name: "test",
    /** @param {object} ctx @param {Function} callback @returns {boolean} */
    handleAsync(ctx, callback) {
      handled++;
      assert.equal(ctx.text, "hello");
      assert.equal(ctx.sessionName, "Alice");
      callback(ctx, "reply");
      return true;
    }
  }];
  bot.readAndDispatch("Alice", false, true);
  assert.equal(handled, 1);
  assert.equal(bot.sendQueue.length, 1);
  assert.equal(bot.sendQueue[0].reply, "reply");
  assert.equal(runtime.clock.now, 0);
});

test("普通读取遇到空结果后仍能收到新消息", () => {
  const runtime = createRuntime();
  const bot = createBot(runtime);
  let reads = 0;
  let handled = 0;
  runtime.vchat.getRecentMessages = () => ++reads === 1 ? emptyBatch("old-self") : incomingBatch();
  bot.plugins = [{ name: "test", handleAsync: () => { handled++; return true; } }];
  bot.readAndDispatch("Alice", false);
  assert.equal(reads, 2);
  assert.equal(handled, 1);
  assert.equal(runtime.clock.now, 500);
});

for (const keyboard of [false, true]) {
  test(`群聊回复后经过${keyboard ? "键盘和" : ""}搜索结果页回到首页`, () => {
    let backs = 0;
    const searchStep = keyboard ? 2 : 1;
    const runtime = createRuntime({
      /** @returns {void} */
      back() { backs++; },
      /** @param {string} name @returns {object} */
      className(name) {
        assert.equal(name, "EditText");
        return { findOnce: () => ({ text: () => "测试群", bounds: () => ({ top: 100 }) }) };
      }
    });
    runtime.vchat.getCurrentTab = () => backs > searchStep ? 0 : -1;
    const bot = createBot(runtime);
    runtime.vchat.isChat = () => backs < searchStep;
    runtime.vchat.openApp = () => true;
    runtime.vchat.openUserSession = () => true;
    runtime.vchat.getTitle = () => "测试群(12)";
    runtime.vchat.getRecentMessages = () => emptyBatch("new-self");
    runtime.vchat.sendAtText = () => true;
    bot.sendQueue.push({ sessionName: "测试群(12)", user: "Alice", isPrivate: false, reply: "hello" });
    bot.processSendQueue();
    assert.equal(backs, searchStep + 1);
    assert.ok(runtime.clock.now <= (keyboard ? 1400 : 900));
    assert.equal(bot.uiLock, false);
    assert.ok(runtime.logs.some(line => line.includes("sent=true, home=true")));
  });
}

test("微信搜索结果页输入框缺失时，用 FTS 页面确认；经过动画不盲退", () => {
  let backs = 0;
  const runtime = createRuntime({
    back: () => { backs++; },
    className: () => ({ findOnce: () => null }),
    currentActivity: () => runtime.clock.now < 400 ? "" : "com.tencent.mm.plugin.fts.ui.FTSMainUI"
  });
  runtime.vchat.getCurrentTab = () => backs === 2 ? 0 : -1;
  runtime.vchat.isChat = () => backs === 0;
  assert.equal(runtime.vchat.finish(true, "测试群"), true);
  assert.equal(backs, 2);
  assert.equal(runtime.clock.now, 500);
});

test("其他搜索词或非搜索输入框不能触发返回", () => {
  for (const [query, top] of [["其他群", 100], ["测试群", 1800]]) {
    let backs = 0;
    const runtime = createRuntime({
      back: () => { backs++; },
      className: () => ({ findOnce: () => ({ text: () => query, bounds: () => ({ top }) }) })
    });
    runtime.vchat.getCurrentTab = () => -1;
    runtime.vchat.isChat = () => false;
    assert.equal(runtime.vchat.finish(true, "测试群"), false);
    assert.equal(backs, 0);
  }
});

test("识别底栏只查询一次，其他层级的同名节点不能改变选择", () => {
  let scans = 0;
  const nodes = ["我", "发现", "通讯录", "微信", "我"].map((label, i) => ({
    text: () => label, depth: () => i === 0 ? 13 : 17, selected: () => i === 0 || i === 3
  }));
  const runtime = createRuntime({
    className: () => ({
      /** @param {RegExp} pattern @returns {object} */
      textMatches(pattern) {
        assert.ok(nodes.every(node => pattern.test(node.text())));
        return { find: () => { scans++; return { size: () => nodes.length, get: i => nodes[i] }; } };
      }
    })
  });
  assert.equal(runtime.vchat.backToHome(), true);
  assert.equal(scans, 1);
  assert.equal(runtime.clock.now, 0);
});

test("快退已在首页：零等待且不按返回", () => {
  const runtime = createRuntime();
  runtime.vchat.getCurrentTab = () => 0;
  assert.equal(runtime.vchat.backToHomeFast(), true);
  assert.equal(runtime.clock.now, 0);
});

for (const delay of [100, 300, 1500]) {
  test("首页延迟 " + delay + "ms 出现时只按一次返回", () => {
    let backs = 0;
    const runtime = createRuntime({ back: () => { backs++; } });
    runtime.vchat.getCurrentTab = () => runtime.clock.now >= delay ? 0 : -1;
    runtime.vchat.isChat = () => backs === 0;
    assert.equal(runtime.vchat.backToHomeFast(), true);
    assert.equal(backs, 1);
    assert.equal(runtime.clock.now, delay);
  });
}

test("导航超时且页面未知：停止，不连续 back", () => {
  let backs = 0;
  const runtime = createRuntime({ back: () => { backs++; } });
  runtime.vchat.getCurrentTab = () => -1;
  runtime.vchat.isChat = () => backs === 0;
  assert.equal(runtime.vchat.backToHomeFast(), false);
  assert.equal(backs, 1);
  assert.equal(runtime.clock.now, 2000);
});

test("快退入口页面未知：不盲目操作", () => {
  const runtime = createRuntime();
  runtime.vchat.getCurrentTab = () => -1;
  runtime.vchat.isChat = () => false;
  assert.equal(runtime.vchat.backToHomeFast(), false);
  assert.equal(runtime.clock.now, 0);
});

test("回到其他 Tab 时只切微信 Tab，不按返回", () => {
  const runtime = createRuntime();
  let switched = 0;
  runtime.vchat.getCurrentTab = () => runtime.clock.now >= 200 ? 0 : 2;
  runtime.vchat.setCurrentTab = index => { assert.equal(index, 0); switched++; return true; };
  assert.equal(runtime.vchat.backToHomeFast(), true);
  assert.equal(switched, 1);
  assert.equal(runtime.clock.now, 200);
});

test("切 Tab 失败时安全停止", () => {
  const runtime = createRuntime();
  runtime.vchat.getCurrentTab = () => 1;
  runtime.vchat.setCurrentTab = () => false;
  assert.equal(runtime.vchat.backToHomeFast(), false);
  assert.equal(runtime.clock.now, 0);
});

test("离开微信后停止导航", () => {
  let backs = 0;
  const runtime = createRuntime({
    back: () => { backs++; },
    currentPackage: () => backs ? "launcher" : "com.tencent.mm"
  });
  runtime.vchat.getCurrentTab = () => -1;
  runtime.vchat.isChat = () => true;
  assert.equal(runtime.vchat.backToHomeFast(), false);
  assert.equal(backs, 1);
  assert.equal(runtime.clock.now, 100);
});

test("键盘先被收起：确认仍在聊天后允许第二次返回", () => {
  let backs = 0;
  const runtime = createRuntime({ back: () => { backs++; } });
  runtime.vchat.getCurrentTab = () => backs >= 2 ? 0 : -1;
  runtime.vchat.isChat = () => true;
  assert.equal(runtime.vchat.backToHomeFast(), true);
  assert.equal(backs, 2);
  assert.equal(runtime.clock.now, 600);
});

test("快速返回最多三步，异常卡住时不无限尝试", () => {
  let backs = 0;
  const runtime = createRuntime({ back: () => { backs++; } });
  runtime.vchat.getCurrentTab = () => -1;
  runtime.vchat.isChat = () => true;
  assert.equal(runtime.vchat.backToHomeFast(), false);
  assert.equal(backs, 3);
  assert.equal(runtime.clock.now, 3000);
});

test("最后一步返回后仍确认首页，不误报失败", () => {
  let backs = 0;
  const runtime = createRuntime({ back: () => { backs++; } });
  runtime.vchat.getCurrentTab = () => backs === 3 ? 0 : -1;
  runtime.vchat.isChat = () => true;
  assert.equal(runtime.vchat.backToHomeFast(), true);
  assert.equal(backs, 3);
  assert.equal(runtime.clock.now, 1100);
});

test("页面识别抛异常时停止，不退回盲目导航", () => {
  const runtime = createRuntime();
  runtime.vchat.getCurrentTab = () => { throw new Error("stale node"); };
  assert.equal(runtime.vchat.backToHomeFast(), false);
  assert.equal(runtime.clock.now, 0);
  assert.ok(runtime.logs.some(line => line.includes("stale node")));
});

test("默认 finish 仍使用原导航，只有显式 fast 才快退", () => {
  const runtime = createRuntime();
  let normal = 0;
  let fast = 0;
  runtime.vchat.backToHome = () => { normal++; return true; };
  runtime.vchat.backToHomeFast = () => { fast++; return true; };
  assert.equal(runtime.vchat.finish(), true);
  assert.equal(runtime.vchat.finish(true), true);
  assert.equal(normal, 1);
  assert.equal(fast, 1);
});

/**
 * 最后一个节点为自己消息，读取时不触发媒体和卡片逻辑。
 * @returns {object}
 */
function selfMessageList() {
  const item = {
    /** @returns {object} */
    findOne() {
      return {
        /** @returns {string} */
        desc() { return "Me头像"; },
        /** @returns {{left: number}} */
        bounds() { return { left: 900 }; }
      };
    },
    /** @returns {number} */
    hashCode() { return 123; },
    /** @returns {string} */
    className() { return "Message"; },
    /** @returns {string} */
    id() { return "self"; }
  };
  return {
    /** @returns {object} */
    children() { return { size: () => 1, get: () => item }; }
  };
}

for (const listClass of ["RecyclerView", "ListView"]) {
  test("已存在的 " + listClass + " 即时读取，不等待另一种列表超时", () => {
    const runtime = createRuntime({
      /** @param {string} name @returns {object} */
      className(name) {
        return {
          /** @returns {object|null} */
          findOnce() { return name === listClass ? selfMessageList() : null; },
          /** @returns {never} */
          findOne() { throw new Error("Should not use blocking lookup"); },
          /** @returns {object} */
          descContains() { return this; }
        };
      }
    });
    const msgs = runtime.vchat.getRecentMessages(true);
    assert.equal(msgs.length, 0);
    assert.equal(msgs.selfBoundaryKey, "123|Message|self");
    assert.equal(runtime.clock.now, 0);
  });
}

test("列表延迟出现时由外层统一重试，两类列表不串行阻塞", () => {
  const runtime = createRuntime({
    /** @param {string} name @returns {object} */
    className(name) {
      return {
        /** @returns {object|null} */
        findOnce() { return name === "ListView" && runtime.clock.now >= 500 ? selfMessageList() : null; },
        /** @returns {object} */
        descContains() { return this; }
      };
    }
  });
  const bot = createBot(runtime);
  bot.readAndDispatch("Alice", false, true);
  assert.equal(bot.getSessionDedupeState("Alice").lastBoundaryKey, "123|Message|self");
  assert.deepEqual(runtime.sleeps, [500]);
});

test("轮询只解析两次列表，复查复用新批次且不重复派发", () => {
  const runtime = createRuntime();
  const bot = createBot(runtime);
  runtime.vchat.isChat = () => runtime.clock.now >= 200;
  runtime.vchat.getTitle = () => "Alice";
  const handled = [];
  let reads = 0;
  runtime.vchat.getRecentMessages = () => {
    const batch = incomingBatch();
    if (++reads === 2) batch.push({ sender: "Alice", text: "later", rect: { top: 50, bottom: 80 } });
    return batch;
  };
  bot.plugins = [{
    name: "test",
    /** @param {{text: string}} ctx @returns {boolean} */
    handleAsync(ctx) { handled.push(ctx.text); return true; }
  }];
  bot.readPolledSession("Alice", false);
  assert.equal(reads, 2);
  assert.deepEqual(handled, ["hello", "later"]);
  assert.equal(runtime.clock.now, 500);
});

for (const isPrivate of [true, false]) {
  test((isPrivate ? "私聊" : "群聊@") + "发送到回首页：正常单次返回的模拟显式等待为600ms", () => {
    let backs = 0;
    let sent = false;
    const runtime = createRuntime({ back: () => { backs++; } });
    const bot = createBot(runtime);
    runtime.vchat.openApp = () => true;
    runtime.vchat.openUserSession = () => true;
    runtime.vchat.getTitle = () => "Alice";
    runtime.vchat.getRecentMessages = () => emptyBatch("new-self");
    runtime.vchat.getCurrentTab = () => backs > 0 ? 0 : -1;
    runtime.vchat.sendText = () => { assert.equal(isPrivate, true); sent = true; return true; };
    runtime.vchat.sendAtText = () => { assert.equal(isPrivate, false); sent = true; return true; };
    bot.sendQueue.push({ sessionName: "Alice", isPrivate, user: "Alice", reply: "reply" });
    bot.processSendQueue();
    assert.equal(sent, true);
    assert.equal(backs, 1);
    assert.equal(runtime.clock.now, 600);
    assert.equal(bot.uiLock, false);
    assert.equal(bot.sendQueue.length, 0);
    assert.equal(bot.getSessionDedupeState("Alice").generation, 1);
    assert.ok(runtime.logs.includes("[SendTiming] postSend=600ms, recheck=500ms, returnHome=100ms, sent=true, home=true"));
  });
}

test("分享视频后保留两分钟，发送循环空闲时也能清理", () => {
  const removed = [];
  const runtime = createRuntime({
    files: { exists: () => true, remove: path => removed.push(path) },
    media: { scanFile: () => {} }
  });
  const bot = createBot(runtime);
  runtime.vchat.openApp = () => true;
  runtime.vchat.shareVideoTo = () => true;
  runtime.vchat.finish = () => true;
  bot.sendQueue.push({ sessionName: "Alice", reply: { type: "video", path: "test.mp4" } });
  bot.processSendQueue();
  runtime.clock.now = 5000;
  bot.processSendQueue();
  assert.deepEqual(removed, []);
  runtime.clock.now = 120000;
  bot.processSendQueue();
  bot.processSendQueue();
  assert.deepEqual(removed, ["test.mp4"]);
});

test("发送失败时不启用空结果快读，计时日志不记作成功发送", () => {
  const runtime = createRuntime();
  const bot = createBot(runtime);
  let reads = 0;
  runtime.vchat.openApp = () => true;
  runtime.vchat.openUserSession = () => true;
  runtime.vchat.getTitle = () => "Alice";
  runtime.vchat.getRecentMessages = () => { reads++; return emptyBatch("old-self"); };
  runtime.vchat.sendText = () => false;
  runtime.vchat.backToHomeFast = () => true;
  bot.sendQueue.push({ sessionName: "Alice", isPrivate: true, reply: "reply" });
  bot.processSendQueue();
  assert.equal(reads, 5);
  assert.equal(runtime.clock.now, 2500);
  assert.equal(bot.uiLock, false);
  assert.ok(runtime.logs.some(line => line.includes("sent=false, home=true")));
});

test("快退失败时不再盲目调用慢退，并输出失败状态", () => {
  const runtime = createRuntime();
  const bot = createBot(runtime);
  runtime.vchat.openApp = () => true;
  runtime.vchat.openUserSession = () => true;
  runtime.vchat.getTitle = () => "Alice";
  runtime.vchat.getRecentMessages = () => emptyBatch("new-self");
  runtime.vchat.sendText = () => true;
  runtime.vchat.backToHomeFast = () => false;
  runtime.vchat.backToHome = () => { throw new Error("Unexpected legacy fallback"); };
  bot.sendQueue.push({ sessionName: "Alice", isPrivate: true, reply: "reply" });
  bot.processSendQueue();
  assert.equal(bot.uiLock, false);
  assert.ok(runtime.logs.some(line => line.includes("sent=true, home=false")));
  assert.ok(runtime.logs.some(line => line.includes("停止快速返回")));
});
