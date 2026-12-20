// --- 消息渲染模块 ---

// NovelAI 自动生图队列（避免同时发出大量请求）
const _naiAutoGenQueue = [];
let _naiAutoGenRunning = false;
// 标记：仅新消息触发自动生图，历史消息加载时不触发
let _naiAutoGenNewMsgIds = new Set();
function appendChatBubble(container, bubble) {
    const previous = container.lastElementChild;
    if (bubble.classList.contains('debug-thought-visible') && previous?.classList.contains('debug-thought-visible')) {
        const previousRequestId = previous.dataset.replyRequestId;
        const nextRequestId = bubble.dataset.replyRequestId;
        const previousTime = Number(previous.dataset.debugTimestamp);
        const nextTime = Number(bubble.dataset.debugTimestamp);
        const sameReply = previousRequestId && nextRequestId
            ? previousRequestId === nextRequestId
            : previousTime > 0 && nextTime > 0 && Math.abs(nextTime - previousTime) < 60000;
        const previousBody = previous.querySelector('.debug-thought-body');
        const nextBody = bubble.querySelector('.debug-thought-body');
        if (sameReply && previousBody && nextBody) {
            while (nextBody.firstChild) previousBody.appendChild(nextBody.firstChild);
            previous.dataset.debugTimestamp = bubble.dataset.debugTimestamp;
            return previous;
        }
    }
    container.appendChild(bubble);
    return bubble;
}
async function _naiAutoGenProcess() {
    if (_naiAutoGenRunning) return;
    _naiAutoGenRunning = true;
    while (_naiAutoGenQueue.length > 0) {
        const task = _naiAutoGenQueue.shift();
        try {
            await task();
        } catch (e) {
            console.error('[NovelAI AutoGen Queue] 任务出错:', e);
        }
    }
    _naiAutoGenRunning = false;
}

function formatTimeDividerIM(timestamp) {
    const d = new Date(timestamp), now = new Date();
    const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const week = '周' + '日一二三四五六'[d.getDay()];
    const dayStart = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const days = Math.round((dayStart(now) - dayStart(d)) / 86400000);
    if (days === 0) return `今天 ${time}`;
    if (days === 1) return `昨天 ${time}`;
    if (days > 1 && days < 7) return `${week} ${time}`;
    if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日 ${week} ${time}`;
    return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${time}`;
}

// 中间时间戳：第一条、跨天、或者离上一条时间戳满 10 分钟（一直在聊也会出）
const OVO_TIME_DIVIDER_GAP = 10 * 60 * 1000;
function ovoTimeDividerIds(list) {
    const ids = new Set();
    let lastDivider = 0, prevTime = 0;
    (list || []).forEach(m => {
        if (!m) return;
        const t = Number(m.timestamp) || 0;
        const newDay = !prevTime || new Date(t).toDateString() !== new Date(prevTime).toDateString();
        if (!lastDivider || newDay || t - lastDivider >= OVO_TIME_DIVIDER_GAP) { ids.add(m); if (m.id) ids.add(m.id); lastDivider = t; }
        prevTime = t;
    });
    return ids;
}
function ovoTimeDividerElement(timestamp) {
    const el = document.createElement('div');
    el.className = 'message-wrapper system-notification time-divider';
    el.innerHTML = `<div class="system-notification-bubble" style="background-color: transparent; color: #999; font-size: 12px; padding: 2px 8px;">${formatTimeDivider(timestamp)}</div>`;
    // 给对话框美化用的 iMessage 写法（今天 07:38 / 周五 09:06 / 7月10日 周五 09:06），默认不显示
    el.firstChild.dataset.im = formatTimeDividerIM(timestamp);
    return el;
}
// 新消息追加时用：这条要不要带时间戳
function ovoNeedsTimeDivider(chat, message) {
    const list = typeof ovoDisplayHistory === 'function' ? ovoDisplayHistory(chat) : chat.history;
    const ids = ovoTimeDividerIds(list);
    return ids.has(message) || (!!message.id && ids.has(message.id));
}

// 根据时间戳格式设置生成时间字符串
function formatTimestampByFormat(timestamp, chat) {
    const d = new Date(timestamp);
    const fmt = chat.timestampFormat || 'hm';
    if (fmt === 'hms') {
        return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    }
    if (fmt === 'ymd') {
        return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}`;
    }
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// 界面上实际显示的那串消息（去掉收纳的节点和隐藏的动态旁白）。分页、聊天地图跳转都按这个算位置。
function ovoDisplayHistory(chat) {
    // 节点系统：过滤掉已收纳节点的消息
    let displayHistory = chat.history;
    if (currentChatType === 'private' && chat.nodes) {
        const archivedNodeIds = new Set(chat.nodes.filter(n => n.status === 'archived').map(n => n.id));
        if (archivedNodeIds.size > 0) {
            let currentArchivedNodeId = null;
            displayHistory = chat.history.filter(m => {
                // 如果消息本身带有 nodeId 且该节点已被收纳，直接过滤掉（包括 start 和 end 边界消息）
                if (m.nodeId && archivedNodeIds.has(m.nodeId)) {
                    return false;
                }
                
                // 兼容旧逻辑：处理没有 nodeId 的普通消息，通过 start/end 边界来判断
                if (m.isNodeBoundary) {
                    if (m.nodeAction === 'start' && archivedNodeIds.has(m.nodeId)) {
                        currentArchivedNodeId = m.nodeId;
                        return false;
                    }
                    if (m.nodeAction === 'end' && m.nodeId === currentArchivedNodeId) {
                        currentArchivedNodeId = null;
                        return false;
                    }
                }
                if (currentArchivedNodeId) return false;
                return true;
            });
        }
    }
    if (currentChatType === 'private' && !chat.momentsSettings?.showActivityNarration) displayHistory = displayHistory.filter(message => !message.isMomentsActivity);

    return displayHistory;
}

// 一条消息在列表里的全部节点（上下文分隔、时间戳、气泡、节点摘要），renderMessages 和翻页器局部重画共用
function ovoAppendMessageNodes(fragment, chat, displayHistory, dividerIds, msg, historyIndex) {
    const contextDivider = currentChatType === 'private' ? window.OvoCacheMode?.dividerFor(chat, msg) : null;
    if (contextDivider) fragment.appendChild(contextDivider);
    if (dividerIds.has(msg)) fragment.appendChild(ovoTimeDividerElement(msg.timestamp));

    let isContinuous = false;
    
    let invisibleRegex;
    if (chat.showStatusUpdateMsg) {
        invisibleRegex = /\[.*?(?:接收|退回).*?的转账\]|\[.*?(?:接收|退还).*?的亲属卡\]|\[.*?(?:冻结|解冻|收回)了(?:给.*?的)?亲属卡\]|\[.*?调整(?:给.*?的)?亲属卡额度为：.*?\]|\[.*?已接收礼物\]|\[system:.*?\]|\[.*?邀请.*?加入了群聊\]|\[.*?修改群名为：.*?\]|\[system-display:.*?\]|\[.*?同意了.*?的代付请求\]|\[.*?拒绝了.*?的代付请求\]|\[avatar-action:.*?\]|<thinking>[\s\S]*?<\/thinking>|^<thinking>[\s\S]*/;
    } else {
        invisibleRegex = /\[.*?(?:接收|退回).*?的转账\]|\[.*?(?:接收|退还).*?的亲属卡\]|\[.*?(?:冻结|解冻|收回)了(?:给.*?的)?亲属卡\]|\[.*?调整(?:给.*?的)?亲属卡额度为：.*?\]|\[.*?更新状态为：.*?\]|\[.*?已接收礼物\]|\[system:.*?\]|\[.*?邀请.*?加入了群聊\]|\[.*?修改群名为：.*?\]|\[system-display:.*?\]|\[.*?同意了.*?的代付请求\]|\[.*?拒绝了.*?的代付请求\]|\[avatar-action:.*?\]|<thinking>[\s\S]*?<\/thinking>|^<thinking>[\s\S]*/;
    }

    const isSystemMsg = /\[system:.*?\]|\[system-display:.*?\]/.test(msg.content) || msg.isNodeBoundary || msg.type === 'poke';
    
    if (!isSystemMsg) {
        let prevMsg = null;
        let currentIndexInHistory = historyIndex;
        
        for (let i = currentIndexInHistory - 1; i >= 0; i--) {
            const candidate = displayHistory[i];
            // 跳过隐藏的上下文消息（如角色自知消息），不影响连续消息判断
            if (candidate.hiddenFromDisplay || candidate.isNodeBoundary || candidate.type === 'poke') continue;
            if (!invisibleRegex.test(candidate.content)) {
                prevMsg = candidate;
                break;
            }
        }

        if (prevMsg) {
            const currentSender = msg.role === 'user' ? 'user' : (msg.senderId || 'assistant');
            const prevSender = prevMsg.role === 'user' ? 'user' : (prevMsg.senderId || 'assistant');
            
            const timeGap = msg.timestamp - prevMsg.timestamp;
            const isTimeClose = timeGap < 10 * 60 * 1000;

            if (currentSender === prevSender && isTimeClose) {
                isContinuous = true;
            }
        }
    }

    const bubble = createMessageBubbleElement(msg, isContinuous);
    if (bubble) {
        appendChatBubble(fragment, bubble);
        
        // 节点系统：渲染独立摘要
        if (msg.nodeSummary) {
            // 判断是否是连续带有相同摘要的最后一条消息
            let isLastSummaryMsg = true;
            let currentIndexInHistory = historyIndex;
            
            // 往后找下一条可见消息
            for (let i = currentIndexInHistory + 1; i < displayHistory.length; i++) {
                const nextMsg = displayHistory[i];
                // 跳过隐藏消息
                if (nextMsg.hiddenFromDisplay || nextMsg.isNodeBoundary || (nextMsg.isThinking && !window.OvoThinkingLive?.enabled() && nextMsg.thinkingDisplay !== 'summary' && nextMsg.thinkingDisplay !== 'detail')) continue;
                
                // 如果下一条消息是同一个发送者，且带有相同的摘要，则当前消息不是最后一条
                const currentSender = msg.role === 'user' ? 'user' : (msg.senderId || 'assistant');
                const nextSender = nextMsg.role === 'user' ? 'user' : (nextMsg.senderId || 'assistant');
                
                if (currentSender === nextSender && nextMsg.nodeSummary === msg.nodeSummary) {
                    isLastSummaryMsg = false;
                }
                break; // 只看下一条可见消息
            }

            if (isLastSummaryMsg) {
                const summaryText = db.nodeSummaryText || '摘要';
                const summaryWrapper = document.createElement('div');
                const roleClass = msg.role === 'user' ? 'sent' : 'received';
                summaryWrapper.className = `message-wrapper system-notification independent-summary-wrapper ${roleClass}`;
                summaryWrapper.style.margin = '10px 0';
                
                const summaryEl = document.createElement('div');
                summaryEl.className = 'node-summary-container independent-summary';
                summaryEl.style.maxWidth = '90%';
                
                summaryEl.innerHTML = `
                    <div class="node-summary-toggle">
                        <span class="node-summary-star spin">☆</span>
                        <span>${DOMPurify.sanitize(summaryText)}</span>
                    </div>
                    <div class="node-summary-content" style="display:none;">${DOMPurify.sanitize(msg.nodeSummary)}</div>
                `;
                summaryEl.querySelector('.node-summary-toggle').addEventListener('click', () => {
                    const content = summaryEl.querySelector('.node-summary-content');
                    content.style.display = content.style.display === 'none' ? 'block' : 'none';
                });
                
                summaryWrapper.appendChild(summaryEl);
                fragment.appendChild(summaryWrapper);
            }
        }
    }
}

function renderMessages(isLoadMore = false, forceScrollToBottom = false) {
    const chat = (currentChatType === 'private') ? db.characters.find(c => c.id === currentChatId) : db.groups.find(g => g.id === currentChatId);
    if (!chat || !chat.history) return;
    const oldScrollHeight = messageArea.scrollHeight;
    
    const displayHistory = ovoDisplayHistory(chat);
    const totalMessages = displayHistory.length;
    
    // 确保 MESSAGES_PER_PAGE 存在
    const pageSize = (typeof MESSAGES_PER_PAGE !== 'undefined') ? MESSAGES_PER_PAGE : 20;

    const end = totalMessages - (currentPage - 1) * pageSize;
    const start = Math.max(0, end - pageSize);
    const messagesToRender = displayHistory.slice(start, end);
    if (!isLoadMore && !window.InteractiveMessages) messageArea.innerHTML = '';
    const fragment = document.createDocumentFragment();
    
    const dividerIds = ovoTimeDividerIds(displayHistory);

    messagesToRender.forEach((msg, index) => ovoAppendMessageNodes(fragment, chat, displayHistory, dividerIds, msg, start + index));
    const existingLoadBtn = document.getElementById('load-more-btn');
    if (existingLoadBtn) existingLoadBtn.remove();
    const existingLoadNewerBtn = document.getElementById('load-newer-btn');
    if (existingLoadNewerBtn) existingLoadNewerBtn.remove();
    if (isLoadMore) ovoTagPage(fragment.children, currentPage);
    if (window.InteractiveMessages) window.InteractiveMessages.commit(messageArea, fragment, isLoadMore);
    else messageArea.prepend(fragment);
    if (!isLoadMore) {
        ovoTagPage(messageArea.children, currentPage);
        ovoBottomPage = currentPage;
    }
    
    if (totalMessages > currentPage * pageSize) {
        const loadMoreButton = document.createElement('button');
        loadMoreButton.id = 'load-more-btn';
        loadMoreButton.className = 'load-more-btn';
        loadMoreButton.textContent = '加载更早的消息';
        messageArea.prepend(loadMoreButton);
    }
    // 当不在最新页时，显示"加载更新的消息"按钮
    if (currentPage > 1) {
        const loadNewerButton = document.createElement('button');
        loadNewerButton.id = 'load-newer-btn';
        loadNewerButton.className = 'load-more-btn';
        loadNewerButton.textContent = '加载更新的消息';
        messageArea.appendChild(loadNewerButton);
    }
    ovoToggleJumpLatest(currentPage > 1);
    requestAnimationFrame(ovoLazyPaintOldBubbles);
    if (forceScrollToBottom) {
        setTimeout(() => {
            messageArea.scrollTop = messageArea.scrollHeight;
        }, 0);
    } else if (isLoadMore) {
        // 临时禁用平滑滚动以防止位置跳动
        messageArea.style.scrollBehavior = 'auto';
        messageArea.scrollTop = messageArea.scrollHeight - oldScrollHeight;
        // 恢复平滑滚动 (使用 setTimeout 确保渲染周期完成)
        setTimeout(() => {
            messageArea.style.scrollBehavior = '';
        }, 0);
        // 上面加了一页，最底下最新的那页先收起来（往下翻到底点「加载更新的消息」再接上）
        ovoTrimNewestPage();
    }
}

// 往上翻时页面上最多留几页（一页 50 条）。气泡一多，每加一页浏览器都要把整页重新排一遍，
// 留得越多越慢，两百轮往上就卡。超过了就把离屏幕最远的那一页从页面上拿掉（只是不显示，记录不动）。
const OVO_MAX_LIVE_PAGES = 6;
var ovoBottomPage = 1; // 页面上最新的那一页；1 就是最新消息还在页面上

function ovoTagPage(nodes, page) {
    for (const el of Array.from(nodes)) {
        if (el.nodeType !== 1 || el.id === 'load-more-btn' || el.id === 'load-newer-btn') continue;
        el.dataset.ovoPage = String(page);
    }
}

function ovoWindowBusy() {
    // 正在回复时最底下有在长的气泡和思考，不动它
    return (typeof isGenerating !== 'undefined' && isGenerating) || !!messageArea.querySelector(':scope > .ovo-think-live');
}

function ovoTrimNewestPage() {
    while (messageArea && currentPage - ovoBottomPage + 1 > OVO_MAX_LIVE_PAGES && !ovoWindowBusy()) {
        if (!ovoTrimPage(ovoBottomPage)) return;
    }
}

function ovoTrimPage(b) {
    const doomed = [];
    const kids = Array.from(messageArea.children);
    for (let i = kids.length - 1; i >= 0; i--) {
        const el = kids[i];
        if (el.id === 'load-newer-btn' || el.id === 'load-more-btn' || el.classList.contains('ovo-roll-spacer')) continue;
        const p = Number(el.dataset.ovoPage);
        if (p && p > b) break;
        doomed.push(el);
    }
    if (!doomed.length) return false;
    doomed.forEach(el => el.remove());
    ovoBottomPage = b + 1;
    return true;
}

function ovoTrimOldestPage() {
    if (!messageArea || currentPage - ovoBottomPage + 1 <= OVO_MAX_LIVE_PAGES) return;
    const t = currentPage;
    const doomed = [];
    for (const el of Array.from(messageArea.children)) {
        if (el.id === 'load-more-btn') continue;
        const p = Number(el.dataset.ovoPage);
        if (p && p < t) break;
        doomed.push(el);
    }
    if (!doomed.length) return;
    // 按留下来的第一条量位置差来补（有的浏览器自己会补一次，量实际位置就不会补两遍）
    const ref = doomed[doomed.length - 1].nextElementSibling;
    const before = ref ? ref.getBoundingClientRect().top : null;
    messageArea.style.scrollBehavior = 'auto';
    doomed.forEach(el => el.remove());
    if (ref && before != null) messageArea.scrollTop += ref.getBoundingClientRect().top - before;
    setTimeout(() => { messageArea.style.scrollBehavior = ''; }, 0);
    currentPage = t - 1;
}

// 底下收起来过的话，「加载更新的消息」把下一页接在最底下，不跳走
function ovoAppendNewerPage() {
    const chat = (currentChatType === 'private') ? db.characters.find(c => c.id === currentChatId) : db.groups.find(g => g.id === currentChatId);
    if (!chat || !chat.history) return false;
    const displayHistory = ovoDisplayHistory(chat);
    const totalMessages = displayHistory.length;
    const pageSize = (typeof MESSAGES_PER_PAGE !== 'undefined') ? MESSAGES_PER_PAGE : 20;
    const page = ovoBottomPage - 1;
    const end = totalMessages - (page - 1) * pageSize;
    const start = Math.max(0, end - pageSize);
    if (end <= start) return false;
    const fragment = document.createDocumentFragment();
    const dividerIds = ovoTimeDividerIds(displayHistory);
    displayHistory.slice(start, end).forEach((msg, index) => ovoAppendMessageNodes(fragment, chat, displayHistory, dividerIds, msg, start + index));
    ovoTagPage(fragment.children, page);
    const newerBtn = document.getElementById('load-newer-btn');
    const spacer = messageArea.querySelector(':scope > .ovo-roll-spacer');
    let ref = newerBtn && newerBtn.parentNode === messageArea ? newerBtn : null;
    if (spacer && (!ref || (spacer.compareDocumentPosition(ref) & Node.DOCUMENT_POSITION_FOLLOWING))) ref = spacer;
    messageArea.insertBefore(fragment, ref);
    ovoBottomPage = page;
    ovoTrimOldestPage();
    if (ovoBottomPage === 1 && newerBtn) newerBtn.remove();
    ovoToggleJumpLatest(currentPage > 1);
    requestAnimationFrame(() => {
        // 刚才最底下那几十条现在要收起来省排版，收的时候量一下屏幕上那条，别让它挪位置
        const top = messageArea.getBoundingClientRect().top;
        const seen = Array.from(messageArea.children).find(el => el.classList.contains('message-wrapper') && el.getBoundingClientRect().bottom > top);
        const before = seen ? seen.getBoundingClientRect().top : null;
        ovoLazyPaintOldBubbles();
        if (seen && seen.isConnected && before != null) {
            const delta = seen.getBoundingClientRect().top - before;
            if (delta) {
                messageArea.style.scrollBehavior = 'auto';
                messageArea.scrollTop += delta;
                setTimeout(() => { messageArea.style.scrollBehavior = ''; }, 0);
            }
        }
    });
    return true;
}

// 跳到很早的一页时，右下角浮一个「回到最新」，点一下直接回最新一页。
function ovoToggleJumpLatest(show) {
    const host = messageArea && messageArea.parentElement;
    if (!host) return;
    let btn = document.getElementById('ovo-jump-latest');
    if (!show) { if (btn) btn.remove(); return; }
    if (btn && btn.parentElement === host) return;
    // 只在第一次放按钮时看一眼（每翻一页都读一次会逼浏览器把整页样式重算一遍）
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    if (!btn) {
        btn = document.createElement('button');
        btn.id = 'ovo-jump-latest';
        btn.type = 'button';
        btn.textContent = '↓ 回到最新';
        btn.style.cssText = 'position:absolute;right:14px;bottom:14px;z-index:20;border:none;border-radius:18px;padding:8px 14px;font-size:13px;background:rgba(60,60,60,.78);color:#fff;box-shadow:0 2px 10px rgba(0,0,0,.15);cursor:pointer;';
        btn.addEventListener('click', () => {
            currentPage = 1;
            renderMessages(false, true);
        });
    }
    if (btn.parentElement !== host) host.appendChild(btn);
}

// 往上翻得多了气泡上千个，手机滚动会卡。离屏幕远的旧气泡交给浏览器跳过排版和绘制，
// 先量好每个气泡的真实高度写进去，跳过时高度不变，滚动条不会跳。最新 30 条不动，正在回复的气泡不受影响。
function ovoLazyPaintOldBubbles() {
    if (!messageArea || !(window.CSS && CSS.supports && CSS.supports('content-visibility', 'auto'))) return;
    const wrappers = Array.from(messageArea.children).filter(el => el.classList.contains('message-wrapper'));
    const keepLive = 30;
    // 先统一改、再统一量、最后统一写：以前每个气泡「量一下→写一下」交替做，每量一次浏览器都要把整页重新排一遍，
    // 气泡越多越慢（两百来轮以后往上翻就卡），这是之前加「矮条不跳」时带进来的
    const todo = [];
    wrappers.forEach((el, i) => {
        const lazy = el.classList.contains('ovo-lazy-paint');
        // 小苹果思维链标签这类矮条不跳：它们本来就不费排版，跳了以后 iOS 会把伸出框外的部分裁掉，往上翻就看不见了
        if (el.classList.contains('ovo-think-wrap') || i >= wrappers.length - keepLive) {
            if (lazy) { el.classList.remove('ovo-lazy-paint'); el.style.containIntrinsicSize = ''; }
            return;
        }
        if (!lazy) todo.push(el);
    });
    if (!todo.length) return;
    // 带小尾巴的气泡（一组里最后一条）不跳：跳过绘制会把伸出气泡外面的尾巴裁掉，消息一多尾巴就时有时无
    const hasTail = el => {
        const bubble = el.querySelector('.message-bubble, .voice-bubble');
        if (!bubble) return false;
        return ['::after', '::before'].some(pseudo => {
            const cs = getComputedStyle(bubble, pseudo);
            return cs.content && cs.content !== 'none' && cs.content !== 'normal' && cs.display !== 'none' && cs.visibility !== 'hidden';
        });
    };
    for (let i = todo.length - 1; i >= 0; i--) if (hasTail(todo[i])) todo.splice(i, 1);
    if (!todo.length) return;
    const heights = todo.map(el => el.getBoundingClientRect().height);
    todo.forEach((el, k) => {
        const height = heights[k];
        if (!height || height < 40) return;
        el.style.containIntrinsicSize = `auto ${Math.ceil(height)}px`;
        el.classList.add('ovo-lazy-paint');
    });
}

function loadMoreMessages() {
    currentPage++;
    renderMessages(true, false);
}

function loadNewerMessages() {
    if (ovoBottomPage > 1 && ovoBottomPage <= currentPage && ovoAppendNewerPage()) return;
    if (currentPage > 1) {
        currentPage--;
        renderMessages(false, false);
        // 滚动到顶部以便用户从上往下阅读
        const area = document.getElementById('message-area');
        if (area) area.scrollTop = 0;
    }
}

