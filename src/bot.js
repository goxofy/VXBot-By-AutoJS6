
import vchat from './modules/vchat.js';

function normalizeSessionName(name) {
    return (name || "").replace(/\(\d+\)$/, "").trim();
}

function normalizeDedupeText(value) {
    return String(value || "").replace(/\s+/g, " ").trim();
}

function isWhitelistedSession(sessionName, whitelist) {
    if (!whitelist || whitelist.length === 0) return true;

    var normalizedSessionName = normalizeSessionName(sessionName);
    for (var i = 0; i < whitelist.length; i++) {
        var target = normalizeSessionName(whitelist[i]);
        if (normalizedSessionName === target || normalizedSessionName.indexOf(target) > -1) {
            return true;
        }
    }

    return false;
}

function getAllTexts(item) {
    var texts = [];
    if (!item) return texts;
    var views = item.find(textMatches(".+"));
    for (var i = 0; i < views.size(); i++) {
        var t = views.get(i).text();
        if (t) texts.push(t);
    }
    return texts;
}

function getAllDescs(item) {
    var descs = [];
    if (!item) return descs;
    var views = item.find(descMatches(".+"));
    for (var i = 0; i < views.size(); i++) {
        var d = views.get(i).desc();
        if (d) descs.push(d);
    }
    return descs;
}

function snapshotReplyTask(ctx, reply) {
    ctx = ctx || {};
    return {
        sessionName: ctx.sessionName || normalizeSessionName(ctx.sender),
        sender: ctx.sender || ctx.sessionName || "",
        user: ctx.user || "",
        isPrivate: ctx.isPrivate === true,
        text: ctx.text || "",
        rawText: ctx.rawText || ctx.text || "",
        quote: ctx.quote || null,
        reply: reply,
        timestamp: new Date().getTime()
    };
}

function Bot() {
    this.plugins = [];
    this.sendQueue = []; // [New] Queue for outgoing messages
    this.videoCleanup = [];
    this.uiLock = false; // [New] Global UI Lock
    this.sessionDedupeStates = {};
}

Bot.prototype.register = function (plugin) {
    this.plugins.push(plugin);
};

Bot.prototype.start = function (config) {
    config = config || {};
    this.polling = config.polling || false;
    this.interval = config.interval || 5000;
    this.whitelist = config.whitelist || [];
    this.mentionString = config.mentionString || ""; // [Fix] Assign mentionString from config!
    this.sendQueue = [];
    this.uiLock = false;
    this.sessionDedupeStates = {};
    // [Thread Safety] Locks for shared state accessed by polling/plugin/sender threads
    this.queueLock = threads.lock();
    this.generationLock = threads.lock();
    this.asyncMode = config.asyncMode === undefined ? true : config.asyncMode; // Default to True default (Async)
    this.voiceEnabled = config.voiceEnabled !== false; // 语音转文字，默认开启
    // [Defer] 用户正在使用手机时暂缓发送，避免抢屏幕；有最大保持时长上限，避免饿死
    this.deferWhenUserActive = config.deferWhenUserActive === true;
    this.sendMaxHoldMs = (config.sendMaxHoldSeconds || 90) * 1000;
    this._sendHoldSince = 0;

    this.uiLock = false;
    var self = this;

    console.log("Bot Mode: " + (this.asyncMode ? "Async (Producer-Consumer)" : "Sync (Blocking)"));

    // 1. Notification Listener 
    vchat.onMessage(function (notice) {
        threads.start(function () {
            self.handleNotification(notice);
        });
    });

    // 2. Sender Loop (Consumer)
    threads.start(function () {
        while (true) {
            self.processSendQueue();
            sleep(1000);
        }
    });

    // 3. Polling Loop (Producer)
    if (this.polling) {
        threads.start(function () {
            while (true) {
                // If busy (Sending or In-App), wait
                if (self.uiLock) {
                    sleep(1000);
                    continue;
                }

                // Respect User's Tab
                var currentTab = vchat.getCurrentTab();
                if (currentTab > 0) {
                    sleep(self.interval);
                    continue;
                }

                var sessionList = vchat.getSessionList();
                if (sessionList && !vchat.isChat()) {
                    var unreads = vchat.getUnreadSession();
                    if (unreads && unreads.length > 0) {
                        for (var i = 0; i < unreads.length; i++) {
                            if (self.uiLock) break;

                            var item = unreads[i];
                            var allTexts = getAllTexts(item);
                            var allDescs = getAllDescs(item);
                            var allContent = allTexts.concat(allDescs);

                            // Badge Validation Logic (Same as before)
                            var isBadgeLike = false;
                            if (allContent.length === 0) isBadgeLike = true;
                            if (allContent.length === 1 && allContent[0].match(/^(\d+|\d+\+)$/)) isBadgeLike = true;

                            if (isBadgeLike) {
                                // Try climbing up
                                var parent = item.parent();
                                if (parent) {
                                    item = parent;
                                    allContent = getAllTexts(item).concat(getAllDescs(item));
                                }
                            }

                            var matchName = "Unknown";
                            var matchTarget = "";
                            for (var k = 0; k < allContent.length; k++) {
                                var txt = allContent[k];
                                if (!txt) continue;
                                if (txt.match(/^\d+$/) && txt.length < 4) continue;
                                if (txt.match(/^[0-9:]+$/)) continue;
                                if (txt.match(/昨天|星期/)) continue;
                                matchName = txt;
                                break;
                            }
                            if (matchName === "Unknown" && allContent.length > 0) matchName = allContent[0];

                            // Whitelist
                            var isAllowed = isWhitelistedSession(matchName, self.whitelist);

                            // AtMe Check
                            var isAtMe = false;
                            for (var c = 0; c < allContent.length; c++) {
                                if (allContent[c].indexOf("有人@我") > -1) {
                                    isAtMe = true;
                                    break;
                                }
                            }

                            if (isAllowed) {
                                console.log(">> Async Poll: Reading session [" + matchName + "]");
                                self.uiLock = true;
                                try {
                                    var rect = item.bounds();
                                    click(rect.centerX(), rect.centerY());
                                    self.readPolledSession(matchName, isAtMe);
                                    if (!vchat.finish(true)) console.warn("[Poll] 未确认返回微信首页");

                                    // Robust: Break to rescan
                                    break;
                                } catch (e) {
                                    console.error("Poll Error: " + e);
                                    vchat.finish();
                                } finally {
                                    self.uiLock = false;
                                }
                            }
                        }
                    }
                }
                sleep(self.interval);
            }
        });
    }

    setInterval(function () { }, 10000);
};

Bot.prototype.getSessionDedupeState = function (sessionName) {
    var key = normalizeSessionName(sessionName);
    if (!this.sessionDedupeStates[key]) {
        this.sessionDedupeStates[key] = {
            generation: 0,
            pendingSend: false,
            lastBoundaryKey: "",
            nextImageId: 1,
            lastImageSnapshot: []
        };
    }
    return this.sessionDedupeStates[key];
};

Bot.prototype.markSessionSendSucceeded = function (sessionName, sendType) {
    var key = normalizeSessionName(sessionName);
    if (!key) return;

    if (this.generationLock) this.generationLock.lock();
    try {
        var state = this.getSessionDedupeState(key);
        state.pendingSend = true;
    } finally {
        if (this.generationLock) this.generationLock.unlock();
    }

    console.log("[Dedupe] Waiting for new self boundary after " + (sendType || "send") + ": " + key);
};

Bot.prototype.observeSessionBoundary = function (sessionName, boundaryKey) {
    var key = normalizeSessionName(sessionName);
    if (!key || !boundaryKey) return;

    var advanced = false;
    var generation = 0;
    if (this.generationLock) this.generationLock.lock();
    try {
        var state = this.getSessionDedupeState(key);
        if (state.lastBoundaryKey !== boundaryKey) {
            state.lastBoundaryKey = boundaryKey;
            if (state.pendingSend) {
                state.generation += 1;
                state.pendingSend = false;
                state.nextImageId = 1;
                state.lastImageSnapshot = [];
                advanced = true;
            }
        }
        generation = state.generation;
    } finally {
        if (this.generationLock) this.generationLock.unlock();
    }

    if (advanced) {
        console.log("[Dedupe] Observed new self boundary, generation advanced: " + key + " -> " + generation);
    }
};

Bot.prototype.buildImageStructuralSignature = function (msg) {
    msg = msg || {};
    var quote = msg.quote || null;
    return JSON.stringify([
        normalizeDedupeText(msg.sender),
        msg.imageKind || "unknown",
        normalizeDedupeText(msg.mainText || msg.text),
        normalizeDedupeText(msg.rawText),
        quote ? (quote.type || "") : "",
        quote ? normalizeDedupeText(quote.sender) : "",
        quote ? normalizeDedupeText(quote.text) : ""
    ]);
};

Bot.prototype.assignInboundDedupeKeys = function (sessionName, msgs) {
    var normalizedSession = normalizeSessionName(sessionName);
    var occurrences = {};

    if (this.generationLock) this.generationLock.lock();
    try {
        var state = this.getSessionDedupeState(normalizedSession);
        var previous = state.lastImageSnapshot || [];
        var usedPrevious = {};
        var current = [];

        for (var i = 0; i < msgs.length; i++) {
            var msg = msgs[i];
            if (!msg || msg.hasImage !== true) continue;

            var signature = this.buildImageStructuralSignature(msg);
            var occurrence = (occurrences[signature] || 0) + 1;
            occurrences[signature] = occurrence;
            var nodeKey = String(msg.nodeKey || "");
            var imageId = 0;

            // 优先用相邻两次扫描中的同一无障碍节点对齐；节点重建时再按结构+出现序号对齐。
            for (var pi = 0; pi < previous.length; pi++) {
                if (usedPrevious[pi]) continue;
                var old = previous[pi];
                if (nodeKey && old.nodeKey === nodeKey && old.signature === signature) {
                    imageId = old.imageId;
                    usedPrevious[pi] = true;
                    break;
                }
            }
            if (!imageId) {
                for (var fi = 0; fi < previous.length; fi++) {
                    if (usedPrevious[fi]) continue;
                    var fallback = previous[fi];
                    if (fallback.signature === signature && fallback.occurrence === occurrence) {
                        imageId = fallback.imageId;
                        usedPrevious[fi] = true;
                        break;
                    }
                }
            }
            if (!imageId) {
                imageId = state.nextImageId++;
            }

            current.push({
                nodeKey: nodeKey,
                signature: signature,
                occurrence: occurrence,
                imageId: imageId
            });
            msg.dedupeKey = "image|" + encodeURIComponent(normalizedSession) +
                "|g=" + state.generation +
                "|id=" + imageId;
        }

        state.lastImageSnapshot = current;
    } finally {
        if (this.generationLock) this.generationLock.unlock();
    }
};

/**
 * 轮询点击未读会话后，等聊天页就绪再读取；复查直接使用第二次的结果。
 * @param {string} matchName
 * @param {boolean} isAtMe
 * @returns {void}
 */
Bot.prototype.readPolledSession = function (matchName, isAtMe) {
    var title = "";
    for (var i = 0; i < 10; i++) {
        sleep(100);
        if (!vchat.isChat()) continue;
        title = vchat.getTitle();
        if (title && title !== "Unknown") break;
    }
    if (!title || title === "Unknown") title = matchName;
    var before = this.readAndDispatch(title, isAtMe);
    if (!vchat.isChat()) return;
    sleep(300);
    if (!vchat.isChat()) return;
    var latest = vchat.getRecentMessages(/\(\d+\)$/.test(title));
    if (latest.length > before.length) {
        // 只跳过同一消息边界内能对齐的前缀，避免列表滚动后按旧长度截掉新消息。
        var seen = 0;
        if (latest.selfBoundaryKey === before.selfBoundaryKey) {
            while (seen < before.length) {
                var old = before[seen];
                var next = latest[seen];
                if (old.nodeKey !== next.nodeKey || old.sender !== next.sender ||
                    (old.rawText || old.text) !== (next.rawText || next.text)) break;
                seen++;
            }
        }
        this.dispatchMessages(title, false, latest, seen);
    }
};

/**
 * Read messages and dispatch to Async Plugins
 * @param {string} title
 * @param {boolean} isAtMe
 * @param {boolean} [afterSend=false] 发送后遇到有效的自己消息边界时不空等
 * @returns {Array<object> & {selfBoundaryKey?: string}} 过滤前的消息批次，供轮询复查使用
 */
Bot.prototype.readAndDispatch = function (title, isAtMe, afterSend) {
    if (!vchat.isChat()) return [];

    var rawTitle = String(title || "").trim();
    var isGroupChat = /\(\d+\)$/.test(rawTitle) || vchat.isGroupChat();

    // Retry Loop for loading
    var msgs = [];
    for (var t = 0; t < 5; t++) {
        msgs = vchat.getRecentMessages(isGroupChat);
        if (msgs && (msgs.length > 0 || (afterSend === true && msgs.selfBoundaryKey))) break;
        // 未读到有效列表时仍重试；最后一次之后无需再等待。
        if (t < 4) sleep(500);
    }

    this.dispatchMessages(title, isAtMe, msgs);
    return msgs || [];
};

/**
 * @param {string} title
 * @param {boolean} isAtMe
 * @param {Array<object> & {selfBoundaryKey?: string}} msgs
 * @param {number} [seen=0] 完整批次参与图片去重，只有未处理的部分派发给插件
 * @returns {void}
 */
Bot.prototype.dispatchMessages = function (title, isAtMe, msgs, seen) {
    var normalizedTitle = normalizeSessionName(String(title || "").trim());
    this.observeSessionBoundary(normalizedTitle, msgs && msgs.selfBoundaryKey);
    if (!msgs || msgs.length === 0) return;

    this.assignInboundDedupeKeys(normalizedTitle, msgs);
    if (seen) msgs = msgs.slice(seen);
    var self = this;
    var latestMsg = msgs[msgs.length - 1];
    var isPrivateChat = (normalizedTitle === latestMsg.sender || normalizedTitle.indexOf(latestMsg.sender) > -1 || latestMsg.sender.indexOf(normalizedTitle) > -1);

    // Filter Logic
    if (!isPrivateChat && this.mentionString) {
        var mentionMatched = msgs.filter(function (m) {
            // 公众号文章卡片：群里不需要 @ 也放行(由 LinkSummaryBot 处理)
            if (m.card) return true;
            var candidates = [m.rawText || "", m.text || "", m.mainText || ""];
            for (var ci = 0; ci < candidates.length; ci++) {
                if (candidates[ci].indexOf(this.mentionString) > -1) {
                    return true;
                }
            }
            return false;
        }.bind(this));

        if (mentionMatched.length > 0) {
            msgs = mentionMatched;
        } else if (isAtMe && latestMsg) {
            console.log("Mention badge detected, fallback to latest group message");
            msgs = [latestMsg];
        } else {
            console.log("Ignored batch (Strict Mention)");
            return;
        }
    }

    // Bucket Sort by Sender
    var buckets = {};
    for (var i = 0; i < msgs.length; i++) {
        var m = msgs[i];
        if (!buckets[m.sender]) buckets[m.sender] = [];
        buckets[m.sender].push(m);
    }

    // [Refactor] Process each message INDIVIDUALLY
    // This ensures "发图" and "你好" are handled by different plugins
    for (var senderName in buckets) {
        var senderMsgs = buckets[senderName];

        for (var mi = 0; mi < senderMsgs.length; mi++) {
            var msg = senderMsgs[mi];
            var rawText = msg.rawText || msg.text || "";
            var mainText = msg.mainText || msg.text || "";

            var cleanText = mainText;
            if (this.mentionString) {
                function escapeRegExp(string) {
                    return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                }
                var escapedMention = escapeRegExp(this.mentionString);
                var re = new RegExp(escapedMention + "[\\s\\u2005]*", "g");
                cleanText = cleanText.replace(re, "").trim();
            }

            if ((!cleanText || cleanText.length === 0) && !msg.hasImage && !msg.card && !msg.voice) continue;

            // 语音消息：还没有文本(未转写)时，触发微信"转文字"拿转写文本，当普通文字处理
            if (msg.voice && (!cleanText || cleanText.length === 0)) {
                if (!this.voiceEnabled) continue;
                var transcript = msg.voice.transcript || msg.voice.captureText();
                transcript = (transcript || "").trim();
                if (!transcript) {
                    console.log(">> Voice message: empty transcript, skip");
                    continue;
                }
                cleanText = transcript;
                rawText = transcript;
                mainText = transcript;
            }

            var displayText = cleanText || (msg.card ? "[公众号卡片]" : (msg.voice ? "[语音]" : "[图片]"));
            console.log(">> Dispatching [" + senderName + "] Msg " + (mi + 1) + ": [" + displayText.substring(0, 50) + "...]");

            var context = {
                sessionName: normalizedTitle,
                isPolling: true,
                text: cleanText,
                rawText: rawText,
                mainText: cleanText,
                quote: msg.quote || null,
                hasImage: msg.hasImage === true,
                imageKind: msg.imageKind || null,
                captureImage: msg.captureImage || null,
                card: msg.card || null,
                voice: msg.voice || null,
                dedupeKey: msg.dedupeKey || null,
                messageKey: senderName + ":" + msg.rect.top + ":" + msg.rect.bottom + ":" + (displayText || "[图片]"),
                markSendSucceeded: function (sendType) {
                    self.markSessionSendSucceeded(normalizedTitle, sendType);
                },
                sender: title,
                user: senderName,
                isPrivate: isPrivateChat,
                headRect: null,
                rect: msg.rect,
                vchat: vchat
            };

            // Dispatch to plugins - first accepting plugin wins FOR THIS MESSAGE
            for (var j = 0; j < this.plugins.length; j++) {
                var plugin = this.plugins[j];

                if (this.asyncMode && plugin.handleAsync) {
                    console.log("  -> Trying Async Plugin: " + plugin.name);
                    var accepted = plugin.handleAsync(context, function (ctx, replyText) {
                        console.log("Async Work Done. Enqueuing Reply: " + (typeof replyText === 'string' ? replyText : "[object Object]"));
                        self.queueLock.lock();
                        try {
                            self.sendQueue.push(snapshotReplyTask(ctx, replyText));
                        } finally {
                            self.queueLock.unlock();
                        }
                    });

                    if (accepted) {
                        console.log("  -> Accepted by: " + plugin.name);
                        break; // This message is handled, move to next message
                    }
                } else {
                    console.log("  -> Trying Sync Plugin: " + plugin.name);
                    try {
                        if (plugin.handle(context)) {
                            sleep(1000);
                            break;
                        }
                    } catch (e) {
                        // Ignore sync plugin errors
                    }
                }
            }
        }
    }
};

/**
 * Push to Send Queue
 */
Bot.prototype.enqueueReply = function (ctx, replyText) {
    this.queueLock.lock();
    try {
        this.sendQueue.push(snapshotReplyTask(ctx, replyText));
    } finally {
        this.queueLock.unlock();
    }
};

/**
 * Process Send Queue (Consumer)
 */
Bot.prototype.isUserActive = function () {
    // 简单稳健的代理信号：屏幕亮即视为用户可能在用手机
    try {
        return typeof device !== 'undefined' && device.isScreenOn && device.isScreenOn();
    } catch (e) {
        return false;
    }
};

/**
 * 分享按钮点击不等于微信已读完文件。复用发送循环延迟回收，避免每个视频挂一个休眠线程。
 * @returns {void}
 */
Bot.prototype.cleanupSharedVideos = function () {
    while (this.videoCleanup.length && this.videoCleanup[0].after <= Date.now()) {
        var item = this.videoCleanup.shift();
        try {
            if (files.exists(item.path) && files.remove(item.path)) media.scanFile(item.path);
        } catch (e) {
            console.error("[VideoBot] Cleanup failed: " + e);
        }
    }
};

Bot.prototype.processSendQueue = function () {
    this.cleanupSharedVideos();
    if (this.uiLock) return; // Wait for UI available

    // [Defer] 用户活跃(屏幕亮)且有待发消息时暂缓发送；超过最大保持时长则强制发送，避免饿死
    if (this.deferWhenUserActive && this.sendQueue.length > 0) {
        if (this.isUserActive()) {
            var nowTs = new Date().getTime();
            if (!this._sendHoldSince) this._sendHoldSince = nowTs;
            if (nowTs - this._sendHoldSince < this.sendMaxHoldMs) return;
            console.warn("[Defer] 已达最大保持时长，忽略用户活跃强制发送");
        } else {
            this._sendHoldSince = 0;
        }
    }

    var taskItem = null;

    // [Thread Safety] Locking
    this.queueLock.lock();
    try {
        if (this.sendQueue.length > 0) {
            taskItem = this.sendQueue.shift();
        }
    } finally {
        this.queueLock.unlock();
    }

    if (!taskItem) return; // Nothing to process

    // Determine the structure of the task item
    var task;
    if (taskItem.task && taskItem.data) { // From handleAsync callback
        task = taskItem.task;
        task.reply = taskItem.data; // Add reply to task context for consistency
    } else { // From enqueueReply
        task = taskItem;
    }

    console.log("Processing Send Task for: " + task.sessionName);

    this.uiLock = true;
    try {
        vchat.openApp(); // Ensure in app

        // [Fix] Strip group member count suffix like "(2)" from session name
        // WeChat displays "hhh(2)" in chat title but search requires just "hhh"
        var cleanSessionName = task.sessionName.replace(/\(\d+\)$/, "").trim();

        // Send logic
        var replyData = task.reply;

        // Normalize string reply to object
        if (typeof replyData === 'string') {
            replyData = { type: 'text', content: replyData };
        }

        // [Optimization] For image/video, use Intent sharing directly from home screen
        // No need to enter the session first - Intent handles target selection
        if (replyData.type === 'video') {
            console.log("Sending Video via Share Intent (Safe): " + replyData.path);

            // [Thread Safety Fix] Use Intent Sharing
            // Share to the SESSION (group or private chat), not to task.user
            // task.user is the sender WITHIN the chat, not the chat itself
            var success = vchat.shareVideoTo(replyData.path, cleanSessionName);
            if (!success) {
                console.error("Failed to share video to: " + cleanSessionName);
            } else {
                this.markSessionSendSucceeded(cleanSessionName, "video");
                this.videoCleanup.push({ path: replyData.path, after: Date.now() + 120000 });
            }

            // 微信意外退出时，不在其他应用里连续按返回。
            if (String(currentPackage()) === vchat.package) vchat.finish();
            else device.cancelKeepingAwake();

        } else if (replyData.type === 'image') {
            console.log("Sending Image via Share Intent (Safe): " + replyData.path);

            // Use Intent Sharing for images (same as video)
            var success = vchat.shareImageTo(replyData.path, cleanSessionName);
            if (!success) {
                console.error("Failed to share image to: " + cleanSessionName);
            } else {
                this.markSessionSendSucceeded(cleanSessionName, "image");
                // Cleanup after sending
                var fileToDelete = replyData.path;
                threads.start(function () {
                    sleep(5000);
                    files.remove(fileToDelete);
                    media.scanFile(fileToDelete);
                    console.log("[ImageBot] Cleaned up file: " + fileToDelete);
                });
            }

            vchat.finish();

        } else {
            // Text Mode - need to enter session first
            console.log("Searching for session: " + cleanSessionName);
            var success = vchat.openUserSession(cleanSessionName);
            if (!success) {
                console.error("Failed to find session: " + task.sessionName + ". Dropping message.");
                return;
            }

            // Text Sending:
            var finalText = replyData.content || "";

            // [Feature] Add original message reference
            // Format:
            //   - Quote + user message: Re: <user_msg>  / <quoted_content>  - <quoted_sender>
            //   - Quote only: Re: <quoted_content>  - <quoted_sender>
            //   - Normal message: Re: <content>
            var sourceText = task.text || task.rawText;
            if (sourceText && finalText) {
                var userMessage = null;
                var quotedContent = null;
                var quotedSender = null;
                var quote = task.quote || null;

                if (quote) {
                    userMessage = task.text || "";
                    quotedSender = quote.sender || "";
                    if (quote.type === 'image') {
                        quotedContent = quote.text || "[图片]";
                    } else {
                        quotedContent = quote.text || "";
                    }
                } else if (task.rawText && task.rawText !== task.text) {
                    var fullMatch = task.rawText.match(/^(.+?)\s+(.+?)[：:]\s*(.+)$/);
                    if (fullMatch) {
                        userMessage = fullMatch[1].trim();
                        quotedSender = fullMatch[2].trim();
                        quotedContent = fullMatch[3].trim();
                    } else {
                        var simpleMatch = task.rawText.match(/^(.+?)[：:]\s*(.+)$/);
                        if (simpleMatch) {
                            quotedSender = simpleMatch[1].trim();
                            quotedContent = simpleMatch[2].trim();
                        }
                    }
                }

                var rePrefix;
                if (userMessage && quotedSender && quotedContent) {
                    var truncatedUser = userMessage.length > 20 ? userMessage.substring(0, 20) + "..." : userMessage;
                    var truncatedQuote = quotedContent.length > 15 ? quotedContent.substring(0, 15) + "..." : quotedContent;
                    rePrefix = "Re: " + truncatedUser + "  /  " + truncatedQuote + " - " + quotedSender;
                } else if (quotedSender && quotedContent) {
                    var truncatedQuote = quotedContent.length > 30 ? quotedContent.substring(0, 30) + "..." : quotedContent;
                    rePrefix = "Re: " + truncatedQuote + " - " + quotedSender;
                } else {
                    var truncatedMsg = sourceText.length > 30 ? sourceText.substring(0, 30) + "..." : sourceText;
                    rePrefix = "Re: " + truncatedMsg;
                }

                finalText = rePrefix + "\n------------------------------\n" + finalText;
            }

            var sendSuccess;
            if (!task.isPrivate && task.user) {
                console.log("Sending Native @ Mention to: " + task.user);
                sendSuccess = vchat.sendAtText(task.user, finalText);
            } else {
                sendSuccess = vchat.sendText(finalText);
            }
            var sentAt = new Date().getTime();
            if (sendSuccess) {
                this.markSessionSendSucceeded(cleanSessionName, "text");
            } else {
                console.error("Failed to send text to: " + cleanSessionName);
            }

            // [Fix] Recheck for new messages after sending feedback
            // This ensures we don't miss messages sent while we were sending
            if (vchat.isChat()) {
                sleep(500);
                var title = vchat.getTitle();
                console.log("Rechecking for new messages in: " + title);
                this.readAndDispatch(title, false, sendSuccess === true);
            }

            var recheckedAt = new Date().getTime();
            var homeReached = vchat.finish(true, cleanSessionName);
            var finishedAt = new Date().getTime();
            console.log("[SendTiming] postSend=" + (finishedAt - sentAt) + "ms" +
                ", recheck=" + (recheckedAt - sentAt) + "ms" +
                ", returnHome=" + (finishedAt - recheckedAt) + "ms" +
                ", sent=" + (sendSuccess === true) + ", home=" + homeReached);
            if (!homeReached) console.warn("[SendTiming] 未确认返回微信首页，停止快速返回以避免误退");
        }

    } catch (e) {
        console.error("Send Error: " + e);
        vchat.finish();
    } finally {
        this.uiLock = false;
    }
};

/**
 * Handle Notification (Legacy/Quick path)
 * Maybe also route to Async? Yes for consistency.
 */
Bot.prototype.handleNotification = function (notice) {
    if (this.uiLock) return;

    this.uiLock = true;
    try {
        vchat.openApp();
        if (vchat.openUnreadSession()) {
            // Logic similar to readAndDispatch but extracting from 'msgs'
            // For simplicity, reuse readAndDispatch logic by waiting for messages
            // But we need to know Title.
            var title = vchat.getTitle();
            this.readAndDispatch(title, false);
            vchat.finish();
        }
    } catch (e) {
        console.error("Notice Error: " + e);
    } finally {
        this.uiLock = false;
    }
};

export { Bot };
