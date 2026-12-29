/**
 * WX模块
 *
 * @author tmkook
 * @version 1.0.0
 * @description Support 8.0.38 版本
 * @since 2025-12-20
 */
const SAVED_IMAGE_DIRS = [
    "/sdcard/Pictures/WeiXin/",
    "/sdcard/Pictures/Weixin/",
    "/sdcard/Pictures/WeChat/",
    "/sdcard/tencent/MicroMsg/WeiXin/",
    "/sdcard/DCIM/Camera/"
]

function isTimestampText(text) {
    if (!text) return false
    return /^\s*\d{1,2}:\d{2}\s*$/.test(text) || /^((凌晨|早晨|早上|上午|中午|下午|傍晚|晚上|深夜|半夜|昨天|今天|明天|周|星期).*?\d{1,2}:\d{2}|^\d{2,4}[年\.\/-]\d{1,2}[月\.\/-]\d{1,2})/.test(text)
}

function getUiNodeIdentity(node) {
    if (!node) return ""
    let hash = ""
    let cls = ""
    let resourceId = ""
    try { hash = String(node.hashCode()) } catch (e) {}
    try { cls = String(node.className() || "") } catch (e2) {}
    try { resourceId = String(node.id() || "") } catch (e3) {}
    return hash ? (hash + "|" + cls + "|" + resourceId) : ""
}

function isChatScreen() {
    return className("ImageButton").descContains("切换").exists()
}

function captureSavedImageState() {
    let state = {}
    for (let i = 0; i < SAVED_IMAGE_DIRS.length; i++) {
        let dir = new java.io.File(SAVED_IMAGE_DIRS[i])
        if (!dir.exists() || !dir.isDirectory()) continue
        let files = dir.listFiles()
        if (!files) continue
        for (let j = 0; j < files.length; j++) {
            let file = files[j]
            if (!file || !file.isFile()) continue
            let name = String(file.getName())
            if (!/\.(jpg|jpeg|png|webp|gif|bmp)$/i.test(name)) continue
            let path = String(file.getAbsolutePath())
            state[path] = String(file.lastModified()) + ":" + String(file.length())
        }
    }
    return state
}

function findLatestSavedImagePath(beforeState, minModifiedTime) {
    let newest = null
    for (let i = 0; i < SAVED_IMAGE_DIRS.length; i++) {
        let dir = new java.io.File(SAVED_IMAGE_DIRS[i])
        if (!dir.exists() || !dir.isDirectory()) continue
        let files = dir.listFiles()
        if (!files) continue
        for (let j = 0; j < files.length; j++) {
            let file = files[j]
            if (!file || !file.isFile()) continue
            let name = String(file.getName())
            if (!/\.(jpg|jpeg|png|webp|gif|bmp)$/i.test(name)) continue
            let path = String(file.getAbsolutePath())
            let signature = String(file.lastModified()) + ":" + String(file.length())
            if (beforeState[path] === signature) continue
            let modified = Number(file.lastModified())
            if (minModifiedTime && modified + 2000 < minModifiedTime) continue
            if (!newest || modified > newest.modified) {
                newest = {
                    path: path,
                    modified: modified
                }
            }
        }
    }
    return newest ? newest.path : null
}

function extractQuoteMeta(quoteParts) {
    let joinedQuote = (quoteParts || []).join(" ").trim()
    let quoteSender = ""
    let quoteText = ""
    let matched = joinedQuote.match(/^(.+?)[：:]\s*(.+)$/)

    // 只保留强信号：明确的“发送者: 内容”。
    // 不再把“第二行/后续行”默认当成引用，避免普通多段文本被误判成 quote。
    if (matched) {
        quoteSender = matched[1].trim()
        quoteText = matched[2].trim()
    }

    return {
        sender: quoteSender,
        text: quoteText,
        raw: joinedQuote
    }
}

function getMessageTextStartIndex(tvs, headDesc, isGroupChat, headRect) {
    if (!tvs || tvs.size() <= 1) return 0

    // 某些消息项会把“下午4:47”之类的时间标签放在群昵称前面。
    // 先找前两个真正的内容节点，再判断第一个是否为群昵称。
    let first = null
    let firstIndex = -1
    let second = null
    for (let i = 0; i < tvs.size(); i++) {
        let candidate = tvs.get(i)
        if (!candidate) continue
        let txt = String(candidate.text() || "").trim()
        if (!txt) continue
        if (isTimestampText(txt)) continue
        if (candidate.bounds().height() <= 20) continue

        if (!first) {
            first = candidate
            firstIndex = i
        } else {
            second = candidate
            break
        }
    }
    if (!first) return 0

    let firstText = String(first.text() || "").trim()
    if (headDesc && headDesc.indexOf(firstText) > -1) {
        return firstIndex + 1
    }

    if (!isGroupChat || !second) return 0

    let firstRect = first.bounds()
    let secondRect = second.bounds()
    let looksLikeGroupNickname = firstText.length <= 32
        && firstRect.height() <= 60
        && firstRect.bottom <= secondRect.top
        && (!headRect || firstRect.top <= headRect.bottom + 40)

    if (looksLikeGroupNickname) {
        console.log(">> Filtered Group Nickname Label: [" + firstText + "]")
        return firstIndex + 1
    }

    return 0
}

/**
 * 兜底读取剪贴板：Android 10+ 后台 getClip() 常读不到前台 App 复制的内容。
 * 回到聊天页后，把剪贴板粘贴进微信输入框(前台、允许粘贴/读取)，读出链接，再清空输入框。
 *
 * @returns string | null
 */
function pasteReadClearUrl() {
    let input = className("EditText").findOne(2000)
    if (!input) {
        console.warn("[vchat] chat input not found for paste-read")
        return null
    }
    try {
        input.click()
        sleep(300)
        input.setText("") // 隔离旧草稿
        sleep(200)
        let ok = false
        try { ok = input.paste() } catch (e) { ok = false }
        if (!ok) {
            let r = input.bounds()
            longClick(r.centerX(), r.centerY())
            sleep(800)
            let pb = text("粘贴").findOne(1000) || textContains("粘贴").findOne(500)
            if (pb) { pb.click(); sleep(300) }
        }
        sleep(500)
        let cur = className("EditText").findOne(800)
        let val = cur ? (cur.text() || "") : ""
        console.log("[vchat] paste-read got: " + val.substring(0, 100))
        let m = val.match(/https?:\/\/[^\s'"]+/)
        return m ? m[0] : null
    } catch (e) {
        console.error("[vchat] paste-read failed: " + e)
        return null
    } finally {
        try {
            let ci = className("EditText").findOne(500)
            if (ci) ci.setText("") // 清空，避免把链接留在草稿/误发
        } catch (e2) {}
    }
}

/**
 * 打开公众号文章卡片并复制其原始链接。
 * 流程：点卡片打开文章页 → 点右上角"…"(id by3) → 底部"复制链接" → 读剪贴板 → 返回聊天。
 * 注意：by3 等 id 为微信 8.0.39 混淆产物，可能随版本变化。
 *
 * @param {object} cardRect 卡片可点区域(含 centerX/centerY)
 * @returns string | null mp.weixin 链接，失败返回 null
 */
function openCardAndCopyUrl(cardRect, cardTitle) {
    if (!cardRect) return null

    let opened = false
    try {
        console.log("[vchat] Opening official-account card to copy url")
        click(cardRect.centerX(), cardRect.centerY())
        opened = true

        // 等文章页工具栏出现(右上角"…" id by3)
        let more = null
        for (let i = 0; i < 16; i++) {
            more = id("by3").findOne(300)
            if (more) break
            sleep(300)
        }
        if (!more) {
            console.warn("[vchat] Article '…' button (by3) not found")
            return null
        }

        // 关键：必须等文章正文真正加载完再点"…"，否则分享面板里没有"复制链接"，失败率很高。
        // 用"文章标题文字出现"作为加载完成信号(标题=卡片标题，加载好后会渲染到文章页)。
        let titlePrefix = (cardTitle || "").trim().substring(0, 8)
        if (titlePrefix) {
            let loaded = false
            for (let i = 0; i < 24; i++) { // 最多约 12s
                if (textContains(titlePrefix).findOne(300)) { loaded = true; break }
                sleep(200)
            }
            console.log("[vchat] article loaded=" + loaded + " (wait title: " + titlePrefix + ")")
            sleep(1500) // 标题出现后再稳一下，确保分享功能就绪
        } else {
            sleep(4000) // 没标题可等时，退回较长固定等待
        }

        let copy = null
        for (let attempt = 0; attempt < 4; attempt++) {
            let btn = id("by3").findOne(500) || more
            let mr = btn.bounds()
            click(mr.centerX(), mr.centerY())
            // 这一排动作文字 id 都是 knx，但 text=复制链接 的只有这一个
            copy = id("knx").text("复制链接").findOne(3000) || text("复制链接").findOne(800)
            if (copy) break
            console.log("[vchat] Share menu not ready, retry " + (attempt + 1))
            sleep(1500)
        }
        if (!copy) {
            console.warn("[vchat] '复制链接' not found after retries")
            return null
        }

        // 菜单刚弹出还在动画，等它稳定再点(之前点太快、菜单没弹完就点了 → 不生效)
        sleep(1000)

        // 先清空剪贴板：便于判断是否真的复制成功(没点中则读到空)
        try { setClip("") } catch (e) {}

        // 重新取一次(动画结束后状态/坐标稳定)，直接点"复制链接"文字节点
        let copyNode = id("knx").text("复制链接").findOne(1500) || copy
        let cnb = copyNode.bounds()
        console.log("[vchat] click 复制链接 @ [" + cnb.centerX() + "," + cnb.centerY() + "]")
        click(cnb.centerX(), cnb.centerY())
        sleep(1200)

        // 1) 直接读剪贴板
        let url = null
        for (let r = 0; r < 4; r++) {
            let clip = getClip()
            let raw = clip ? String(clip).trim() : ""
            if (raw) {
                console.log("[vchat] clip after copy: " + raw.substring(0, 100))
                let m = raw.match(/https?:\/\/[^\s'"]+/)
                url = m ? m[0] : null
                break
            }
            sleep(400)
        }

        // 2) 后台 getClip 读不到(Android 10+ 限制)时：回聊天页粘贴进输入框读取
        if (!url) {
            console.log("[vchat] clip empty/invalid, fallback to paste-read")
            for (let i = 0; i < 6; i++) {
                if (isChatScreen()) break
                back()
                sleep(600)
            }
            opened = false
            if (isChatScreen()) {
                url = pasteReadClearUrl()
            } else {
                console.warn("[vchat] not back in chat, skip paste-read")
            }
        }
        return url
    } catch (e) {
        console.error("[vchat] Open card / copy url failed: " + e)
        return null
    } finally {
        if (opened) {
            for (let i = 0; i < 6; i++) {
                if (isChatScreen()) break
                back()
                sleep(600)
            }
        }
    }
}

/**
 * 在语音气泡正下方一带寻找"转文字"结果文本节点。
 * 启发式(需真机校准)：屏幕上 top 落在气泡下沿附近、非时长非时间戳的最长文本。
 */
function readVoiceTranscriptNear(voiceRect) {
    if (!voiceRect) return ""
    let tvs = className("TextView").find()
    if (!tvs || !tvs.nonEmpty()) return ""
    let best = ""
    for (let i = 0; i < tvs.size(); i++) {
        let t = tvs.get(i)
        let txt = (t.text() || "").trim()
        if (!txt) continue
        if (/^\d+\s*(''|"|″|秒)$/.test(txt)) continue
        if (isTimestampText(txt)) continue
        let b = t.bounds()
        // 落在气泡下方约 0~240px、横向有交叠
        if (b.top >= voiceRect.top && b.top <= voiceRect.bottom + 240 && b.right > voiceRect.left) {
            if (txt.length > best.length) best = txt
        }
    }
    return best
}

/**
 * 长按语音气泡 → 点"转文字" → 等转写文本内联出现 → 读取返回。失败返回 ""。
 * 微信 8.0.39 的菜单项文字 / 转写节点结构需在真机校准(类比卡片混淆 id)。
 * @param {object} voiceRect 语音气泡 bounds(含 centerX/centerY)
 * @returns string
 */
function transcribeVoiceMessage(voiceRect) {
    if (!voiceRect) return ""
    try {
        console.log("[vchat] Long press voice @ [" + voiceRect.centerX() + "," + voiceRect.centerY() + "] to transcribe")
        longClick(voiceRect.centerX(), voiceRect.centerY())
        sleep(1200)

        // 定位"转文字"菜单项(多选择器 + 重试)
        let conv = null
        for (let attempt = 0; attempt < 3; attempt++) {
            conv = text("转文字").findOne(800)
                || text("转换为文字").findOne(400)
                || textContains("转文字").findOne(400)
                || descContains("转文字").findOne(400)
            if (conv) break
            sleep(600)
        }
        if (!conv) {
            console.warn("[vchat] '转文字' menu item not found")
            back(); sleep(400)
            return ""
        }
        let cb = conv.bounds()
        click(cb.centerX(), cb.centerY())

        // 轮询等转写结果内联出现(最多约 8s)
        let transcript = ""
        for (let i = 0; i < 20; i++) {
            sleep(400)
            transcript = readVoiceTranscriptNear(voiceRect)
            if (transcript) break
        }
        console.log("[vchat] voice transcript(" + transcript.length + "): " + transcript.substring(0, 60))
        return transcript
    } catch (e) {
        console.error("[vchat] transcribe voice failed: " + e)
        return ""
    }
}

function buildStructuredMessage(textParts, hasPhoto, captureImage, hasStrongPhoto, captureQuotedCardUrl, quotedCardTitle) {
    let rawText = (textParts || []).join(" ").trim()
    let mainText = textParts && textParts.length > 0 ? String(textParts[0] || "").trim() : ""
    let quoteParts = textParts && textParts.length > 1 ? textParts.slice(1) : []
    let quoteMeta = extractQuoteMeta(quoteParts)
    let quote = null
    let hasQuoteContext = quoteParts.length > 0 || rawText !== mainText

    // 直接发图：整条消息没有文字，只有图片
    let isDirectImage = !!hasPhoto && textParts.length === 0
    // 引用图片判定：只认强信号(被引内容带"图片"无障碍描述)。
    // 不能用"宽松 hasPhoto + 引用文字为空"兜底——实测该机型几乎每条消息的
    // hasPhoto 都为 true(气泡里有装饰性 ImageView)，会把大量纯文字误判成图片引用，
    // 进而误触发读图、点到头像、回复"读取图片失败"。宁可漏判也不能误判。
    //
    // 再加一道引用文字判别：群里"引用公众号文章/链接卡片"时，被引内容的封面缩略图同样会
    // 命中 hasStrongPhoto / h25 缩略图信号，但被引整条不是直接卡片(无 b3o)，isOfficialCard
    // 漏判，于是被误当成图片去读图、回复"读取图片失败"。区别在引用行文字：
    //   - 引用图片：文字是占位符"图片"(或为空)
    //   - 引用文章/链接卡片：文字是文章标题(常带🔗链接图标)
    // 故仅当引用文字像图片占位、且不含链接标记时，才认定为图片引用。
    let quotedCardText = String(quotedCardTitle || "").trim()
    let quoteText = (quoteMeta.text || quotedCardText || "").trim()
    let quoteRaw = (quoteMeta.raw || quotedCardText || "").trim()
    let quoteLooksLikeLink = /🔗|https?:\/\//.test(quoteText) || /🔗|https?:\/\//.test(quoteRaw)
    let quoteLooksLikeImage = !quoteText || /^\[?图片\]?$/.test(quoteText)
    let isQuotedImage = hasQuoteContext && !!hasStrongPhoto && quoteLooksLikeImage && !quoteLooksLikeLink
    // quoted-card 只认更强的组合信号：有引用标题节点 + 有缩略图/图片强信号。
    // 这样会牺牲少量仅暴露纯标题的卡片引用，但能显著降低普通文本/普通引用被误判成卡片。
    let isQuotedCard = !!quotedCardText && !!hasStrongPhoto && !quoteLooksLikeImage

    if (hasQuoteContext && !!hasStrongPhoto && !isQuotedImage) {
        console.log("[quote] strong-photo but not image (link/card quote): '" +
            quoteText.substring(0, 20) + "'")
    }

    let effectiveHasImage = isDirectImage || isQuotedImage

    if (isQuotedImage) {
        console.log("[quote] -> image (hasPhoto=" + (!!hasPhoto) + " strong=" + (!!hasStrongPhoto) +
            " quoteText='" + quoteText.substring(0, 15) + "')")
    }
    if (isQuotedCard) {
        console.log("[quote] quoted card node detected (b3g): '" + quotedCardText.substring(0, 20) + "'")
    }

    if (isQuotedImage) {
        quote = {
            type: "image",
            sender: quoteMeta.sender,
            text: quoteMeta.text,
            imagePath: null,
            captureImage: captureImage || null
        }
    } else if (isQuotedCard) {
        quote = {
            type: "text",
            sender: quoteMeta.sender,
            text: quotedCardText
        }
        quote.card = {
            title: quotedCardText,
            captureUrl: function () { return captureQuotedCardUrl ? captureQuotedCardUrl() : null }
        }
    } else if (quoteMeta.sender || quoteMeta.text) {
        quote = {
            type: "text",
            sender: quoteMeta.sender,
            text: quoteMeta.text
        }
    }

    return {
        text: quote ? (mainText || rawText) : rawText,
        rawText: rawText,
        mainText: quote ? (mainText || rawText) : rawText,
        quote: quote,
        hasImage: effectiveHasImage,
        imageKind: effectiveHasImage ? (isQuotedImage ? "quote" : "direct") : null,
        captureImage: effectiveHasImage ? (captureImage || null) : null
    }
}

export default {

    /**
     * 包名
     */
    package: 'com.tencent.mm',

    /**
     * 收到新消息(需要打开通知)
     * @param {Function(notification)} callback
     */
    onMessage(callback) {
        events.observeNotification();
        events.onNotification((notification) => {
            if (notification.getPackageName() === this.package) {
                device.wakeUpIfNeeded()
                callback(notification)
            }
        })
    },

    /**
     * 返回到主界面最多 20 步
     * 
     * @returns boolean
     */
    backToHome() {
        if (this.isHome()) return true
        for (let i = 0; i < 20; i++) {
            sleep(random(500, 1000))
            let currentTab = this.getCurrentTab();
            if (currentTab === 0) return true
            if (currentTab > 0) {
                // console.log("BackToHome: Current is Tab " + currentTab + ", clicking Tab 0.");
                if (this.setCurrentTab(0)) {
                    continue; // Wait for loop to confirm isHome()
                }
            }

            back()
        }
        return false
    },

    /**
     * 仅在从搜索打开会话的路径上识别微信搜索页。不同版本可能不暴露输入框。
     * @param {string} sessionName 本次实际输入的搜索词
     * @returns {boolean}
     */
    isSessionSearch(sessionName) {
        if (!sessionName) return false
        const edit = className("EditText").findOnce()
        if (edit && edit.bounds().top < device.height / 3) {
            const query = String(edit.text() || "").trim()
            if (query === sessionName) return true
            if (query && query !== "搜索") return false
        }
        return typeof currentActivity === "function" && /\.fts\.ui\.FTS\w*UI$/.test(String(currentActivity()))
    },

    /**
     * 聊天 →（键盘、搜索结果）→ 首页。只对已识别的页面执行操作。
     * @param {string} [sessionName] 从搜索进入时的会话名
     * @returns {boolean} 是否已确认微信首页
     */
    backToHomeFast(sessionName) {
        try {
            let previous = ""
            let actedAt = 0
            let steps = 0
            const maxSteps = sessionName ? 5 : 3
            while (true) {
                if (String(currentPackage()) !== this.package) return false
                const tab = this.getCurrentTab()
                if (tab === 0) return true
                const page = tab > 0 ? "tab" : this.isChat() ? "chat" :
                    this.isSessionSearch(sessionName) ? "search" : ""
                const elapsed = Date.now() - actedAt
                // 动画中可能短暂无节点；页面不变时给键盘和过渡动画留出时间。
                if (!page || steps >= maxSteps) {
                    if (!previous || elapsed >= 2000) return false
                } else if (!previous || elapsed >= (page === previous ? 500 : 200)) {
                    if (String(currentPackage()) !== this.package) return false
                    if (page === "tab") {
                        if (!this.setCurrentTab(0)) return false
                    } else {
                        back()
                    }
                    steps++
                    previous = page
                    actedAt = Date.now()
                }
                sleep(100)
            }
        } catch (e) {
            console.warn("[FastReturn] 页面识别异常，停止返回: " + e)
            return false
        }
    },

    /**
     * 打开APP并进入主界面
     * 
     * @returns boolean
     */
    openApp() {
        launch(this.package)
        waitForPackage(this.package)
        device.keepScreenDim(600000)
        return this.backToHome()
    },

    /**
     * 任务完成返回微信首页
     * @param {boolean} [fast=false] 读完或发送文本后使用短间隔导航确认
     * @param {string} [sessionName] 从搜索进入时的会话名
     * @returns {boolean}
     */
    finish(fast, sessionName) {
        device.cancelKeepingAwake()
        return fast === true ? this.backToHomeFast(sessionName) : this.backToHome()
    },

    /**
     * 获取底部 Tabs
     * 
     * @returns {Array<object>|null}
     */
    getTabs() {
        // 一次查询后按层级分组，避免在没有底栏的聊天/搜索页遍历整棵树 16 次。
        const labels = ["微信", "通讯录", "发现", "我"]
        const nodes = className("TextView").textMatches(/^(微信|通讯录|发现|我)$/).find()
        const groups = {}
        for (let i = 0; i < nodes.size(); i++) {
            const node = nodes.get(i)
            const depth = node.depth()
            if (depth < 10 || depth > 25) continue
            const index = labels.indexOf(String(node.text()))
            if (index < 0) continue
            if (!groups[depth]) groups[depth] = []
            const tabs = groups[depth]
            tabs[index] = node
            if (tabs[0] && tabs[1] && tabs[2] && tabs[3]) return tabs
        }
        return null
    },

    /**
     * 获取当前 Tab 的索引值
     * 如果在主页则返回0到3的数字不在主页则返回-1
     * 
     * @returns number
     */
    getCurrentTab() {
        const tabs = this.getTabs()
        if (tabs) {
            for (let i in tabs) {
                if (tabs[i].selected()) {
                    return Number(i)
                }
            }
        }
        return -1
    },

    /**
     * 切换到指定 Tab 页
     * 
     * @returns boolean
     */
    setCurrentTab(index) {
        const tabs = this.getTabs()
        if (tabs && tabs[index]) {
            const rect = tabs[index].bounds()
            click(rect.centerX(), rect.centerY())
            sleep(random(100, 500))
            return true
        }
        return false
    },

    /**
     * 获取未读会话角标
     * 
     * @returns array
     */
    getUnreadSession() {
        // 使用 getSessionList 获取的列表来遍历查找红点
        // 这样比全局搜索更准确
        let list = this.getSessionList();
        let elements = []

        if (list) {
            for (let i = 0; i < list.childCount(); i++) {
                let item = list.child(i);
                if (item) {
                    // 遍历子元素查找红点特征
                    // 特征1: 带数字的 TextView (通常是 unread count)
                    // 特征2: 小红点 ImageView
                    // 简单起见，我们查找该 item 下所有的 TextView，如果 text 是数字且 visible
                    let textViews = item.find(className("TextView"));
                    for (let j = 0; j < textViews.size(); j++) {
                        let tv = textViews.get(j);
                        // 排除时间和名字，通常未读数比较短
                        let text = tv.text();
                        if (text && text.match(/^\d+$/) && tv.bounds().width() < 100 && tv.bounds().height() < 100) {
                            elements.push(item); // 把整个 item 加入，而不是只点击红点，点击 item 任何位置都可以
                            break;
                        }
                    }

                    // 如果还需要查找纯红点（无数字），可以通过 View 的大小来判断，通常很小
                    // 这里暂时略过，现代微信基本都有数字，除非是免打扰
                    if (elements.indexOf(item) === -1) {
                        let imageViews = item.find(className("ImageView"));
                        for (let k = 0; k < imageViews.size(); k++) {
                            let img = imageViews.get(k);
                            let rect = img.bounds();
                            // 红点通常很小, e.g. 20x20 - 40x40
                            if (rect.width() > 0 && rect.width() < 50 && rect.height() > 0 && rect.height() < 50) {
                                // 进一步过滤，排除头像是圆形的/方形的但比较大的情况
                                // 红点通常在右侧
                                if (rect.left > device.width / 2) {
                                    elements.push(item);
                                    break;
                                }
                            }
                        }
                    }
                }
            }
        } else {
            // Fallback 到旧逻辑但移除 depth
            const num = className("TextView").textMatches(/^\d+$/).find();
            num.forEach(item => {
                let r = item.bounds();
                if (r.width() < 100 && r.height() < 100) {
                    elements.push(item);
                }
            })
        }

        return elements
    },

    /**
     * 打开一个未读会话
     * 
     * @returns boolean
     */
    openUnreadSession() {
        let unreadItems = this.getUnreadSession()
        if (unreadItems.length > 0) {
            // 点击第一个未读会话
            let item = unreadItems[0];
            let rect = item.bounds();
            click(rect.centerX(), rect.centerY());
            return true
        }
        return false
    },

    /**
     * 获取有效的会话列表容器
     * 遍历所有列表，通过检查子项坐标有效性来找到真正的会话列表
     */
    getSessionList() {
        // 合并查找 RecyclerView 和 ListView
        // 有些设备或微信版本可能使用不同的容器
        let allLists = [];
        let rvs = className("RecyclerView").find();
        if (!rvs.empty()) {
            // console.log("Found " + rvs.size() + " RecyclerViews");
            rvs.forEach(rv => allLists.push(rv));
        }
        let lvs = className("ListView").find();
        if (!lvs.empty()) {
            // console.log("Found " + lvs.size() + " ListViews");
            lvs.forEach(lv => allLists.push(lv));
        }

        for (let i = 0; i < allLists.length; i++) {
            let list = allLists[i];
            let listRect = list.bounds();

            // 过滤掉高度太小的容器（如顶部的搜索栏容器、底部的Tab栏容器）
            // 主会话列表通常占据屏幕大部分高度，保守估计大于 600 (这里假设屏幕高度通常 > 1280)
            if (listRect.height() < 400) { // Lowered threshold from 600 to 400
                continue;
            }
            // 尝试获取第一个可见的子项来判断列表是否有效
            let firstItem = list.child(0);
            if (!firstItem) {
                continue;
            }
            let rect = firstItem.bounds();

            // 跳过顶部的搜索栏/小程序入口 (index 0 且 top 在顶部)
            if (i === 0 && rect.top >= 0 && rect.top < 100) {
                continue;
            }

            // 确保中心点在屏幕内且坐标为正数
            // 阈值同步降低到 70
            if (rect.width() > 50 && rect.height() > 70 && rect.centerX() > 0 && rect.centerY() > 0) {
                return list;
            }
        }
        return null;
    },

    /**
     * 打开屏幕顶部第一个会话
     * 
     * @returns boolean
     */
    openTopSession() {
        let list = this.getSessionList();
        if (list) {
            // 遍历子项，找到第一个在屏幕内且坐标合法的项
            for (let i = 0; i < list.childCount(); i++) {
                let firstItem = list.child(i);
                if (firstItem) {
                    let rect = firstItem.bounds();
                    // 跳过顶部的搜索栏/小程序入口 (index 0 且 top 在顶部)
                    if (i === 0 && rect.top >= 0 && rect.top < 100) {
                        continue;
                    }

                    // 确保中心点在屏幕内且坐标为正数
                    // 阈值同步降低到 70
                    if (rect.centerX() > 0 && rect.centerY() > 0 && rect.width() > 50 && rect.height() > 70) {
                        click(rect.centerX(), rect.centerY());
                        return true;
                    }
                }
            }
        }
        return false
    },

    /**
     * 打开指定用户会话
     * @param {string} nickname 用户昵称
     * @returns boolean
     */
    openUserSession(nickname) {
        // [Async Fix] Ensure we start from clean state
        this.backToHome();

        // 尝试查找搜索按钮，去除 depth 限制
        let search = desc("搜索").findOne(2000);
        if (search) {
            search.click()
            // 查找输入框
            let edit = className("EditText").findOne(2000)
            if (edit) {
                edit.setText(nickname)
                sleep(1500);

                // 查找用户结果
                // 1. Exact Match First
                let user = className("TextView").text(nickname).findOne(2000);
                // 2. Contains Match Fallback (Be careful not to pick "Search related")
                // We assume the first valid contact result usually appears at top
                if (!user) {
                    // Filter out the search text itself 
                    user = className("TextView").textContains(nickname).find().filter(function (w) {
                        return w.text() !== nickname && w.id() !== ""; // Weak filter
                    })[0];
                }

                // Fallback: Just click the first list item below search bar
                if (!user) {
                    // Sometimes the result is a complex view group
                    // Try to find a list item
                    let list = className("ListView").findOne(1000) || className("RecyclerView").findOne(1000);
                    if (list && list.childCount() > 0) {
                        user = list.child(0);
                    }
                }

                if (user) {
                    const rect = user.bounds()
                    click(rect.centerX(), rect.centerY())
                    sleep(1000);

                    if (this.isChat()) {
                        return true;
                    }

                    // Retry Click
                    click(rect.centerX(), rect.centerY())
                    sleep(1000);
                    if (this.isChat()) {
                        return true;
                    }
                }
            }
        }
        back(); // Exit search
        return false;
    },

    /**
     * 置顶会话
     * 
     * @param {boolean} enable
     * @returns boolean
     */
    topSession(enable) {
        let list = this.getSessionList();
        if (list) {
            // 遍历子项，找到第一个在屏幕内且坐标合法的项
            for (let i = 0; i < list.childCount(); i++) {
                let firstItem = list.child(i);
                if (firstItem) {
                    let rect = firstItem.bounds();
                    // 跳过顶部的搜索栏/小程序入口 (index 0 且 top 在顶部)
                    if (i === 0 && rect.top >= 0 && rect.top < 100) {
                        continue;
                    }

                    // 确保中心点在屏幕内且坐标为正数
                    if (rect.centerX() > 0 && rect.centerY() > 0 && rect.width() > 50 && rect.height() > 70) {
                        // 长按条目中心
                        longClick(rect.centerX(), rect.centerY());
                        sleep(random(500, 1000));

                        let menuName = enable ? '置顶该聊天' : '取消置顶';
                        let menu = text(menuName).findOnce();
                        if (!menu) {
                            menu = textContains(enable ? "置顶" : "取消置顶").findOnce();
                        }

                        if (menu) {
                            menu.click();
                            return true;
                        } else {
                            click(device.width / 2, device.height / 2);
                        }
                        return false;
                    }
                }
            }
        }
        back();
        return false;
    },

    /**
     * 删除会话
     * 
     * @returns boolean
     */
    delSession() {
        let list = this.getSessionList();
        if (list) {
            for (let i = 0; i < list.childCount(); i++) {
                let firstItem = list.child(i);
                if (firstItem) {
                    let rect = firstItem.bounds();
                    if (i === 0 && rect.top >= 0 && rect.top < 100) {
                        continue;
                    }
                    if (rect.centerX() > 0 && rect.centerY() > 0 && rect.width() > 50 && rect.height() > 70) {
                        longClick(rect.centerX(), rect.centerY());
                        sleep(random(500, 1000));

                        let del = text("删除该聊天").findOnce();
                        if (!del) {
                            del = text("删除").findOnce();
                        }

                        if (del) {
                            del.click();
                            sleep(random(500, 1000));
                            let ok = text("知道了").findOnce();
                            if (ok) {
                                ok.click();
                                sleep(random(500, 1000));
                            }
                            let confirm = text("删除").findOnce();
                            if (confirm) {
                                confirm.click();
                                return true;
                            }
                        } else {
                            click(device.width / 2, device.height / 2);
                        }
                        return false;
                    }
                }
            }
        }
        back();
        return false;
    },

    /**
     * 是否开启了免打扰
     * 
     * @returns boolean
     */
    getDoNotDisturb() {
        return className("ImageView").depth(16).exists();
    },

    /**
     * 开启勿扰模式
     * 
     * @param {boolean} enable
     * @returns boolean
     */
    setDoNotDisturb(enable) {
        let status = this.getDoNotDisturb()
        if (status != enable) {
            let info = desc("聊天信息").findOnce()
            if (info) {
                info.click()
                sleep(random(500, 1000))
                const pos = text("查找聊天记录").findOnce()
                if (pos) {
                    const rect = pos.bounds()
                    click(rect.centerX(), rect.centerY() + random(150, 180))
                    sleep(random(500, 1000))
                    back()
                    return true
                }
                sleep(random(500, 1000))
                back()
            }
        }
        return false
    },



    /**
     * 退出群聊
     * 
     * @returns boolean
     */
    leaveGroup() {
        if (this.isGroupChat()) {
            desc("聊天信息").click()
            let list = className("ListView").findOne(2000)
            for (let i = 0; i < 10; i++) {
                list.scrollDown()
                const leave = text("退出群聊").findOne(2000)
                if (leave) {
                    let rect = leave.bounds()
                    click(rect.centerX(), rect.centerY())
                    let confirm = text("退出").findOne(2000)
                    if (confirm) {
                        confirm.click()
                    }
                    return true
                }
            }
            back()
        }
        return false
    },

    /**
     * 将会话列表滚动到顶部(双击顶部)
     * 
     * @returns boolean
     */
    scrollToFirstSession() {
        const rand = random(5, 10)
        const x = device.width * 0.7 + rand
        const y = 10 * rand
        click(x, y)
        click(x, y)
        return true
    },

    /**
     * 将下一个未读会话滚动到顶部(双击第一个Tab)
     * 
     * @returns boolean
     */
    scrollToNextUnreadSession() {
        const tabs = this.getTabs()
        if (tabs) {
            const rect = tabs[0].bounds()
            click(rect.centerX(), rect.centerY())
            click(rect.centerX(), rect.centerY())
            return true
        }
        return false
    },

    /**
     * 聊天中滚动到第一个未读消息
     * 
     * @returns boolean
     */
    scrollToUnreadMessage() {
        let more = className("LinearLayout").depth(14).findOnce()
        if (more) {
            more.click()
            return true
        }
        return false
    },

    /**
     * 打开聊天窗口工具
     * 
     * @returns boolean
     */
    openChatTools() {
        let album = className("TextView").text("相册").findOne(5000)
        if (!album) {
            const more = className("ImageButton").descContains("更多功能按钮").findOnce()
            if (more) {
                more.click()
                return true
            } else {
                return false
            }
        }
        return true
    },

    /**
     * 切换到文字输入
     * 
     * @returns boolean
     */
    switchToTextInput() {
        const keyboard = desc("切换到键盘").findOnce()
        if (keyboard) {
            keyboard.click()
            return true
        }
        return false
    },

    /**
     * 切换到语音输入
     * 
     * @returns boolean
     */
    switchToVoiceInput() {
        const voice = desc("切换到按住说话").findOnce()
        if (voice) {
            voice.click()
            return true
        }
        return false
    },

    /**
     * 发送文字
     * 
     * @returns boolean
     */
    sendText(content) {


        // 1. 检查是否有输入框，如果没有，尝试切换到文字模式
        if (!className("EditText").exists()) {
            this.switchToTextInput();
            sleep(500);
        }

        // 2. 再次查找输入框
        let input = className("EditText").findOnce();
        if (input) {
            // 点击输入框以获取焦点（可选，但推荐）
            // rect = input.bounds()
            // click(rect.centerX(), rect.centerY()) 
            // sleep(200)

            // 设置文本
            // [Fix] Append mode to support pre-existing @mention text
            let currentText = input.text();
            if (currentText && currentText.length > 0) {
                // Ensure space separation if needed, though WeChat usually adds space after @User
                input.setText(currentText + content);
            } else {
                input.setText(content);
            }
            sleep(500); // 等待发送按钮出现

            // 3. 查找发送按钮
            let btn = className("Button").text("发送").findOnce();
            if (btn) {
                btn.click();
                return true;
            } else {
                // 尝试一种备选方案：回车发送（视设置而定）
                // press(66) // KEYCODE_ENTER
            }
        }
        return false;
    },

    /**
     * 发送带艾特的消息 (回复群成员)
     * 
     * @param {string} who 被艾特的人昵称
     * @param {string} content 消息内容
     * @returns boolean
     */
    /**
     * 在 @ 提醒列表/搜索结果里找"要 @ 的成员"节点。
     * 对方设了群昵称时，@ 列表主名是群昵称、"昵称: <微信名>" 在副行，
     * 按微信名精确匹配会失败。搜索后结果里会出现含 who 的文本节点，
     * 直接取它（跳过搜索框 EditText，避免撞上刚输入的同名文字）。
     *
     * @param {string} who 微信昵称
     * @returns UiObject | null
     */
    findFirstMentionCandidate(who) {
        // 1. 优先：搜索结果里含 who 的文本节点（排除搜索框 EditText）
        if (who) {
            let matches = textContains(who).visibleToUser(true).find();
            if (matches && !matches.empty()) {
                for (let i = 0; i < matches.size(); i++) {
                    let m = matches.get(i);
                    if (!m) continue;
                    let cn = String(m.className() || "");
                    if (cn.indexOf("EditText") > -1) continue; // 跳过搜索框
                    let r = m.bounds();
                    if (r.centerX() < 0 || r.centerY() < 0) continue;
                    console.log("Mention candidate by text: '" + m.text() + "' class=" + cn);
                    return m;
                }
            }
        }

        // 2. 兜底：锚定"选择提醒的人"标题，取标题下方最靠上的较大头像
        let minTop = 0;
        let title = text("选择提醒的人").findOne(500) || textContains("提醒的人").findOne(300);
        if (title) minTop = title.bounds().bottom;

        let avatars = className("ImageView").visibleToUser(true).find();
        if (!avatars || avatars.empty()) return null;
        let top = null;
        for (let i = 0; i < avatars.size(); i++) {
            let av = avatars.get(i);
            if (!av) continue;
            let r = av.bounds();
            if (r.width() < 60 || r.height() < 60) continue;
            if (r.centerX() < 0 || r.centerY() < 0) continue;
            if (r.top < minTop) continue;
            if (!top || r.top < top.bounds().top) top = av;
        }
        return top;
    },

    sendAtText(who, content) {
        if (!className("EditText").exists()) {
            this.switchToTextInput();
            sleep(500);
        }

        let input = className("EditText").findOnce();
        if (input) {
            input.click();
            sleep(200);

            let mentionInserted = false;

            // 1. Trigger Mention List (JUST "@")
            // User feedback: Inputting full "@Name" fails to trigger list. Must be just "@".
            input.setText("@");
            sleep(1500); // Wait for list popup

            // 2. Select User from List
            // The list should now be visible (e.g. "Select User" popup)
            // We search for the text of the username `who`

            // Try to find the text node strictly
            let match = text(who).visibleToUser(true).findOne(2000);

            if (!match) {
                // Try "Contains" if exact match fails
                match = textContains(who).visibleToUser(true).findOne(1000);
            }

            if (match) {
                console.log("Found mention candidate: " + match.text());
                let rect = match.bounds();
                // Safety Check for Click
                if (rect.centerX() < 0 || rect.centerY() < 0) {
                    console.error("Invalid bounds for mention match: " + rect);
                } else {
                    // Try clicking the item container (parent) first for better hit rate
                    // If parent is the ListView/RecyclerView, don't click it!
                    let p = match.parent();
                    if (p && !p.className().includes("RecyclerView") && !p.className().includes("ListView")) {
                        let pr = p.bounds();
                        click(pr.centerX(), pr.centerY());
                    } else {
                        click(rect.centerX(), rect.centerY());
                    }

                    // CRITICAL: Wait for WeChat to convert "@Tink" text into "[BlueBlock]"
                    sleep(1000);
                    mentionInserted = true;
                }
            } else {
                console.log("Mention list match failed for: " + who + ", searching then picking first candidate");
                // 对方设了群昵称时：@ 列表主名是群昵称、"昵称: <微信名>" 在副行，
                // 按微信名精确匹配失败。先用搜索框按微信名过滤，再点第一个成员行。
                // 注意：不能再用 text(who) 匹配，否则会撞到搜索框里刚输入的同名文字。
                let searchBar = text("搜索").findOne(1000);
                if (searchBar) {
                    let sb = searchBar.bounds();
                    click(sb.centerX(), sb.centerY());
                    sleep(500);
                    setText(who);
                    sleep(1200);
                }

                let firstCandidate = this.findFirstMentionCandidate(who);
                if (firstCandidate) {
                    // 向上找可点击的行容器，点不到行就点节点本身
                    let target = firstCandidate;
                    let p = firstCandidate.parent();
                    for (let up = 0; up < 4 && p; up++) {
                        let cn = String(p.className() || "");
                        if (cn.indexOf("RecyclerView") > -1 || cn.indexOf("ListView") > -1) break;
                        if (p.clickable && p.clickable()) { target = p; break; }
                        p = p.parent();
                    }
                    let rr = target.bounds();
                    console.log("Clicking mention candidate row at [" + rr.centerX() + "," + rr.centerY() + "]");
                    click(rr.centerX(), rr.centerY());
                    sleep(1000);
                    mentionInserted = true;
                } else {
                    console.log("No mention candidate found after search for: " + who);
                }
            }

            if (!mentionInserted) {
                console.log("Fallback to plain group text send for: " + who);
                input.setText(content);
                sleep(500);
            } else {
                // 3. Append Content via Paste
                // [Fix] Add a leading space manually.
                setClip(" " + content);
                sleep(200);

                // Re-focus input if needed
                input.click();
                sleep(200);

                if (!input.paste()) {
                    let r = input.bounds();
                    longClick(r.centerX(), r.centerY());
                    sleep(800);
                    let pasteBtn = text("粘贴").findOnce();
                    if (pasteBtn) pasteBtn.click();
                }
                sleep(500);
            }

            // 4. Send
            let btn = className("Button").text("发送").findOnce();
            if (btn) {
                btn.click();
                return true;
            }
        }
        return false;
    },

    /**
     * 发送自定义表情
     * @param {string} name 
     * @param {number} index 
     */
    sendCustomEmoji(name, index) {
        let keyboard = className("ImageButton").desc("键盘").findOnce()
        if (!keyboard) {
            let btn = className("ImageButton").desc("表情").findOne(1000)
            if (btn) {
                btn.click()
            }
        }
        let search = className("ImageView").desc("搜索表情").findOne(1000)
        if (search) {
            search.parent().click()
            // 改为检测输入框，而不是 "精选表情" 这种可能不存在的 title
            let edit = className("EditText").findOne(5000)
            if (edit) {
                // 模拟点击输入框以获取焦点
                edit.click();
                sleep(500);
                edit.setText(name)

                // 等待搜索结果加载
                sleep(2000);
                let searchBarBottom = edit.bounds().bottom;

                // 1. 尝试找 ImageView，移除 clickable(true) 限制
                // 只要在输入框下面足够远的位置（避免误点标签栏）
                let emojis = className("ImageView").find().filter(item => {
                    let b = item.bounds();
                    return b.top > searchBarBottom + 50 && b.width() > 50 && b.height() > 50;
                });

                // 2. 如果找不到符合条件的 ImageView，尝试找 RecyclerView (结果列表) 的子view
                if (emojis.length === 0) {
                    let list = className("RecyclerView").findOne(2000);
                    if (list) {
                        let children = list.children();
                        if (children && children.length > 0) {
                            // 将 AutoJS Collection 转换为数组以便通用处理
                            children.forEach(c => emojis.push(c));
                        }
                    }
                }

                if (emojis.length > 0) {
                    if (!index) {
                        index = 0
                    }
                    // 确保 index 不越界
                    if (index >= emojis.length) index = 0;

                    let rect = emojis[index].bounds()
                    click(rect.centerX(), rect.centerY())
                    return true
                }
            }
        }
        back()
        return false
    },

    /**
     * 发送图片
     * @param {array} index 相册中的图片索引
     * @param {boolean} source 是否发送原图
     * 
     * @returns boolean
     */
    sendPhoto(index, source) {
        if (this.isChat() && this.openChatTools()) {
            let album = className("TextView").text("相册").findOne(5000)
            if (album) {
                let rect = album.parent().bounds();
                click(rect.centerX(), rect.centerY())
                let preview = className("TextView").text("预览").findOne(5000)
                if (preview) {
                    if (source) {
                        click("原图")
                    }
                    const photos = className("CheckBox").depth(12).find()
                    if (photos.nonEmpty()) {
                        let has = false
                        for (let i in index) {
                            if (photos[i]) {
                                has = true
                                photos[i].click()
                                sleep(500)
                            }
                        }
                        if (has) {
                            click('发送')
                            return true
                        } else {
                            back()
                        }
                    }
                }
            }
        }
        return false
    },

    /**
     * 发送视频 (默认发送相册最新的一项)
     * @returns boolean
     */
    sendVideo() {
        // Reuse sendPhoto logic logic effectively, checking the first item
        // Video and Photo are mixed in Album.
        return this.sendPhoto([0], false);
    },

    /**
     * 接收新的好友请求
     * 
     * @returns boolean
     */
    receiveNewFriendRequest() {
        if (this.setCurrentTab(1)) {
            let menu = text("新的朋友").findOnce()
            if (menu) {
                let rect = menu.bounds()
                click(rect.centerX(), rect.centerY())
                sleep(random(500, 1000))
                return true
            }
        }
        return false
    },

    /**
     * 接收聊天窗口的好友请求(删的好友)
     * 
     * @returns boolean
     */
    receiveOldFriendRequest() {
        let has = text("对方还不是你的朋友").findOnce()
        if (has) {
            let rect = has.bounds()
            click(rect.centerX(), rect.centerY())
            sleep(random(500, 1000))
            let contact = text("添加到通讯录").findOnce()
            if (contact) {
                let rect2 = contact.bounds()
                click(rect2.centerX(), rect2.centerY())
                sleep(random(500, 1000))
                text("完成").click()
                return true
            }
        }
        return false
    },

    /**
     * 是否在主界面
     * 
     * @returns boolean
     */
    isHome() {
        return this.getCurrentTab() === 0
    },

    /**
     * 是否在聊天界面
     * 
     * @returns boolean
     */
    isChat() {
        return className("ImageButton").descContains("切换").exists()
    },

    /**
     * 是否是群聊
     * 
     * @returns boolean
     */
    isGroupChat() {
        return className("TextView").depth(21).exists()
    },

    /**
     * 是否是公众号
     * 
     * @returns boolean
     */
    isOfficialAccount() {
        return desc("公众号").exists()
    },

    /**
     * 是否是公众号
     * 
     * @returns boolean
     */
    isServiceAccount() {
        return desc("服务号").exists()
    },

    /**
     * 是否是企微
     * 
     * @returns boolean
     */
    isWorkAccount() {
        return className("TextView").depth(10).exists()
    },

    /**
     * 是否是服务通知
     * 
     * @returns boolean
     */
    isServiceNotice() {
        return desc("更多").exists()
    },

    /**
     * 获取当前聊天窗口标题
     * 
     * @returns string
     */
    getTitle() {
        // 策略1: 查找“返回”按钮旁边的文本
        let backBtn = desc("返回").findOnce();
        if (backBtn) {
            let parent = backBtn.parent();
            if (parent) {
                // 遍历同级节点
                let views = parent.find(className("TextView"));
                for (let i = 0; i < views.size(); i++) {
                    let t = views.get(i).text();
                    // 排除空文本和数字（通常是未读数）
                    if (t && t.length > 0 && !t.match(/^\d+$/)) {
                        return t;
                    }
                }
            }
        }

        // 策略2: 顶部区域扫描
        let titleView = className("TextView").boundsInside(0, 0, device.width, 200).find();
        for (let i = 0; i < titleView.size(); i++) {
            let t = titleView.get(i).text();
            // 排除系统状态栏时间等
            if (t && t.length > 0 && !t.match(/^\d+:\d+$/) && t !== "微信") {
                // 排除 "返回" 文本本身（如果有）
                if (t === "返回") continue;
                return t;
            }
        }

        return "Unknown";
    },

    /**
     * 获取聊天消息
     * 
     * @returns [MessageObject]
     */
    getMessages() {
        let messages = [];
        let list = classNameContains("RecyclerView").depth(17).findOnce()
        if (list) {
            let recents = list.children()
            recents.forEach((item) => {
                messages.push(new MessageObject(item))
            });
        }
        return messages
    },

    /**
     * 获取会话标题 (当前界面顶部标题)
     */
    getChatTitle() {
        let titles = className("TextView").find();
        for (let i = 0; i < titles.size(); i++) {
            let t = titles.get(i);
            let rect = t.bounds();
            if (rect.top >= 0 && rect.bottom < 200 && t.text().length > 0) {
                if (t.text() === "返回" || t.text().includes("消息") || t.text().includes("(")) continue;
                return t.text();
            }
        }
        return null;
    },

    /**
     * 获取会话列表条目标题 (列表扫描用)
     */
    getSessionTitle(item) {
        if (!item) return "";
        let tvs = item.find(className("TextView"));
        if (tvs && tvs.size() > 0) {
            for (let i = 0; i < tvs.size(); i++) {
                let t = tvs.get(i).text();
                if (!t) continue;
                if (t.match(/^\d+$/) && t.length < 4) continue;
                if (t.match(/\d+:\d+/) || t.match(/昨天/) || t.match(/星期/)) continue;
                return t.trim();
            }
        }
        return "";
    },

    /**
     * 获取聊天界面最后一条有效的对方消息
     * @returns {object|null} { text: string, type: string, sender: string }
     */
    /**
     * 获取当前会话中，自上一条“自己发的消息”之后的所有好友消息 (批量)
     * @param {boolean} [isGroupChatHint=false]
     * @returns {Array<object> & {selfBoundaryKey?: string}} List of message objects
     */
    getRecentMessages(isGroupChatHint) {
        // 加载重试统一由 readAndDispatch 负责，避免每轮重试再串行阻塞 2s + 1s。
        const list = className("RecyclerView").findOnce() || className("ListView").findOnce()
        if (!list) return []

        let isGroupChatNow = isGroupChatHint === true || this.isGroupChat()
        let allItems = list.children()
        let messages = []

        if (allItems && allItems.size() > 0) {
            for (let i = allItems.size() - 1; i >= 0; i--) {
                let item = allItems.get(i)
                if (!item) continue

                let head = item.findOne(className("ImageView").descContains("头像"))
                if (!head) {
                    let textViews = item.find(className("TextView"))
                    if (textViews.size() > 0) {
                        let t = textViews.get(0).text()
                        if (isTimestampText(t)) {
                            console.log(">> Reached Timestamp Separator [" + t + "], stopping scan.")
                            break
                        }
                    }
                    continue
                }

                if (head.desc() === "头像") {
                    console.log("Skipping message with incomplete avatar desc")
                    continue
                }

                let headRect = head.bounds()
                let isSelf = headRect.left > device.width / 2
                if (isSelf) {
                    messages.selfBoundaryKey = getUiNodeIdentity(item)
                    break
                }

                let senderName = head.desc().replace("头像", "")
                let tvs = item.find(className("TextView"))
                let startIndex = getMessageTextStartIndex(tvs, head.desc(), isGroupChatNow, headRect)

                let textParts = []
                for (let j = startIndex; j < tvs.size(); j++) {
                    let t = tvs.get(j)
                    let txt = t.text().trim()

                    if (t.bounds().height() <= 20 || txt.length === 0) continue
                    if (isTimestampText(txt)) continue
                    if (txt === senderName || senderName.indexOf(txt) > -1) continue
                    if (/^.+\(\d+\)$/.test(txt) && txt.length < 20) {
                        console.log(">> Filtered Group Title Pattern: [" + txt + "]")
                        continue
                    }

                    textParts.push(txt)
                }

                let messageObject = new MessageObject(item)
                // 公众号文章卡片(含被引用的卡片)：其封面/缩略图会命中下面的图片信号，
                // 必须先排除，否则"群里引用/分享的公众号消息"会被误判成图片走读图路径。
                // 卡片本身由下方 card 字段(标题节点 b3o)处理。
                let isOfficialCard = messageObject.isOfficialCard()
                let hasPhoto = messageObject.isPhoto() && !isOfficialCard
                let quotedImage = messageObject.hasQuotedImage()
                // 图片引用信号：desc含"图片" 或 存在引用缩略图节点(id h25)。
                // 不用宽松 hasPhoto，因为头像也会被算成图片导致误判文字消息。
                let hasStrongPhoto = !isOfficialCard && (messageObject.hasStrongPhoto() || quotedImage)
                let quotedCardTitleNode = messageObject.getQuotedCardTitleNode()
                let quotedCardTitle = quotedCardTitleNode ? (quotedCardTitleNode.text() || "").trim() : ""
                let quotedCardRect = quotedCardTitleNode ? quotedCardTitleNode.bounds() : null
                if (textParts.length === 0 && !hasPhoto) continue

                let cachedQuoteImagePath = null
                let cachedQuotedCardUrl = null
                let structured = buildStructuredMessage(textParts, hasPhoto, function () {
                    if (cachedQuoteImagePath !== null) return cachedQuoteImagePath
                    cachedQuoteImagePath = messageObject.savePhotoAndGetPath()
                    return cachedQuoteImagePath
                }, hasStrongPhoto, function () {
                    if (cachedQuotedCardUrl !== null) return cachedQuotedCardUrl

                    if (!quotedCardRect || !quotedCardTitle || quotedCardRect.width() < 40 || quotedCardRect.height() < 20) {
                        console.warn("[quote-card] no clickable title node for quoted card: " + String(quotedCardTitle || "").substring(0, 30))
                        return null
                    }

                    console.log("[quote-card] try capture url for quoted title: " + quotedCardTitle.substring(0, 30))
                    console.log("[quote-card] open quoted card by title: " + quotedCardTitle.substring(0, 30))
                    cachedQuotedCardUrl = openCardAndCopyUrl(quotedCardRect, quotedCardTitle)
                    return cachedQuotedCardUrl
                }, quotedCardTitle)

                if (structured.quote && structured.quote.card) {
                    console.log("[quote-card] detected quoted card title: " + String(structured.quote.card.title || "").substring(0, 30))
                }

                // 公众号文章卡片：挂 card 字段，captureUrl 懒加载取原始链接
                let card = null
                let cardTitleNode = messageObject.getCardTitleNode()
                let cardTitle = cardTitleNode ? (cardTitleNode.text() || "").trim() : ""
                if (cardTitleNode && cardTitle) {
                    let cardRect = cardTitleNode.bounds()
                    let cardDigest = messageObject.getCardDigest()
                    card = {
                        title: cardTitle,
                        digest: cardDigest,
                        captureUrl: function () { return openCardAndCopyUrl(cardRect, cardTitle) }
                    }
                }

                // 语音消息：挂 voice 字段，captureText 懒加载触发微信"转文字"
                let voice = null
                let voiceRect = messageObject.isVoice()
                if (voiceRect) {
                    let shownTranscript = messageObject.getVoiceTranscript()
                    voice = {
                        transcript: shownTranscript,
                        captureText: function () { return transcribeVoiceMessage(voiceRect) }
                    }
                    // 语音气泡里的"时长"不是消息内容：用已显示的转写覆盖，未转写则清空(交 dispatch 触发转写)
                    structured.text = shownTranscript || ""
                    structured.rawText = shownTranscript || ""
                    structured.mainText = shownTranscript || ""
                }

                messages.unshift({
                    text: structured.text,
                    rawText: structured.rawText,
                    mainText: structured.mainText,
                    quote: structured.quote,
                    hasImage: structured.hasImage,
                    imageKind: structured.imageKind,
                    captureImage: structured.captureImage,
                    card: card,
                    voice: voice,
                    sender: senderName,
                    nodeKey: getUiNodeIdentity(item),
                    rect: item.bounds(),
                    headRect: head.bounds()
                })
            }
        }
        return messages
    },

    getLatestMessage() {
        // [Fix] Also apply Strict Container Search for getLatestMessage
        let list = className("RecyclerView").findOne(2000);
        if (!list) list = className("ListView").findOne(1000);
        if (!list) return null;

        let isGroupChatNow = this.isGroupChat();
        let allItems = list.children();
        let lastFriendMsg = null;

        if (allItems && allItems.size() > 0) {
            // 从下往上找
            for (let i = allItems.size() - 1; i >= 0; i--) {
                let item = allItems.get(i);

                // 找头像
                let head = item.findOne(className("ImageView").descContains("头像"));
                if (!head) continue;

                // 判断头像位置 (左=朋友, 右=自己)
                let headRect = head.bounds();
                if (headRect.left > device.width / 2) {
                    continue; // 忽略自己
                }

                // 找内容
                let tv = null;
                let tvs = item.find(className("TextView"));

                // [Fix] In group chats, the first TextView might be the user's nickname.
                // We try to identify the actual message body.
                let startIndex = getMessageTextStartIndex(tvs, head.desc(), isGroupChatNow, headRect);

                // 过滤掉时间 (通常很小)
                for (let j = startIndex; j < tvs.size(); j++) {
                    let t = tvs.get(j);
                    // 气泡内的文字通常在这个 Item 的中间区域
                    if (t.bounds().height() > 20 && t.text().length > 0) {
                        tv = t;
                        break;
                    }
                }

                if (tv) {
                    let senderName = head.desc();
                    // Clean up "头像" suffix if present
                    if (senderName.indexOf("头像") > -1) {
                        senderName = senderName.replace("头像", "");
                    }

                    lastFriendMsg = {
                        text: tv.text(),
                        sender: senderName,
                        rect: item.bounds(),
                        headRect: head.bounds() // Export avatar bounds for long-click mention
                    };
                    break;
                }
            }
        }
        return lastFriendMsg;
    },

    /**
     * 分享视频到指定会话 (解决多线程并发文件混淆问题)
     * 使用 Android Intent 直接调起微信分享界面，指定通过 FileURI 发送特定文件。
     */
    shareVideoTo(path, who) {
        try {
            // [Fix] Android 7.0+ FileUriExposedException Bypass
            // This is a common hack in AutoJS to allow passing file:// URIs in Intents
            importClass(android.os.StrictMode);
            var builder = new StrictMode.VmPolicy.Builder();
            StrictMode.setVmPolicy(builder.build());

            // [Fix] Properly create URI
            var file = new java.io.File(path);
            var uri = android.net.Uri.fromFile(file);

            app.startActivity({
                action: "android.intent.action.SEND",
                type: "video/*",
                packageName: "com.tencent.mm",
                className: "com.tencent.mm.ui.tools.ShareImgUI",
                extras: {
                    "android.intent.extra.STREAM": uri
                }
            });

            // 2. 等待 "选择" 界面出现
            // 根据截图优化：标题 "选择一个聊天"，按钮 "+ 创建新的聊天"
            // 策略：检测标题、搜索框、或特定的列表头
            let prepared = text("选择一个聊天").findOne(5000)
                || text("创建新的聊天").findOne(5000)
                || text("最近聊天").findOne(5000)
                || textMatches(/.*选择.*/).findOne(5000)
                || className("ListView").findOne(5000);

            if (!prepared) {
                console.error("Share UI did not open (Timeout)");
                return false;
            }

            // 3. 搜索目标用户
            sleep(500);

            // 策略A: 直接在当前屏幕找 (最近聊天)
            // 也就是截图中看到的 "hhh", "Tink" 等
            let directTarget = text(who).visibleToUser(true).findOne(1000);
            if (directTarget) {
                console.log("Found target directly: " + who);
                click(directTarget.bounds().centerX(), directTarget.bounds().centerY());
            } else {
                // 策略B: 点击搜索
                // 截图中是顶部的一个搜索栏，里面有 "🔍 搜索"
                let searchBtn = text("搜索").findOne(2000)
                    || desc("搜索").findOne(2000)
                    || className("TextView").textContains("搜索").findOne(2000);

                if (searchBtn) {
                    click(searchBtn.bounds().centerX(), searchBtn.bounds().centerY());
                    sleep(1000);
                    setText(who);
                    sleep(1500);

                    // 搜索结果列表
                    let match = text(who).visibleToUser(true).findOne(3000) || textStartsWith(who).visibleToUser(true).findOne(3000);
                    if (match) {
                        click(match.bounds().centerX(), match.bounds().centerY());
                    } else {
                        console.error("Target not found in share search: " + who);
                        back(); sleep(500); back();
                        return false;
                    }
                } else {
                    console.error("Cannot find Search button in Share UI");
                    return false;
                }
            }

            sleep(500);
            let sendBtn = text("发送").findOne(3000) || className("Button").text("发送").findOne(3000) || textMatches("发送.*").findOne(2000);

            if (sendBtn && sendBtn.click()) {
                sleep(500);
                // 只能确认点击提交，不能据此确认对方已收到。
                return String(currentPackage()) === this.package;
            }
        } catch (e) {
            console.error("ShareVideoTo Error: " + e);
        }
        return false;
    },

    /**
     * 分享图片到指定会话 (Intent 方式)
     * 与 shareVideoTo 类似，但使用 image/* MIME 类型
     */
    shareImageTo(path, who) {
        try {
            // [Fix] Android 7.0+ FileUriExposedException Bypass
            importClass(android.os.StrictMode);
            var builder = new StrictMode.VmPolicy.Builder();
            StrictMode.setVmPolicy(builder.build());

            var file = new java.io.File(path);
            var uri = android.net.Uri.fromFile(file);

            app.startActivity({
                action: "android.intent.action.SEND",
                type: "image/*",
                packageName: "com.tencent.mm",
                className: "com.tencent.mm.ui.tools.ShareImgUI",
                extras: {
                    "android.intent.extra.STREAM": uri
                }
            });

            // Wait for share UI
            let prepared = text("选择一个聊天").findOne(5000)
                || text("创建新的聊天").findOne(5000)
                || text("最近聊天").findOne(5000)
                || textMatches(/.*选择.*/).findOne(5000)
                || className("ListView").findOne(5000);

            if (!prepared) {
                console.error("Share UI did not open (Timeout)");
                return false;
            }

            sleep(500);

            // Try to find target directly
            let directTarget = text(who).visibleToUser(true).findOne(1000);
            if (directTarget) {
                console.log("Found target directly: " + who);
                click(directTarget.bounds().centerX(), directTarget.bounds().centerY());
            } else {
                // Search for target
                let searchBtn = text("搜索").findOne(2000)
                    || desc("搜索").findOne(2000)
                    || className("TextView").textContains("搜索").findOne(2000);

                if (searchBtn) {
                    click(searchBtn.bounds().centerX(), searchBtn.bounds().centerY());
                    sleep(1000);
                    setText(who);
                    sleep(1500);

                    let match = text(who).visibleToUser(true).findOne(3000) || textStartsWith(who).visibleToUser(true).findOne(3000);
                    if (match) {
                        click(match.bounds().centerX(), match.bounds().centerY());
                    } else {
                        console.error("Target not found in share search: " + who);
                        back(); sleep(500); back();
                        return false;
                    }
                } else {
                    console.error("Cannot find Search button in Share UI");
                    return false;
                }
            }

            sleep(500);
            let sendBtn = text("发送").findOne(3000) || className("Button").text("发送").findOne(3000) || textMatches("发送.*").findOne(2000);

            if (sendBtn) {
                sendBtn.click();
                sleep(500);
                return true;
            }
        } catch (e) {
            console.error("ShareImageTo Error: " + e);
        }
        return false;
    }
}

const MessageObject = function (UIObject) {
    this.UIObject = UIObject

    /**
     * 获取所有文字
     * 
     * @returns [string]
     */
    this.getText = function () {
        let msgs = []
        let views = this.UIObject.find(className("TextView"))
        if (views.nonEmpty()) {
            views.forEach(item => {
                msgs.push(item.text())
            })
            if (this.isPhoto()) {
                msgs.push("图片")
            }
        }
        return msgs
    }

    /**
     * 获取聊天文字消息
     * 
     * @returns [string]
     */
    this.getMessage = function () {
        let msg1 = this.UIObject.findOne(className("TextView").depth(22))
        let msg2 = this.UIObject.findOne(className("TextView").depth(23))
        if (msg1) {
            return msg1.text()
        }
        if (msg2) {
            return msg2.text()
        }
        return ""
    }

    /**
     * 获取昵称
     * 
     * @returns string
     */
    this.getUser = function () {
        let avatar = this.UIObject.findOne(className("ImageView").depth(21)) || this.UIObject.findOne(className("ImageView").depth(22))
        if (avatar) {
            let user = avatar.desc()
            return user.replace("头像", "")
        }
        return ""
    }

    /**
     * 获取时间
     * 
     * @returns string
     */
    this.getTime = function () {
        let dt = this.UIObject.findOne(className("TextView").depth(19))
        if (dt) {
            return dt.text()
        }
        return ""
    }

    /**
     * 是否语音消息：是则返回语音气泡可点区域 bounds，否则 null。
     * 微信 8.0.39 语音气泡带无障碍描述含"语音"，并显示时长(如 3" / 12'')。识别特征需真机校准。
     *
     * @returns {object|null}
     */
    this.isVoice = function () {
        if (!this.UIObject) return null
        let v = this.UIObject.findOne(descContains("语音"))
        if (v) {
            let p = v.parent()
            return p ? p.bounds() : v.bounds()
        }
        let tvs = this.UIObject.find(className("TextView"))
        if (tvs && tvs.nonEmpty()) {
            for (let i = 0; i < tvs.size(); i++) {
                let t = tvs.get(i)
                let txt = (t.text() || "").trim()
                if (/^\d+\s*(''|"|″|秒)$/.test(txt)) {
                    let p = t.parent()
                    return p ? p.bounds() : t.bounds()
                }
            }
        }
        return null
    }

    /**
     * 若语音已"转文字"且转写文本内联显示，读出返回；否则 ""。
     * 启发式(需真机校准)：本条消息内非时长、非时间戳的最长文本。
     *
     * @returns string
     */
    this.getVoiceTranscript = function () {
        if (!this.UIObject) return ""
        let tvs = this.UIObject.find(className("TextView"))
        if (!tvs || !tvs.nonEmpty()) return ""
        let best = ""
        for (let i = 0; i < tvs.size(); i++) {
            let txt = (tvs.get(i).text() || "").trim()
            if (!txt) continue
            if (/^\d+\s*(''|"|″|秒)$/.test(txt)) continue
            if (isTimestampText(txt)) continue
            if (txt.length > best.length) best = txt
        }
        return best
    }

    this.getImageNodes = function () {
        let nodes = []
        if (!this.UIObject) return nodes

        let directPhoto = this.UIObject.find(descContains("图片"))
        if (directPhoto && directPhoto.nonEmpty()) {
            directPhoto.forEach(item => nodes.push(item))
        }

        let imageViews = this.UIObject.find(className("ImageView"))
        if (imageViews && imageViews.nonEmpty()) {
            imageViews.forEach(item => {
                if (!item) return
                let desc = item.desc() || ""
                let rect = item.bounds()
                if (desc.indexOf("头像") > -1) return
                if (rect.width() < 36 || rect.height() < 36) return
                if (rect.centerX() <= 0 || rect.centerY() <= 0) return
                if (nodes.indexOf(item) === -1) {
                    nodes.push(item)
                }
            })
        }

        return nodes
    }

    /**
     * 是否是图片
     *
     * @returns boolean
     */
    this.isPhoto = function () {
        return this.getPhotoNode() != null
    }

    /**
     * 是否有"强图片信号"（无障碍描述含"图片"）。
     * 用于区分图片引用 vs 文字引用，避免装饰性 ImageView 造成误判。
     *
     * @returns boolean
     */
    this.hasStrongPhoto = function () {
        if (!this.UIObject) return false
        let directPhoto = this.UIObject.find(descContains("图片"))
        return !!(directPhoto && directPhoto.nonEmpty())
    }

    /**
     * 引用图片缩略图节点（微信 8.0.39 里 id 为 h25 的小缩略图容器）。
     * 这是"引用了一张图片"最可靠的信号——文字消息不含该节点。
     * 注意：id 是混淆产物，可能随微信版本变化。
     *
     * @returns UiObject | null
     */
    this.getQuotedImageNode = function () {
        if (!this.UIObject) return null
        return this.UIObject.findOne(id("h25"))
    }

    this.hasQuotedImage = function () {
        return this.getQuotedImageNode() != null
    }

    /**
     * 被引用的公众号/链接卡片标题节点。
     * 你抓到的微信控件值为 b3g；它对应的是"引用区里的卡片标题"，
     * 与直接分享卡片的 b3o 不是同一个节点。
     *
     * @returns UiObject | null
     */
    this.getQuotedCardTitleNode = function () {
        if (!this.UIObject) return null
        return this.UIObject.findOne(id("b3g"))
    }

    /**
     * 公众号文章卡片：标题节点 id b3o、摘要预览节点 id b2z(微信 8.0.39)。
     * 标题节点存在即判定这条消息是一张公众号文章卡片。
     * 注意：id 是混淆产物，可能随微信版本变化。
     */
    this.getCardTitleNode = function () {
        if (!this.UIObject) return null
        return this.UIObject.findOne(id("b3o"))
    }

    this.isOfficialCard = function () {
        return this.getCardTitleNode() != null
    }

    this.getCardDigest = function () {
        if (!this.UIObject) return ""
        let n = this.UIObject.findOne(id("b2z"))
        return n ? (n.text() || "") : ""
    }

    this.getPhotoNode = function () {
        // 引用图片：优先点引用缩略图本身，避免误点到头像/装饰图
        let quoted = this.getQuotedImageNode()
        if (quoted) return quoted

        let nodes = this.getImageNodes()
        if (nodes.length === 0) return null

        let selected = null
        let selectedArea = 0
        for (let i = 0; i < nodes.length; i++) {
            let node = nodes[i]
            let rect = node.bounds()
            let area = rect.width() * rect.height()
            if (!selected || area > selectedArea) {
                selected = node
                selectedArea = area
            }
        }

        return selected
    }

    this.savePhotoAndGetPath = function () {
        let photo = this.getPhotoNode()
        if (!photo) return null

        function tapNode(node) {
            if (!node) return false
            try {
                if (node.click && node.click()) return true
            } catch (e) {
            }
            try {
                let rect = node.bounds()
                click(rect.centerX(), rect.centerY())
                return true
            } catch (e) {
            }
            return false
        }

        function findSaveAction() {
            return text("保存图片").findOnce()
                || textContains("保存图片").findOne(800)
                || text("保存").findOnce()
                || textContains("保存").findOne(800)
                || descContains("保存").findOne(800)
                || className("FrameLayout").depth(20).drawingOrder(4).findOnce()
        }

        function findFullscreenImageRect() {
            let imageViews = className("ImageView").find()
            let selected = null
            let selectedArea = 0
            for (let i = 0; i < imageViews.size(); i++) {
                let item = imageViews.get(i)
                if (!item) continue
                let desc = item.desc() || ""
                if (desc.indexOf("头像") > -1) continue
                let rect = item.bounds()
                let area = rect.width() * rect.height()
                if (rect.width() < device.width * 0.35 || rect.height() < device.height * 0.2) continue
                if (area > selectedArea) {
                    selected = rect
                    selectedArea = area
                }
            }
            return selected
        }

        function longPressPoint(x, y) {
            console.log("[vchat] Long press image at: " + x + "," + y)
            try {
                if (typeof press === "function") {
                    return !!press(x, y, 1800)
                }
                longClick(x, y)
                return true
            } catch (e) {
                console.warn("[vchat] Long press failed: " + e)
                return false
            }
        }

        let beforeState = captureSavedImageState()
        let startedAt = new Date().getTime()
        let opened = false

        try {
            let target = photo.parent() || photo
            let thumbRect = target.bounds ? target.bounds() : photo.bounds()
            click(thumbRect.centerX(), thumbRect.centerY())
            opened = true
            sleep(1500)

            let fullscreenRect = findFullscreenImageRect()
            if (fullscreenRect) {
                longPressPoint(fullscreenRect.centerX(), fullscreenRect.centerY())
            } else {
                longPressPoint(parseInt(device.width / 2), parseInt(device.height / 2))
            }
            sleep(1600)

            let save = findSaveAction()
            if (!save) {
                console.warn("[vchat] Save image action not found")
                return null
            }

            tapNode(save.parent && save.parent() ? save.parent() : save)

            for (let i = 0; i < 12; i++) {
                sleep(500)
                let savedPath = findLatestSavedImagePath(beforeState, startedAt)
                if (savedPath) {
                    return savedPath
                }
            }
        } catch (e) {
            console.error("[vchat] Save photo failed: " + e)
        } finally {
            if (opened) {
                for (let i = 0; i < 3; i++) {
                    if (isChatScreen()) break
                    back()
                    sleep(500)
                }
            }
        }

        return null
    }

    /**
     * 保存图片
     *
     * @returns boolean
     */
    this.savePhoto = function () {
        return !!this.savePhotoAndGetPath()
    }

    /**
     * 提取图片中的文字
     * 
     * @returns string
     */
    this.getPhotoText = function () {
        let ocrs = []
        let photo = this.UIObject.findOnce(descContains("图片"))
        if (photo) {
            photo.parent().click()
            sleep(random(500, 1000))
            let more = className("FrameLayout").depth(20).drawingOrder(6).findOnce()
            if (more) {
                more.click()
                sleep(random(500, 1000))
                let ocr = text("提取文字").findOnce()
                if (ocr) {
                    ocr.parent().parent().click()
                    let ts = className("TextView").depth(18).find()
                    if (ts.nonEmpty()) {
                        ts.forEach(item => {
                            ocrs.push(item.text())
                        })
                        back()
                    }
                }
            }
            back()
        }
        return ocrs.join("")
    }

    /**
     * 是否是好友发送
     * 
     * @returns boolean
     */
    this.isFriend = function () {
        let avatar = this.UIObject.findOne(className("ImageView").depth(21))
        if (avatar) {
            let rect = avatar.bounds()
            return rect.left < 50
        }
        return false
    }

    /**
     * 是否是红包
     * 
     * @returns boolean
     */
    this.isRedPacket = function () {
        let redpacket = this.UIObject.find(textContains("红包"))
        return redpacket.nonEmpty()
    }
}
