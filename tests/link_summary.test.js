const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../src/plugins/link_summary_bot.js'), 'utf8')
  .replace('export default LinkSummaryBot;', '');
const url = 'https://mp.weixin.qq.com/s/example';
const shell = '<div>知道了 微信扫一扫 取消 允许 推荐 留言 收藏</div>';
const fixture = String.raw`<head><meta name="description" content="只有摘要"></head>
<body><script>window.cgiDataNew = {
  content_noencode: '第一段\x0a\x0a有\'引号\'、中文与 A&amp;B。',
  item_show_type: '8' * 1, picture_page_info_list: []
};</script>${shell}</body>`;

/**
 * 使用真实卡片处理入口，记录模拟请求和回调；不向外部服务发送内容。
 * @param {string} html
 * @param {object} [config]
 * @returns {{bot:object, run:Function, prompts:string[], replies:string[], gets:string[]}}
 */
function setup(html, config = {}) {
  const prompts = [], replies = [], gets = [], errors = [];
  const ctx = vm.createContext({
    console: { log() {}, warn() {}, error: e => errors.push(e) },
    threads: { start: fn => fn() },
    http: {
      /** @param {string} target @returns {object} */
      get(target) {
        gets.push(target);
        return { statusCode: 200, body: { string: () => html } };
      },
      /** @param {string} target @param {object} payload @returns {object} */
      postJson(target, payload) {
        prompts.push(payload.messages[1].content);
        return { statusCode: 200, body: { string: () => '测试总结' } };
      }
    }
  });
  vm.runInContext(source, ctx);
  const bot = new ctx.LinkSummaryBot({ enabled: true, ...config });
  /** @param {string|null} [link] @returns {void} */
  function run(link = url) {
    bot.handleAsync({ sessionName: '群聊', card: { title: '标题', captureUrl: () => link } },
      (_, text) => replies.push(text));
    assert.ok(errors.every(e => e.includes('no readable caption')), errors.join('\n'));
  }
  return { bot, run, prompts, replies, gets };
}

test('多图帖提取完整文案而非摘要、模板按钮或脚本，保留分段', () => {
  const { run, gets, prompts, replies } = setup(fixture);
  run();
  assert.deepEqual(gets, [url]);
  assert.deepEqual(prompts, ["文章标题：标题\n\n正文：\n第一段\n\n有'引号'、中文与 A&B。"]);
  assert.deepEqual(replies, ['【公众号总结】标题\n\n测试总结']);
});

test('备用元数据支持属性换序和换行转义，并在解码后截断', () => {
  const html = String.raw`<head><meta content='段一\x0a段二&amp;结束' property='og:description'></head>
    <script>window.item_show_type = '8' || '';</script>${shell}`;
  const { bot } = setup(html, { maxContentChars: 6 });
  assert.equal(bot.extractText(html), '段一\n段二&');
});

test('普通文章优先原有正文，而非 meta 简介或推荐卡片', () => {
  const html = `<meta name="description" content="短摘要"><script>window.cgiDataNew = {
    item_show_type: '0' * 1, related: [{item_show_type: 8, content_noencode: '其它文章'}] };</script>
    <div id="js_content"><p>普通正文</p><style>style</style><p>第二段</p></div>`;
  const { bot } = setup(html);
  const result = bot.extractText(html);
  assert.match(result, /普通正文 第二段/);
  assert.doesNotMatch(result, /短摘要|其它文章|style/);
});

test('无文字的图片帖不把界面文字提交给模型', () => {
  const { run, prompts, replies } = setup('<script>window.item_show_type = 8;</script>' + shell);
  run();
  assert.deepEqual(prompts, []);
  assert.deepEqual(replies, []);
});

test('无法复制链接时不抓网页也不总结', () => {
  const { run, gets, prompts, replies } = setup(fixture);
  run(null);
  assert.deepEqual([gets, prompts, replies], [[], [], []]);
});

test('fetchContent=false 仍只发送链接，手机不抓网页', () => {
  const { run, prompts, gets } = setup(fixture, { fetchContent: false });
  run();
  assert.deepEqual(gets, []);
  assert.deepEqual(prompts, ['文章标题：标题\n\n文章链接：\n' + url]);
});
