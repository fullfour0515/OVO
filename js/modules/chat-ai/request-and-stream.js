const OVO_REPLY_IDLE_TIMEOUT_MS = 90 * 1000;
const OVO_REPLY_TOTAL_TIMEOUT_MS = 10 * 60 * 1000;
// 带工具的回合不流式，整轮想完写完才一次性回来，中间一个字节都没有，所以单独放宽
const OVO_TOOL_ROUND_IDLE_TIMEOUT_MS = 5 * 60 * 1000;

// 回复走到哪一步了。点「正在输入」小气泡会弹出来，卡住的时候好看卡在哪
function markReplyStage(text, reset = false) {
    try {
        const now = Date.now();
        const prev = reset ? null : window.__ovoReplyStage;
        window.__ovoReplyStage = { ...(prev || {}), text, at: now, startedAt: (prev && prev.startedAt) || now, done: false };
    } catch (_) { /* 诊断不影响回复 */ }
}

// Shared by request sending and token preview; preserve the existing filtering and serialization order.
function getChatRequestHistory(chat, chatType = 'private') {
    const rawLimit = Number(chat.maxMemory);
    const historyLimit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.floor(rawLimit) : 20;
    const isRequestMessage = message => message && !message.isMomentsActivity && !message.isUserNicknameNotice;
    let historySlice = (chat.history || []).filter(isRequestMessage).slice(-historyLimit);
    // 手动上下文起点：设了起点就从起点起全部发送，不再按条数滚动。
    const contextStartIndex = chatType === 'private' && window.OvoCacheMode ? window.OvoCacheMode.contextStartIndex(chat) : -1;
    if (contextStartIndex >= 0) historySlice = (chat.history || []).slice(contextStartIndex).filter(isRequestMessage);

    // 节点系统：上下文截断与记忆隔离
    if (chatType === 'private' && chat.activeNodeId && chat.nodes) {
        const activeNode = chat.nodes.find(n => n.id === chat.activeNodeId);
        if (activeNode) {
            let startIndex = -1;
            for (let i = chat.history.length - 1; i >= 0; i--) {
                const m = chat.history[i];
                if (m.isNodeBoundary && m.nodeAction === 'start' && m.nodeId === chat.activeNodeId) {
                    startIndex = i;
                    break;
                }
            }
            if (startIndex !== -1) {
                // 无论是否开启 readMemory，当前对话视口严格只保留节点内的消息
                const nodeMsgs = chat.history.slice(startIndex + 1).filter(isRequestMessage);
                historySlice = nodeMsgs.slice(-historyLimit);

                // 上下文截断 (保留摘要)
                if (activeNode.enableSummary) {
                    const summaryFloor = db.nodeSummaryFloor || 10;
                    const nodeMsgsInSlice = historySlice.filter(m => !m.isNodeBoundary);
                    if (nodeMsgsInSlice.length > summaryFloor) {
                        const msgsToSummarize = nodeMsgsInSlice.slice(0, nodeMsgsInSlice.length - summaryFloor);
                        historySlice = historySlice.map(m => {
                            if (msgsToSummarize.includes(m)) {
                                if (m.isNodeSummaryMsg) {
                                    return { ...m, content: `[过往剧情摘要：${m.content}]`, parts: [{type: 'text', text: `[过往剧情摘要：${m.content}]`}] };
                                } else if (m.nodeSummary) {
                                    // 替换为摘要消息
                                    return { ...m, content: `[过往剧情摘要：${m.nodeSummary}]`, parts: [{type: 'text', text: `[过往剧情摘要：${m.nodeSummary}]`}] };
                                } else {
                                    // 没有摘要的旧消息直接丢弃
                                    return { ...m, isContextDisabled: true };
                                }
                            }
                            return m;
                        });

                        // 去重连续的相同摘要
                        let lastSummary = null;
                        historySlice = historySlice.filter(m => {
                            if (m.content && typeof m.content === 'string' && m.content.startsWith('[过往剧情摘要：')) {
                                if (m.content === lastSummary) return false;
                                lastSummary = m.content;
                                return true;
                            }
                            lastSummary = null;
                            return true;
                        });
                    }
                }
            }
        }
    }

    // 节点系统：过滤掉已收纳节点的消息
    if (chatType === 'private' && chat.nodes) {
        const archivedNodeIds = chat.nodes.filter(n => n.status === 'archived').map(n => n.id);
        if (archivedNodeIds.length > 0) {
            let currentArchivedNodeId = null;
            historySlice = historySlice.filter(m => {
                if (m.isNodeBoundary) {
                    if (m.nodeAction === 'start' && archivedNodeIds.includes(m.nodeId)) {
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

    // 使用工具函数进行过滤（包含深度克隆、屏蔽过滤、双语修正、状态栏剔除）
    historySlice = filterHistoryForAI(chat, historySlice);
    // 「普通消息不用套格式」：他发的普通文字在上下文里去掉 [X的消息：] 外壳，相邻几条会以空行连起来，
    // 跟他现在该怎么写一致，不再从记录里学着套格式。语音、表情包等照旧带格式。
    if (chatType === 'private' && chat.plainTextReplies) {
        const wrap = /^\[[^\[\]\n]+?的消息[：:]([\s\S]*)\]$/;
        // 两边都去壳：消息本来就分了 user/assistant，壳只会教他照着套。她那边的普通文字也一样去掉。
        historySlice = historySlice.map(m => {
            if (!m || (m.role !== 'assistant' && m.role !== 'user') || typeof m.content !== 'string' || m.quote) return m;
            const match = m.content.trim().match(wrap);
            if (!match) return m;
            const parts = Array.isArray(m.parts) && m.parts.length === 1 && m.parts[0].type === 'text' ? [{ type: 'text', text: match[1] }] : m.parts;
            return { ...m, content: match[1], parts };
        });
    }
    // MCP 状态卡本身不进上下文；完成的调用换成一条简短的调用记录带进去，
    // 这样之后几轮他还知道自己真的调过什么工具、拿到了什么。
    // 返回了图片的调用（查岗截图、摄像头画面），之后几轮也把图片真正带上让他看得见；
    // 只处理最后一条珂珂消息之前的，本轮正在进行的不动。
    let lastRealUserIndex = -1;
    historySlice.forEach((m, i) => { if (m && m.role === 'user' && m.type !== 'mcp_activity' && !m.excludeFromContext) lastRealUserIndex = i; });
    historySlice = historySlice.map((m, index) => {
        const card = m && m.type === 'mcp_activity' && m.mcpActivity;
        // 编辑回复时清掉的这轮工具返回，不再进上下文
        if (!card || !['success', 'failed'].includes(card.status) || card.contextTrimmed) return m;
        // 更新前的旧卡片没有完整记录，用卡片上的摘要补一条，起码他知道自己调过
        const record = card.record || { toolName: card.toolName || card.title || '', connectionName: card.connectionName || '', args: '', ok: card.status === 'success', result: card.summary || '' };
        const { type: _type, excludeFromContext: _excluded, mcpActivity: _card, ...rest } = m;
        const args = record.args && record.args !== '{}' ? `，参数 ${record.args}` : '';
        const text = `[系统记录：这里你实际调用了工具 ${record.connectionName ? `${record.connectionName} · ` : ''}${record.toolName}${args}，${record.ok ? '返回' : '失败'}：${record.result || '（无内容）'}]`;
        const images = Array.isArray(record.images) ? record.images.filter(image => image && image.data) : [];
        if (images.length && index < lastRealUserIndex) {
            return {
                ...rest,
                role: 'user',
                content: text,
                parts: [
                    { type: 'text', text: `${text}\n[以上是你调用工具拿到的内容，下面是工具返回的图片，不是珂珂发的]` },
                    ...images.map(image => ({ type: 'image', data: `data:${image.mimeType || 'image/png'};base64,${image.data}` }))
                ],
                isMcpRecord: true
            };
        }
        return { ...rest, role: 'assistant', content: text, isMcpRecord: true };
    });
    historySlice = historySlice.filter(m => !m.excludeFromContext && m.type !== 'mcp_activity');
    // 【新增】过滤掉不应进入上下文的消息（如思考过程、被撤回的消息标记等）
    historySlice = historySlice.filter(m => !m.isContextDisabled);

    // 【双重保险】再次过滤掉内容匹配 <thinking> 的消息，防止 isContextDisabled 属性丢失
    historySlice = historySlice.filter(m => {
        if (m.isThinking) return false;
        if (m.content && typeof m.content === 'string' && m.content.trim().startsWith('<thinking>')) return false;
        return true;
    });
    return historySlice;
}

function serializeChatHistoryForGemini(chat, chatType, historySlice, apiConfig = {}, replyOptions = {}, latestTurnProtectionEnabled = false) {
    let lastMsgTimeForAI = 0;
    const cacheMode = chatType === 'private' && !!window.OvoCacheMode?.enabled();
    const contents = historySlice.map((msg, index) => {
        const role = (msg.role === 'assistant' || msg.role === 'char') && (!replyOptions.member || msg.senderId === replyOptions.member.id) ? 'model' : 'user';
        let prefix = '';
        const currentMsgTime = msg.timestamp;
        const timeDiff = currentMsgTime - lastMsgTimeForAI;
        const isSameDay = new Date(currentMsgTime).toDateString() === new Date(lastMsgTimeForAI).toDateString();

       if (!cacheMode && (lastMsgTimeForAI === 0 || timeDiff > 20 * 60 * 1000 || !isSameDay)) {
           const dateObj = new Date(currentMsgTime);
           const timeStr = `${pad(dateObj.getMonth() + 1)}-${pad(dateObj.getDate())} ${pad(dateObj.getHours())}:${pad(dateObj.getMinutes())}`;

           prefix = `[system: ${timeStr}]`;

           if (db.apiSettings && db.apiSettings.timePerceptionEnabled && timeDiff > 30 * 60 * 1000 && lastMsgTimeForAI !== 0) {
               prefix += `\n[system: 距离上次互动已过去 ${formatTimeGap(timeDiff)}。话题可能已中断，请自然地开启新话题或对时间流逝做出反应。]`;
           }

           prefix += '\n';
       }
        lastMsgTimeForAI = currentMsgTime;

        let parts;
        if (msg.role === 'user' && msg.quote) {
            const replyTextMatch = msg.content.match(/\[.*?的消息：([\s\S]+?)\]/);
            const replyText = replyTextMatch ? replyTextMatch[1] : msg.content;
            let content = `[${chat.myName}引用“${msg.quote.content}”并回复：${replyText}]`;
            parts = [{text: content}];
        } else if (msg.parts && msg.parts.length > 0) {
            parts = collapseStickerPartsForAI(msg.parts, stickerImageAllowed(msg, apiConfig, true)).map(p => {
                if (p.type === 'text' || p.type === 'html') {
                    return {text: p.text};
                } else if (p.type === 'image') {
                    if (apiConfig.imageMode === 'reject') return {text: '[图片未发送：当前节点被用户设为不接收图片]'};
                    if (apiConfig.imageMode === 'description') return {text: p.description ? `[图片描述：${p.description}]` : '[图片：尚无可用描述]'};
                    if (p.description) {
                        return {text: `[图片描述：${p.description}]`};
                    } else {
                        const match = p.data.match(/^data:(image\/(.+));base64,(.*)$/);
                        if (match) {
                            if (match[1] === 'image/gif') {
                                return {text: `[动态图片(GIF)]`};
                            }
                            return {inline_data: {mime_type: match[1], data: match[3]}};
                        }
                    }
                }
                return null;
            }).filter(p => p);
        } else {
            let content = msg.content || '';
            // 展开小剧场分享卡片
            const theaterShareMatch = content.match(/\[小剧场分享[：:](.+?)\]/);
            if (theaterShareMatch) {
                const scenarioId = theaterShareMatch[1];
                let scenario = null;
                if (typeof db !== 'undefined' && db) {
                    if (Array.isArray(db.theaterScenarios)) {
                        scenario = db.theaterScenarios.find(s => s.id === scenarioId);
                    }
                    if (!scenario && Array.isArray(db.theaterHtmlScenarios)) {
                        scenario = db.theaterHtmlScenarios.find(s => s.id === scenarioId);
                    }
                }
                if (scenario) {
                    let readableContent = scenario.content || '';
                    if (scenario.mode === 'html' || /<[^>]+>/.test(readableContent)) {
                        readableContent = readableContent
                            .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
                            .replace(/<[^>]+>/g, ' ')
                            .replace(/\s{2,}/g, ' ')
                            .trim();
                    }
                    const title = scenario.title || '小剧场';
                    const excerpt = readableContent;
                    content = content.replace(
                        /\[小剧场分享[：:].+?\]/,
                        `（我刚刚写了一篇小剧场，标题是「${title}」。以下是我写的内容：\n${excerpt}）`
                    );
                }
            }
            parts = [{text: content}];
        }

        if (prefix) {
            if (parts.length > 0 && parts[0].text) {
                parts[0].text = prefix + parts[0].text;
            } else {
                parts.unshift({text: prefix});
            }
        }

        if (msg.role === 'user' && chatType === 'private' && chat.characterAutoFavoriteEnabled && parts.length > 0 && parts[0].text) {
            parts[0].text = '[id:' + msg.id + ']\n' + parts[0].text;
        }

        const cacheSuffix = cacheMode ? window.OvoCacheMode.suffixFor(chat, chatType, msg, historySlice[index + 1]) : '';
        if (cacheSuffix) parts.push({ text: cacheSuffix });

        return { role, parts, ...(latestTurnProtectionEnabled && msg.id ? { __ovoMessageId: msg.id } : {}) };
    });

    return contents;
}

function serializeChatHistoryMessages(chat, chatType, historySlice, apiConfig = {}, replyOptions = {}, latestTurnProtectionEnabled = false) {
    const messages = [];
    let lastMsgTimeForAI = 0;
    const cacheMode = chatType === 'private' && !!window.OvoCacheMode?.enabled();

    historySlice.forEach((msg, index) => {
       let content;
       let prefix = '';

       const currentMsgTime = msg.timestamp;
       const timeDiff = currentMsgTime - lastMsgTimeForAI;
       const isSameDay = new Date(currentMsgTime).toDateString() === new Date(lastMsgTimeForAI).toDateString();

       if (!cacheMode && (lastMsgTimeForAI === 0 || timeDiff > 20 * 60 * 1000 || !isSameDay)) {
           const dateObj = new Date(currentMsgTime);
           const timeStr = `${pad(dateObj.getMonth() + 1)}-${pad(dateObj.getDate())} ${pad(dateObj.getHours())}:${pad(dateObj.getMinutes())}`;
           prefix = `[system: ${timeStr}]\n`;
       }
       lastMsgTimeForAI = currentMsgTime;

       if (msg.role === 'user' && msg.quote) {
           const replyTextMatch = msg.content.match(/\[.*?的消息：([\s\S]+?)\]/);
           const replyText = replyTextMatch ? replyTextMatch[1] : msg.content;

           let textContent = `${prefix}[${chat.myName}引用“${msg.quote.content}”并回复：${replyText}]`;
           if (chatType === 'private' && chat.characterAutoFavoriteEnabled) {
               textContent = '[id:' + msg.id + ']\n' + textContent;
           }
           content = [{type: 'text', text: textContent}];

       } else {
           if (msg.parts && msg.parts.length > 0) {
               let prefixAdded = false;
               content = collapseStickerPartsForAI(msg.parts, stickerImageAllowed(msg, apiConfig, false)).map(p => {
                   if (p.type === 'text' || p.type === 'html') {
                       const textContent = (!prefixAdded) ? (prefix + p.text) : p.text;
                       prefixAdded = true;
                       return {type: 'text', text: textContent};
                   } else if (p.type === 'image') {
                       const imageMode = apiConfig.imageMode || '';
                       if (imageMode === 'reject') {
                           const textContent = (!prefixAdded ? prefix : '') + '[图片未发送：当前节点被用户设为不接收图片]';
                           prefixAdded = true;
                           return {type: 'text', text: textContent};
                       }
                       if (imageMode === 'description') {
                           const textContent = (!prefixAdded ? prefix : '') + (p.description ? `[图片描述：${p.description}]` : '[图片：尚无可用描述]');
                           prefixAdded = true;
                           return {type: 'text', text: textContent};
                       }
                       if (p.description) {
                           // 即便有描述，也同时把原图发给模型（如果模型支持的话）
                           const textContent = (!prefixAdded) ? (prefix + `[图片描述：${p.description}]`) : `[图片描述：${p.description}]`;
                           prefixAdded = true;
                           return [
                                {type: 'text', text: textContent},
                                {type: 'image_url', image_url: {url: p.data}}
                           ];
                       } else {
                           return {type: 'image_url', image_url: {url: p.data}};
                       }
                   }
                   return null;
               }).flat().filter(p => p);
           } else {
               content = prefix + msg.content;
               const theaterShareMatch = content.match(/\[小剧场分享[：:](.+?)\]/);
               if (theaterShareMatch) {
                   const scenarioId = theaterShareMatch[1];
                   let scenario = null;
                   if (typeof db !== 'undefined' && db) {
                       if (Array.isArray(db.theaterScenarios)) {
                           scenario = db.theaterScenarios.find(s => s.id === scenarioId);
                       }
                       if (!scenario && Array.isArray(db.theaterHtmlScenarios)) {
                           scenario = db.theaterHtmlScenarios.find(s => s.id === scenarioId);
                       }
                   }
                   if (scenario) {
                       let readableContent = scenario.content || '';
                       if (scenario.mode === 'html' || /<[^>]+>/.test(readableContent)) {
                           readableContent = readableContent
                               .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
                               .replace(/<[^>]+>/g, ' ')
                               .replace(/\s{2,}/g, ' ')
                               .trim();
                       }
                       const title = scenario.title || '小剧场';
                       const excerpt = readableContent;
                       content = content.replace(
                           /\[小剧场分享[：:].+?\]/,
                           `（我刚刚写了一篇小剧场，标题是「${title}」。以下是我写的内容：\n${excerpt}）`
                       );
                   }
               }
           }
           if (msg.role === 'user' && chatType === 'private' && chat.characterAutoFavoriteEnabled) {
               if (typeof content === 'string') {
                   content = '[id:' + msg.id + ']\n' + content;
               } else if (Array.isArray(content) && content[0] && content[0].text) {
                   content[0].text = '[id:' + msg.id + ']\n' + content[0].text;
               }
           }

           if (typeof content === 'string') {
               content = [{type: 'text', text: content}];
           }
       }

       const role = (msg.role === 'assistant' || msg.role === 'char') && (!replyOptions.member || msg.senderId === replyOptions.member.id) ? 'assistant' : 'user';

       const cacheSuffix = cacheMode ? window.OvoCacheMode.suffixFor(chat, chatType, msg, historySlice[index + 1]) : '';
       if (cacheSuffix) {
           if (typeof content === 'string') content += cacheSuffix;
           else if (Array.isArray(content)) content.push({ type: 'text', text: cacheSuffix });
       }

       if (Array.isArray(content) && content.every(c => c.type === 'text')) {
            messages.push({ role: role, content: content.map(c => c.text).join(''), ...(latestTurnProtectionEnabled && msg.id ? { __ovoMessageId: msg.id } : {}) });
        } else {
            messages.push({ role: role, content: content, ...(latestTurnProtectionEnabled && msg.id ? { __ovoMessageId: msg.id } : {}) });
       }
       window.OvoCacheMode?.markHistory(messages[messages.length - 1]);
    });

    return messages;
}

function restoreMissingThinkingStart(response, cotEnabled, chat) {
    if (!cotEnabled || !response) return response;
    const tagPairs = [['<thinking>', '</thinking>'], ['<think>', '</think>']];
    if (chat?._cotTagStart && chat?._cotTagEnd) tagPairs.push([chat._cotTagStart, chat._cotTagEnd]);
    const lowerResponse = response.toLowerCase();
    const missingStart = tagPairs
        .map(([start, end]) => ({ start, index: lowerResponse.indexOf(end.toLowerCase()) }))
        .filter(({ start, index }) => index >= 0 && !lowerResponse.slice(0, index).includes(start.toLowerCase()))
        .sort((a, b) => a.index - b.index)[0];
    return missingStart ? missingStart.start + response : response;
}

// 珂珂发的表情包：模型能看图时直接把表情包本身当图片给他看，不靠画面描述、不另配识图模型。
// 他自己发的（assistant）不行，接口不允许助手消息里带图。
function stickerImageAllowed(msg, apiConfig, gemini) {
    return (part) => {
        if (!msg || msg.role !== 'user' || !part || typeof part.data !== 'string' || !part.data) return false;
        const mode = apiConfig && apiConfig.imageMode || '';
        if (mode === 'reject' || mode === 'description') return false;
        // 只发已经在本地转成图片数据的；图床链接转不了（跨域拦截）就退回原来的名字/描述，
        // 免得模型那边下载失败把整条回复弄报错
        if (gemini) return /^data:image\/(?!gif)/i.test(part.data);
        return /^data:image\//i.test(part.data);
    };
}

const OVO_STICKER_DATA_CACHE = new Map();
async function inlineStickerImagesForAI(historySlice) {
    const targets = [];
    (historySlice || []).forEach(msg => {
        if (!msg || msg.role !== 'user' || !Array.isArray(msg.parts)) return;
        msg.parts.forEach(part => { if (part && part.type === 'sticker' && /^https?:\/\//i.test(part.data || '')) targets.push(part); });
    });
    if (!targets.length) return;
    const load = async (url) => {
        if (OVO_STICKER_DATA_CACHE.has(url)) return OVO_STICKER_DATA_CACHE.get(url);
        const job = (async () => {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 4000);
            try {
                let response = null;
                try { response = await fetch(url, { signal: controller.signal }); } catch (_) { response = null; }
                // 图床不让网页直接读图时，走自己 VPS 上推送服务的代取接口
                if (!response || !response.ok) {
                    const base = String(db.magicRoom?.sysNotifServerUrl || '').trim().replace(/\/$/, '');
                    const key = String(db.magicRoom?.sysNotifServerKey || '').trim();
                    if (!base || !key) return null;
                    response = await fetch(`${base}/sticker-image?url=${encodeURIComponent(url)}`, {
                        headers: { Authorization: 'Bearer ' + key }, credentials: 'omit', redirect: 'error', cache: 'no-store',
                        signal: AbortSignal.timeout(12000)
                    });
                    if (!response.ok) return null;
                }
                const blob = await response.blob();
                if (!/^image\//i.test(blob.type) || blob.size > 4 * 1024 * 1024) return null;
                return await new Promise(resolve => {
                    const reader = new FileReader();
                    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
                    reader.onerror = () => resolve(null);
                    reader.readAsDataURL(blob);
                });
            } catch (error) { return null; }
            finally { clearTimeout(timer); }
        })();
        OVO_STICKER_DATA_CACHE.set(url, job);
        const value = await job;
        if (!value) OVO_STICKER_DATA_CACHE.delete(url);
        return value;
    };
    await Promise.all(targets.map(async part => {
        const inlined = await load(part.data);
        if (inlined) part.data = inlined;
    }));
}

function collapseStickerPartsForAI(parts, canShowImage) {
    const result = [];
    for (const part of parts) {
        if (part.type !== 'sticker') {
            result.push(part);
            continue;
        }
        if (canShowImage && canShowImage(part)) {
            if (!result.some(item => (item.type === 'text' || item.type === 'html') && /表情包[：:]/.test(item.text || ''))) {
                result.push({ type: 'text', text: '[一个表情包]' });
            }
            result.push({ type: 'image', data: part.data, isSticker: true });
            continue;
        }

        let nameIndex = -1;
        for (let i = result.length - 1; i >= 0; i--) {
            const item = result[i];
            if ((item.type === 'text' || item.type === 'html') &&
                typeof item.text === 'string' &&
                /\[[^\]]+(?:发送的|的)表情包[：:][^\]]+\]/.test(item.text)) {
                nameIndex = i;
                break;
            }
        }
        const description = typeof part.description === 'string' ? part.description.trim() : '';
        if (nameIndex >= 0) {
            if (description) {
                const namePart = result[nameIndex];
                result[nameIndex] = { ...namePart, text: `${namePart.text}（同一张表情包的画面：${description}）` };
            }
        } else {
            result.push({ type: 'text', text: description ? `[一个表情包，画面：${description}]` : '[一个表情包]' });
        }
    }
    return result;
}


// MCP 工具回合是好几次非流式请求：把它们的 token 合成一条，挂到这一轮回复的小标签上
// iOS 上隔一会儿再发，Safari 常把已经断掉的连接拿来复用，第一下直接 Load failed，
// 请求根本没发出去。网络层失败（不是中止、不是接口报错）就自动再试一次。
// 节点的自定义请求头里写了 "Content-Encoding": "gzip" 时，请求体先 gzip 压一下再发。
// 只给自己能解压的中转用（中转要先解压再转发，并在 CORS 里放行 Content-Encoding）。
// API 设置「对话行为」里的「压缩上传」开关打开时，发往默认主 API 同一域名的请求也压
// （走 OAuth 线路的没有节点可填请求头，就靠这个开关）。开关在 js/modules/gzip-upload.js。
function gzipUploadSwitchOn(url) {
    try {
        if (localStorage.getItem('ovo_gzip_upload_v1') !== '1') return false;
        const main = (typeof db !== 'undefined' && db && db.apiSettings && db.apiSettings.url) || '';
        if (!main || !url) return false;
        return new URL(String(url), location.href).origin === new URL(main, location.href).origin;
    } catch (_) { return false; }
}

async function gzipRequestBodyIfAsked(init, url) {
    if (!init || typeof init.body !== 'string') return init;
    let headers = init.headers;
    const entriesOf = h => !h ? [] : (h instanceof Headers ? [...h.entries()] : Object.entries(h));
    let asked = entriesOf(headers).some(([name, value]) => String(name).toLowerCase() === 'content-encoding' && /gzip/i.test(String(value)));
    if (!asked && init.body.length > 2048 && gzipUploadSwitchOn(url) && typeof CompressionStream !== 'undefined') {
        if (entriesOf(headers).some(([name]) => String(name).toLowerCase() === 'content-encoding')) return init;
        headers = headers instanceof Headers ? new Headers(headers) : { ...(headers || {}) };
        if (headers instanceof Headers) headers.set('Content-Encoding', 'gzip');
        else headers['Content-Encoding'] = 'gzip';
        init = { ...init, headers };
        asked = true;
    }
    if (!asked) return init;
    if (typeof CompressionStream === 'undefined') {
        // 浏览器压不了就别谎报压过了，去掉这个头照常发
        const plain = headers instanceof Headers ? new Headers(headers) : { ...headers };
        if (plain instanceof Headers) plain.delete('Content-Encoding');
        else Object.keys(plain).forEach(name => { if (name.toLowerCase() === 'content-encoding') delete plain[name]; });
        return { ...init, headers: plain };
    }
    const body = await new Response(new Blob([init.body]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
    return { ...init, body };
}

async function fetchRetryingStaleConnection(url, init) {
    init = await gzipRequestBodyIfAsked(init, url);
    try { return await fetch(url, init); }
    catch (error) {
        const aborted = error?.name === 'AbortError' || init?.signal?.aborted;
        if (aborted || !(error instanceof TypeError)) throw error;
        console.warn('[OVO] network error, retrying once:', error.message);
        await new Promise(resolve => setTimeout(resolve, 600));
        if (init?.signal?.aborted) throw error;
        return fetch(url, init);
    }
}

function mergeToolTokenRecords(records) {
    const list = (records || []).filter(Boolean);
    if (!list.length) return null;
    const first = list[0], last = list[list.length - 1];
    const sum = key => {
        const values = list.map(r => r.usage && r.usage[key]).filter(v => v != null);
        return values.length ? values.reduce((n, v) => n + Number(v || 0), 0) : undefined;
    };
    const complete = list.every(r => r.usage && r.usage.input != null && r.usage.output != null);
    const usage = complete ? { input: sum('input'), rawInput: sum('rawInput'), output: sum('output'), cached: sum('cached') || 0, cacheWrite: sum('cacheWrite') || 0, thinking: sum('thinking'), at: last.usage.at } : {};
    return {
        ...last,
        at: first.at,
        headersAt: first.headersAt,
        firstOutputAt: first.firstOutputAt,
        doneAt: last.doneAt,
        estimatedInput: list.reduce((n, r) => n + (Number(r.estimatedInput) || 0), 0),
        usage,
        // 每次请求各自的用量：调工具时每一轮都要把整段对话重发一遍，合计会成倍涨
        rounds: list.length > 1 ? list.map(r => ({ input: r.usage?.input ?? null, cached: r.usage?.cached || 0, cacheWrite: r.usage?.cacheWrite || 0, output: r.usage?.output ?? null })) : undefined
    };
}

async function getAiReply(chatId, chatType, isBackground = false, isSummary = false, isCharBlockedMonologue = false, isPhoneControlRevokeAttempt = false, replyOptions = {}) {
    const traceStage = (text, reset = false) => { if (!isBackground && !isSummary) markReplyStage(text, reset); };
    traceStage('准备中', true);
    if (isBackground && window.StorageSaveHealth?.canRunBackground() === false) return false;
    if (window.StatusStorage?.isChatLocked(chatType, chatId)) {
        if (!isBackground) showToast('此会话正在整理状态栏数据，请在操作完成后再调用');
        return;
    }
    if (isGenerating && !isBackground && !replyOptions.recoveryTaskId && !replyOptions.memberTask) return;
    if (chatType === 'group' && !isSummary && !replyOptions.memberTask && window.MemberApiRuntime) {
        const group = db.groups.find(item => item.id === chatId);
        if (window.MemberApiRuntime.isIndependent(group)) return window.MemberApiRuntime.reply(group, isBackground, replyOptions);
    }

    // 拉黑检查：被拉黑的角色不回复（角色拉黑用户后的「让TA说说」不在此列）
    if (chatType === 'private' && !isCharBlockedMonologue) {
        const char = db.characters.find(c => c.id === chatId);
        if (char && char.isBlocked) return;
    }

    // 免打扰时段检查：后台消息在免打扰时段内直接跳过
    if (isBackground && isInQuietHours(chatId)) return;

    if (!isBackground && !replyOptions.recoveryTaskId && !replyOptions.memberTask) {
        if (db.globalSendSound) {
            playSound(db.globalSendSound);
        } else {
            AudioManager.unlock();
        }
    }

    // === API选择逻辑：根据场景选择不同API ===
    let apiConfig;
    
    if (isSummary && db.summaryApiSettings && db.summaryApiSettings.url && db.summaryApiSettings.key && db.summaryApiSettings.model) {
        // 总结功能且已配置总结API：使用总结专用API
        apiConfig = db.summaryApiSettings;
    } else if (isBackground && db.backgroundApiSettings && db.backgroundApiSettings.url && db.backgroundApiSettings.key && db.backgroundApiSettings.model) {
        // 后台活动且已配置后台API：使用后台活动专用API
        apiConfig = db.backgroundApiSettings;
    } else {
        // 默认使用主API
        apiConfig = db.apiSettings;
    }
    const routeChat = replyOptions.workingChat || (chatType === 'private' ? db.characters.find(item => item.id === chatId) : db.groups.find(item => item.id === chatId));
    const apiFeature = isSummary ? 'summary' : isBackground ? 'background' : (!isSummary && !isBackground && chatType === 'private' && routeChat?.webSearchEnabled ? 'webSearch' : (chatType === 'group' ? 'groupChat' : 'chat'));
    const bindingFeature = replyOptions.backgroundReason === 'followUp' ? 'followUp' : apiFeature;
    const roleContext = replyOptions.member ? { chat: routeChat, member: replyOptions.member } : routeChat;
    const apiStartedAt = Date.now();
    replyOptions = { ...replyOptions, apiStartedAt };
    apiConfig = replyOptions.apiConfigSnapshot || (typeof getApiConfigForFeature === 'function' ? getApiConfigForFeature(bindingFeature, apiConfig, roleContext) : apiConfig);
    
    let {url, key, model, provider} = apiConfig;
    let streamEnabled = apiConfig.streamEnabled !== undefined ? apiConfig.streamEnabled : db.apiSettings.streamEnabled;
    
    if (typeof isApiConfigReady === 'function' ? !isApiConfigReady(apiConfig) : (!url || !key || !model)) {
        if (replyOptions.memberTask) { replyOptions.onError?.(new Error(apiConfig._bindingError || '成员 API 尚未配置')); return false; }
        if (!isBackground) {
            showToast(apiConfig._bindingError || '请先在“api”应用中完成设置！');
            if (!replyOptions.recoveryTaskId) switchScreen('api-settings-screen');
        }
        return;
    }

    // 确保 BLOCKED_API_DOMAINS 存在
    const blockedDomains = (typeof BLOCKED_API_DOMAINS !== 'undefined') ? BLOCKED_API_DOMAINS : [];
    if (blockedDomains.some(domain => url.includes(domain))) {
        if (!isBackground) showToast('当前 API 站点已被屏蔽，无法发送消息！');
        return;
    }

    if (url.endsWith('/')) {
        url = url.slice(0, -1);
    }

    const chat = replyOptions.workingChat || ((chatType === 'private') ? db.characters.find(c => c.id === chatId) : db.groups.find(g => g.id === chatId));
    if (!chat) return;
    const backgroundReason = replyOptions.backgroundReason || 'inactivity';
    const backgroundSpeaker = replyOptions.member ? (replyOptions.member.groupNickname || replyOptions.member.realName) : chat.realName;
    const backgroundInstruction = (backgroundReason === 'followUp'
        ? `[系统通知：你刚刚已经回复过用户，但用户暂时还没有接话。请以${backgroundSpeaker}的身份，根据最近对话、人设、关系与当前时间，自然地追加一轮较简短的表达。可以补充刚想到的内容、延续上一话题、分享情绪或轻微追问；不要解释为何再次发送，不要提及系统、概率或等待规则，不要重复上一轮，也不要责怪或催促用户回复。]`
        : `[系统通知：距离上次互动已有一段时间。请以${backgroundSpeaker}的身份主动发起新话题，或自然地延续之前的对话。]`)
        + (chatType === 'private' && window.OvoCacheMode?.enabled() ? `\n\n${window.OvoCacheMode.timeTag(Date.now(), chat)}` : '');
    const latestTurnProtectionEnabled = !isBackground && !isSummary && !!db.apiSettings?.latestTurnProtectionEnabled;
    let latestTurnIds = [];
    const recordLatestTurnProtectionCheck = check => {
        try {
            const entries = JSON.parse(localStorage.getItem('ovo_latest_turn_protection_log_v1') || '[]');
            entries.push({ at: Date.now(), chatId, requestId: replyTask?.id || '', latestTurnIds, valid: check.valid, protectedCount: check.protectedCount, missingIds: check.missingIds, roles: check.roles });
            localStorage.setItem('ovo_latest_turn_protection_log_v1', JSON.stringify(entries.slice(-50)));
        } catch (_) { /* diagnostics must not affect chat */ }
    };
    let replyTask = null;
    let activeTokenRecord = null;
    const resilienceEnabled = !isSummary && window.ReplyResilience;
    let requestAbortController = null;
    let replyIdleTimer = null;
    let replyTotalTimer = null;
    let replyWatchdogStarted = false;
    const abortForTimeout = message => {
        if (!requestAbortController || requestAbortController.signal.aborted) return;
        const timeoutError = new Error(message);
        timeoutError.name = 'TimeoutError';
        requestAbortController.abort(timeoutError);
    };
    const touchReplyProgress = (idleMs = OVO_REPLY_IDLE_TIMEOUT_MS) => {
        if (!isBackground && !isSummary && window.__ovoReplyStage) window.__ovoReplyStage.lastDataAt = Date.now();
        if (!replyWatchdogStarted || !requestAbortController || requestAbortController.signal.aborted) return;
        clearTimeout(replyIdleTimer);
        replyIdleTimer = setTimeout(() => abortForTimeout('回复连接长时间没有返回数据'), idleMs);
    };
    const startReplyWatchdog = () => {
        if (replyWatchdogStarted || !requestAbortController) return;
        replyWatchdogStarted = true;
        touchReplyProgress();
        replyTotalTimer = setTimeout(() => abortForTimeout('本次回复调用时间过长'), OVO_REPLY_TOTAL_TIMEOUT_MS);
    };
    const stopReplyWatchdog = () => {
        if (!isBackground && !isSummary && window.__ovoReplyStage) window.__ovoReplyStage.done = true;
        clearTimeout(replyIdleTimer);
        clearTimeout(replyTotalTimer);
        replyIdleTimer = null;
        replyTotalTimer = null;
    };
    const persistTargetChat = async () => {
        let saved;
        if (chatType === 'group' && typeof saveGroup === 'function') saved = await saveGroup(chatId);
        else if (chatType === 'private' && typeof saveCharacter === 'function') saved = await saveCharacter(chatId);
        else if (typeof saveCurrentChat === 'function' && currentChatId === chatId && currentChatType === chatType) saved = await saveCurrentChat();
        if (saved === false) throw Object.assign(new Error('回复已显示，但尚未保存到本机。请先导出备份，再重试保存。'), { name: 'StorageWriteError' });
    };
    // 点了停止时已经写出来的那一半：带工具的回合在这里记，普通流式回合记在 replyTask.rawPartial
    const toolLivePartial = { used: false, text: '', reasoning: '' };
    const finalizeReply = async (fullResponse, finalizeOptions = {}) => {
        const keepStopped = !!finalizeOptions.keepStopped;
        if (!keepStopped && requestAbortController && requestAbortController.signal.aborted) {
            throw requestAbortController.signal.reason || new DOMException('The operation was aborted.', 'AbortError');
        }
        if (!keepStopped && replyTask && window.ReplyResilience && !window.ReplyResilience.canFinalize(replyTask)) {
            const cancelledError = new Error('本次回复已停止，忽略延迟到达的响应');
            cancelledError.name = 'AbortError';
            throw cancelledError;
        }
        if (!String(fullResponse || '').trim()) {
            const emptyError = new Error('接口未返回可用的回复内容');
            emptyError.name = 'EmptyReplyError';
            throw emptyError;
        }
        if (backgroundReason === 'followUp' && window.FollowUpReply) {
            const canFinalize = await window.FollowUpReply.confirmBeforeFinalize(chatId, replyOptions.followUpTaskId || '');
            if (!canFinalize) {
                const cancelledError = new Error('追发任务已因用户新消息或对话状态变化取消');
                cancelledError.name = 'FollowUpCancelledError';
                throw cancelledError;
            }
        }
        if (!keepStopped && ((requestAbortController && requestAbortController.signal.aborted)
            || (replyTask && window.ReplyResilience && !window.ReplyResilience.canFinalize(replyTask)))) {
            const cancelledError = new Error('本次回复已停止，忽略延迟到达的响应');
            cancelledError.name = 'AbortError';
            throw cancelledError;
        }
        traceStage('收完了，记一下进度');
        // 记进度只是保险，数据库卡住时别把已经收到的回复也卡住：记不上就照常显示
        if (replyTask) {
            try { await window.ReplyResilience.markFinalizing(replyTask, fullResponse); }
            catch (progressError) { console.warn('[ReplyResilience] 记进度失败，照常显示回复:', progressError); }
        }
        traceStage('放进聊天记录、存到本机');
        if (replyOptions.memberTask && replyOptions.onResult) {
            await replyOptions.onResult({ fullResponse, replyTask, runtimeChat: chat, apiUsage: { ...window.RoleApiBindings.describe(apiConfig), elapsedMs: Date.now() - apiStartedAt } });
            return;
        }
        const historyLengthBefore = Array.isArray(chat.history) ? chat.history.length : 0;
        const historyIdsBefore = new Set(Array.isArray(chat.history) ? chat.history.map(message => message?.id) : []);
        if (await handleAiReplyContent(fullResponse, chat, chatId, chatType, isBackground, isCharBlockedMonologue, replyOptions) === false) {
            throw Object.assign(new Error('回复已显示，但尚未保存到本机。请先导出备份，再重试保存。'), { name: 'StorageWriteError' });
        }
        if (apiConfig._roleBinding && Array.isArray(chat.history)) {
            chat.history.slice(historyLengthBefore).forEach(message => { message.apiUsage = { ...window.RoleApiBindings.describe(apiConfig), elapsedMs: Date.now() - apiStartedAt }; });
        }
        if (!isSummary && chatType === 'private' && window.OvoProactive) window.OvoProactive.afterReply(chat, fullResponse);
        if (activeTokenRecord && !isSummary && window.OvoTokenBadge && Array.isArray(chat.history)) {
            window.OvoTokenBadge.stamp(activeTokenRecord, chat.history.filter(message => message && !historyIdsBefore.has(message.id)));
        }
        if (replyTask && Array.isArray(chat.history)) {
            chat.history.slice(historyLengthBefore).forEach(message => {
                if (message && !message.replyRequestId) message.replyRequestId = replyTask.id;
            });
        }
        traceStage('再存一次本机');
        if (apiConfig._roleBinding || replyTask) await persistTargetChat();
        traceStage('登记这次回复完成');
        if (replyTask) await window.ReplyResilience.complete(replyTask);
        traceStage('收尾');
        if (!isBackground && !isSummary && chatType === 'private' && window.FollowUpReply) {
            try {
                await window.FollowUpReply.scheduleAfterReply(chatId, chat.history.slice(historyLengthBefore));
            } catch (followUpScheduleError) {
                // 追发任务属于附加能力，保存失败不能把已经成功展示的正常回复判为失败。
                console.warn('[FollowUpReply] could not schedule follow-up:', followUpScheduleError);
            }
        }
        if (!isSummary && !isCharBlockedMonologue && !isPhoneControlRevokeAttempt && chatType === 'private' && window.Moments?.chatEvent) {
            try {
                await window.Moments.chatEvent(chat, isBackground, replyTask?.id || '');
            } catch (momentsScheduleError) {
                console.warn('[Moments] could not schedule NPC activity:', momentsScheduleError);
            }
        }
    };

    if (window.StatusStorage?.isChatLocked(chatType, chatId)) {
        if (!isBackground) showToast('此会话正在整理状态栏数据，请在操作完成后再调用');
        return;
    }
    // 上一次停在思考一半、这次直接点回复：那段半截思考先收进翻页器，算单独一版
    if (!isBackground && !isSummary && !replyOptions.memberTask && !replyOptions.workingChat && window.OvoRerollPager?.stashStopped) {
        try {
            if (window.OvoRerollPager.stashStopped(chat) && typeof currentChatId !== 'undefined' && currentChatId === chatId && currentChatType === chatType && typeof renderMessages === 'function') {
                renderMessages(false, true);
            }
        } catch (stashError) { console.warn('[OvoReroll] 收起半截思考失败', stashError); }
    }
    if (!isBackground && !replyOptions.memberTask) {
        currentReplyAbortController = new AbortController();
        requestAbortController = currentReplyAbortController;
        isGenerating = true;
        getReplyBtn.disabled = true;
        regenerateBtn.disabled = true;
        const typingName = chatType === 'private' ? chat.remarkName : chat.name;
        typingIndicator.textContent = `“${typingName}”正在输入中...`;
        typingIndicator.style.display = 'block';
        messageArea.scrollTop = messageArea.scrollHeight;
    } else {
        // 后台请求使用独立 controller，避免前台中止或其他角色请求串线。
        requestAbortController = new AbortController();
    }
    const abortMemberRequest = () => requestAbortController.abort(replyOptions.signal.reason);
    if (replyOptions.signal) {
        if (replyOptions.signal.aborted) abortMemberRequest();
        else replyOptions.signal.addEventListener('abort', abortMemberRequest, { once: true });
    }

    if (resilienceEnabled) {
        traceStage('登记这次请求（写本机数据库）');
        try {
            const latestUserMessage = [...(chat.history || [])].reverse().find(message => message && message.role === 'user' && !message.excludeFromContext);
            replyTask = await window.ReplyResilience.begin({
                chatId,
                chatType,
                userMessageId: latestUserMessage ? latestUserMessage.id : '',
                provider,
                model,
                streamEnabled,
                isBackground: !!isBackground,
                recoveryTaskId: replyOptions.recoveryTaskId || '',
                initialState: 'preparing',
                memberId: replyOptions.member?.id || ''
            });
        } catch (resilienceError) {
            console.warn('[ReplyResilience] could not persist request start:', resilienceError);
        }
    }

    try {
        let requestBody;
        traceStage('整理聊天记录');
        let historySlice = getChatRequestHistory(chat, chatType);
        if (latestTurnProtectionEnabled) latestTurnIds = getLatestConversationTurnIds(historySlice);

        let weatherText = '';
        if (chatType === 'private' && window.WeatherService) {
            traceStage('查天气');
            const charWeather = await window.WeatherService.getCharacterWeatherPrompt(chat);
            const userWeather = await window.WeatherService.getUserWeatherPrompt(chat);
            if (charWeather || userWeather) {
                weatherText = `\n<environment>\n${charWeather ? charWeather + '\n' : ''}${userWeather ? userWeather + '\n' : ''}</environment>\n`;
            }
            // 缓存友好模式：天气不进系统提示词，变了才挂到这轮最后一条用户消息上。
            if (window.OvoCacheMode?.enabled()) {
                const envText = weatherText.trim();
                if (envText && !isBackground && window.OvoCacheMode.stampEnvironment(chat, historySlice, envText) && typeof saveCharacter === 'function') {
                    try { await saveCharacter(chat.id); } catch (error) { console.warn('[CacheMode] 保存天气标记失败:', error); }
                }
                weatherText = '';
            }
        }

        let systemPrompt;
        if (chatType === 'private') {
            if (!isSummary && window.Moments && typeof window.Moments.prepareForChat === 'function') {
                const lastUserText = [...historySlice].reverse().find(message => message.role === 'user')?.content || '';
                traceStage('看朋友圈');
                await window.Moments.prepareForChat(chat, lastUserText, isBackground);
            }
            if (chat.memoryMode === 'vector' && typeof prepareVectorMemoryContext === 'function') {
                try {
                    traceStage('查向量记忆');
                    await prepareVectorMemoryContext(chat);
                } catch (error) {
                    console.warn('[VectorMemory] failed to prepare prompt context:', error);
                }
            }
            systemPrompt = generatePrivateSystemPrompt(chat, { isPhoneControlRevokeAttempt, weatherText, isBackground });
        } else {
            if (typeof generateGroupSystemPrompt === 'function') {
                systemPrompt = generateGroupSystemPrompt(chat, { targetMember: replyOptions.member || null });
            } else {
                systemPrompt = "Group chat system prompt not available.";
            }
        }

        // 珂珂发的图床表情包先在本地转成图片数据，模型那边就不用自己去图床下载（下载失败整条回复会报错）
        traceStage('把表情包转成图片');
        await inlineStickerImagesForAI(historySlice);
        traceStage('识图、拼提示词');

        // 检查是否开启了后台自动识图
        if (db.imageRecognitionEnabled) {
            if (replyOptions.featureConfigSnapshots ? replyOptions.featureConfigSnapshots.stickerBound : window.RoleApiBindings?.selection(roleContext, 'stickerVision')) {
                const message = [...historySlice].reverse().find(item => item.role === 'user');
                const stickers = message?.parts?.filter(part => part.type === 'sticker' && !part.description && part.data) || [];
                if (stickers.length && !message.roleStickerRecognitionAttempted) {
                    message.roleStickerRecognitionAttempted = true;
                    const config = replyOptions.featureConfigSnapshots?.sticker || getApiConfigForFeature('stickerVision', isApiConfigReady(db.stickerRecognitionApiSettings) ? db.stickerRecognitionApiSettings : db.apiSettings, roleContext);
                    const temporary = { parts: stickers.map(part => ({ ...part, type: 'image' })) };
                    await generateImageDescription(temporary, chat, config);
                    stickers.forEach((part, index) => { if (temporary.parts[index].description) part.description = temporary.parts[index].description; });
                }
            }
            let descApiConfig = (db.imageRecognitionApiSettings && db.imageRecognitionApiSettings.url && db.imageRecognitionApiSettings.key && db.imageRecognitionApiSettings.model) ? db.imageRecognitionApiSettings : db.apiSettings;
            descApiConfig = replyOptions.featureConfigSnapshots?.image || (typeof getApiConfigForFeature === 'function' ? getApiConfigForFeature('imageChat', descApiConfig, roleContext) : descApiConfig);
            
            // 从后往前找，只看开启之后的轮数（只找最新的一条用户消息）
            let lastUserMsg = null;
            for (let i = historySlice.length - 1; i >= 0; i--) {
                if (historySlice[i].role === 'user') {
                    lastUserMsg = historySlice[i];
                    break;
                }
            }

            if (lastUserMsg && lastUserMsg.parts) {
                const hasUnprocessedImage = lastUserMsg.parts.some(p => p.type === 'image' && !p.description);
                // 只有当有未处理图片且本消息还未触发过识图时才执行
                if (hasUnprocessedImage && !lastUserMsg.isImageRecognitionTriggered) {
                    const originalMsg = chat.history.find(m => m.id === lastUserMsg.id) || lastUserMsg;
                    // 打上标记，无论成功失败都只触发一次，避免死循环扣费
                    originalMsg.isImageRecognitionTriggered = true;
                    lastUserMsg.isImageRecognitionTriggered = true; 
                    
                    if (typeof saveCurrentChat === 'function') await saveCurrentChat(); // 先保存一下标记
                    
                    // 同步调用识图，等待结果后再继续，以便本轮主模型能看到图片描述
                    await generateImageDescription(originalMsg, chat, descApiConfig);
                    
                    // 同步描述到 historySlice 的 lastUserMsg 中
                    lastUserMsg.parts.forEach((p, idx) => {
                        if (p.type === 'image' && originalMsg.parts[idx] && originalMsg.parts[idx].description) {
                            p.description = originalMsg.parts[idx].description;
                        }
                    });
                }
            }
        }

        if (provider === 'gemini') {
            const contents = serializeChatHistoryForGemini(chat, chatType, historySlice, apiConfig, replyOptions, latestTurnProtectionEnabled);

            if (contents.length > 0 && contents[contents.length - 1].role === 'model' && !isBackground && !isCharBlockedMonologue) {
                contents.push({
                    role: 'user',
                    parts: [{ text: '[继续对话。]' }]
                });
            }

            if (isBackground) {
                contents.push({
                    role: 'user',
                    parts: [{ text: backgroundInstruction }]
                });
            }
            if (isCharBlockedMonologue) {
                contents.push({
                    role: 'user',
                    parts: [{ text: '[用户正在查看对话框，你可以主动说些什么。]' }]
                });
            }

            requestBody = {
                contents: contents,
                system_instruction: {parts: [{text: systemPrompt}]},
                generationConfig: {
                    temperature: db.apiSettings.temperature !== undefined ? db.apiSettings.temperature : 1.0
                }
            };
            
            // --- Gemini 联网搜索支持 ---
            if (!isBackground && !isSummary && chatType === 'private' && chat.webSearchEnabled) {
                let customPayload = null;
                if (chat.webSearchPayload && chat.webSearchPayload.trim()) {
                    try {
                        customPayload = JSON.parse(chat.webSearchPayload.trim());
                    } catch (e) {
                        console.error("解析自定义联网参数 JSON 失败:", e);
                    }
                }
                if (customPayload && typeof customPayload === 'object') {
                    Object.assign(requestBody, customPayload);
                } else {
                    requestBody.tools = [{ googleSearch: {} }];
                }
            }
        } else {
            let messages = [{role: 'system', content: systemPrompt}];
            
            messages.push(...serializeChatHistoryMessages(chat, chatType, historySlice, apiConfig, replyOptions, latestTurnProtectionEnabled));
            if (!isBackground && !isSummary && chatType === 'private' && window.OvoProactive) window.OvoProactive.capture(chat, messages);

            if (messages.length > 1 && messages[messages.length - 1].role === 'assistant' && !isBackground && !isCharBlockedMonologue) {
                messages.push({
                    role: 'user',
                    content: '[继续对话。]'
                });
            }

            // === 【第三步：处理后台通知与 CoT 序列】 ===
            
            // 1. 如果是后台消息，先插入系统通知（作为任务输入）
            if (isBackground) {
                messages.push({
                    role: 'user',
                    content: backgroundInstruction
                });
            }
            if (isCharBlockedMonologue) {
                messages.push({
                    role: 'user',
                    content: '[用户正在查看对话框，你可以主动说些什么。]'
                });
            }

            // 2. 插入 CoT 序列（无论前台后台，只要开启就插入）
            let cotEnabled = false;
            let activePresetId = 'default';
            
            // 检查是否处于线下模式节点
            let isOfflineNode = false;
            if (chatType === 'private' && chat.activeNodeId && chat.nodes) {
                const activeNode = chat.nodes.find(n => n.id === chat.activeNodeId);
                if (activeNode) {
                    let baseMode = (activeNode.customConfig && activeNode.customConfig.baseMode) ? activeNode.customConfig.baseMode : 
                                   (activeNode.type === 'offline' || (activeNode.type === 'spinoff' && activeNode.spinoffMode === 'offline') ? 'offline' : 'online');
                    if (baseMode === 'offline') {
                        isOfflineNode = true;
                    }
                }
            }

            // 判断单人 CoT 设置
            let useCharCot = false;
            if (chatType === 'private' && chat.cotSettings && chat.cotSettings.enabled) {
                useCharCot = true;
            }

            if (isOfflineNode) {
                if (useCharCot) {
                    cotEnabled = chat.cotSettings.offlineEnabled;
                    activePresetId = chat.cotSettings.activeOfflinePresetId || 'default_offline';
                } else {
                    cotEnabled = db.cotSettings && db.cotSettings.offlineEnabled;
                    activePresetId = (db.cotSettings && db.cotSettings.activeOfflinePresetId) || 'default_offline';
                }
            } else {
                if (useCharCot) {
                    cotEnabled = chat.cotSettings.chatEnabled;
                    activePresetId = chat.cotSettings.activePresetId || 'default';
                } else {
                    cotEnabled = db.cotSettings && db.cotSettings.enabled;
                    activePresetId = (db.cotSettings && db.cotSettings.activePresetId) || 'default';
                }
            }
            
            const cotPolicyMode = isOfflineNode ? 'offline' : 'chat';
            const hasExplicitCotPolicy = !!db.cotSettings?.modePolicies?.[cotPolicyMode]?.runMode;
            if (cotEnabled && !hasExplicitCotPolicy) {
                let cotInstruction = '';
                const preset = (db.cotPresets || []).find(p => p.id === activePresetId);
                
                if (preset && preset.items) {
                    cotInstruction = preset.items
                        .filter(item => item.enabled)
                        .map(item => item.content)
                        .join('\n\n');
                }

                if (cotInstruction) {
                    // 1. 插入后置指令
                    messages.push({
                        role: 'system', // 或者 'user'
                        content: cotInstruction
                    });

                    // 2. 插入触发器
                    messages.push({
                        role: 'user',
                        content: '[incipere]'
                    });

                    // 3. 插入 Prefill (预填/强塞)
                    const quickReply = db.apiSettings && db.apiSettings.quickReplyEnabled;
                    messages.push({
                        role: 'assistant',
                        content: quickReply
                            ? '<thinking>\n跳过cot，专注回复\n</thinking>\n[finire]'
                            : '<thinking>'
                    });
                }
            }

        if (typeof applyConfiguredCotPolicy === 'function') {
            const configured = await applyConfiguredCotPolicy(messages, {
                mode: isOfflineNode ? 'offline' : 'chat', provider, model, nodeId: apiConfig._nodeId || '',
                presetId: activePresetId, cotEnabled, quickReply: !!db.apiSettings?.quickReplyEnabled,
                scope: isBackground ? 'background' : (chatType === 'group' ? 'group' : 'chat')
            });
            messages = configured.messages;
            var activeCotRuntime = configured;
            chat._cotDisplayMode = configured.displayMode || '';
            chat._cotTagStart = configured.tagMode === 'on' ? configured.tagStart : '';
            chat._cotTagEnd = configured.tagMode === 'on' ? configured.tagEnd : '';
        }
        if (latestTurnProtectionEnabled && latestTurnIds.length) {
            const protectedTurn = protectLatestConversationTurn(messages, latestTurnIds);
            messages = protectedTurn.messages;
            if (protectedTurn.protectedCount !== latestTurnIds.length) throw new Error('最新轮次保护失败：当前用户消息在请求组装阶段缺失');
        }
        const keepLeadingSystem = provider === 'claude' && typeof ovoClaudeNativeSystemEnabled === 'function' && ovoClaudeNativeSystemEnabled()
            && typeof resolveApiProtocol === 'function' && resolveApiProtocol(apiConfig) === 'anthropic';
        const outgoingMessages = normalizeMessagesForProvider(messages, provider, { keepLeadingSystem });
        requestBody = {
            model: model, 
            messages: outgoingMessages, 
            stream: streamEnabled,
            temperature: db.apiSettings.temperature !== undefined ? db.apiSettings.temperature : 1.0
        };
        if (activeCotRuntime?.nativeThinking) requestBody.__ovoThinking = activeCotRuntime.nativeThinking;
        
        // --- 联网搜索支持 (仅为主聊天 API 请求启用) ---
        if (!isBackground && !isSummary && chatType === 'private' && chat.webSearchEnabled) {
            let customPayload = null;
            if (chat.webSearchPayload && chat.webSearchPayload.trim()) {
                try {
                    customPayload = JSON.parse(chat.webSearchPayload.trim());
                } catch (e) {
                    console.error("解析自定义联网参数 JSON 失败:", e);
                }
            }

            if (customPayload && typeof customPayload === 'object') {
                // 如果用户提供了自定义参数，将其合并进 requestBody
                Object.assign(requestBody, customPayload);
            } else {
                // 如果没有自定义参数，使用原生兼容方案
                if (provider === 'gemini') {
                    requestBody.tools = [{ googleSearch: {} }];
                } else {
                    requestBody.tools = [{ type: 'web_search' }];
                }
            }
        }
        }
        if (provider === 'gemini' && db.cotSettings?.modePolicies) {
            let geminiCotMode = 'chat';
            if (chatType === 'private' && chat.activeNodeId && chat.nodes) {
                const activeNode = chat.nodes.find(node => node.id === chat.activeNodeId);
                const baseMode = activeNode?.customConfig?.baseMode || (activeNode?.type === 'offline' || (activeNode?.type === 'spinoff' && activeNode?.spinoffMode === 'offline') ? 'offline' : 'online');
                if (baseMode === 'offline') geminiCotMode = 'offline';
            }
            const geminiPolicy = db.cotSettings.modePolicies[geminiCotMode];
            if (geminiPolicy?.runMode) {
                const charCot = chatType === 'private' && chat.cotSettings?.enabled ? chat.cotSettings : null;
                const geminiCotEnabled = geminiCotMode === 'offline' ? (charCot ? charCot.offlineEnabled : db.cotSettings.offlineEnabled) : (charCot ? charCot.chatEnabled : db.cotSettings.enabled);
                const presetId = geminiCotMode === 'offline' ? (charCot?.activeOfflinePresetId || db.cotSettings.activeOfflinePresetId || 'default_offline') : (charCot?.activePresetId || db.cotSettings.activePresetId || 'default');
                const systemText = requestBody.system_instruction?.parts?.map(part => part.text || '').join('\n') || requestBody.systemInstruction?.parts?.map(part => part.text || '').join('\n') || '';
                const pseudoMessages = systemText ? [{ role: 'system', content: systemText }] : [];
                (requestBody.contents || []).forEach(content => {
                    pseudoMessages.push({ role: content.role === 'model' ? 'assistant' : 'user', ...(content.__ovoMessageId ? { __ovoMessageId: content.__ovoMessageId } : {}), content: (content.parts || []).map(part => {
                        if (part.text !== undefined) return { type: 'text', text: part.text };
                        const inline = part.inline_data || part.inlineData;
                        if (inline) return { type: 'image_url', image_url: { url: `data:${inline.mime_type || inline.mimeType};base64,${inline.data}` } };
                        return { type: 'text', text: '' };
                    }) });
                });
                activeCotRuntime = await applyConfiguredCotPolicy(pseudoMessages, { mode: geminiCotMode, scope: isBackground ? 'background' : (chatType === 'group' ? 'group' : 'chat'), provider, model, nodeId: apiConfig._nodeId || '', presetId, cotEnabled: geminiCotEnabled, quickReply: !!db.apiSettings?.quickReplyEnabled });
                if (latestTurnProtectionEnabled && latestTurnIds.length) {
                    const protectedTurn = protectLatestConversationTurn(activeCotRuntime.messages, latestTurnIds);
                    activeCotRuntime.messages = protectedTurn.messages;
                    if (protectedTurn.protectedCount !== latestTurnIds.length) throw new Error('最新轮次保护失败：Gemini 请求组装阶段缺少当前用户消息');
                }
                chat._cotDisplayMode = activeCotRuntime.displayMode || '';
                chat._cotTagStart = activeCotRuntime.tagMode === 'on' ? activeCotRuntime.tagStart : '';
                chat._cotTagEnd = activeCotRuntime.tagMode === 'on' ? activeCotRuntime.tagEnd : '';
                const converted = toGeminiContents(activeCotRuntime.messages);
                requestBody.contents = converted.contents;
                if (converted.systemInstruction) requestBody.systemInstruction = converted.systemInstruction;
                delete requestBody.system_instruction;
                if (activeCotRuntime.nativeThinking) requestBody.__ovoThinking = activeCotRuntime.nativeThinking;
            }
        }
        if (replyTask) {
            replyTask.state = replyOptions.recoveryTaskId ? 'recovering' : 'requesting';
            replyTask.provider = provider;
            replyTask.model = model;
            replyTask.streamEnabled = !!streamEnabled;
            traceStage('存一下进度');
            await window.ReplyResilience.flush(replyTask);
        }
        traceStage('请求拼好了，准备发出');
        startReplyWatchdog();
        if (!isBackground && !isSummary && window.McpChatOrchestrator && window.mcpManager) {
            if (typeof window.mcpManager.whenReady === 'function') {
                traceStage('等 MCP 工具读出来');
                await window.mcpManager.whenReady(8000);
            }
            const latestMcpUserMessage = [...(chat.history || [])].reverse().find(message => message && message.role === 'user' && !message.excludeFromContext);
            const mcpCatalog = window.McpChatOrchestrator.createCatalog(chat, latestMcpUserMessage);
            if (mcpCatalog.length) {
                const signal = requestAbortController ? requestAbortController.signal : undefined;
                const initialMessages = provider === 'gemini' ? [...(requestBody.contents || [])] : [...(requestBody.messages || [])];
                if (latestTurnProtectionEnabled && latestTurnIds.length) {
                    const check = validateAndStripLatestTurnProtection(
                        provider === 'gemini' ? { contents: initialMessages } : { messages: initialMessages },
                        provider === 'gemini' ? 'gemini' : 'openai_chat',
                        latestTurnIds
                    );
                    recordLatestTurnProtectionCheck(check);
                    if (!check.valid) throw new Error('最新轮次保护校验失败：MCP 请求未以本轮用户消息作为对话触发点');
                }
                // 工具回合不走流式：每轮的思考、token 记下来，最后拼回这一轮回复
                const toolTokenRecords = [];
                const toolReasoning = [];
                const toolRoundTexts = []; // 每轮带工具调用时写的正文：手写 <thinking> 会写在这里，最后只留最终轮正文，所以单独收
                const toolProtocol = typeof resolveApiProtocol === 'function' ? resolveApiProtocol(apiConfig) : (apiConfig.apiProtocol || (provider === 'gemini' ? 'gemini' : 'openai_chat'));
                const toolThinking = requestBody.__ovoThinking;
                const toolBaseLength = initialMessages.length;
                let lastToolDefinitions = [];
                // 思维链实时小框（开关关着时 token 为 null，下面都不做事）
                const mcpThinkLive = !isBackground && window.OvoThinkingLive ? window.OvoThinkingLive : null;
                const mcpThinkToken = mcpThinkLive ? mcpThinkLive.begin(chatId, chatType) : null;
                let mcpLiveHasThinking = false;
                const sendToolAwareRequest = async input => {
                    let toolRequestBody;
                    let toolEndpoint;
                    let toolHeaders = null;
                    if (input.tools && input.tools.length) lastToolDefinitions = input.tools;
                    if (toolProtocol === 'anthropic' && provider !== 'gemini') {
                        // Anthropic 协议走原生 /v1/messages：思考配置、缓存、自定义参数都和平时一样，
                        // 工具回合的 thinking 块原样传回去（带工具时官方要求这样）
                        const { __ovoThinking: _ignoredThinking, ...baseBody } = requestBody;
                        const prepared = prepareAiProviderRequest(apiConfig, { ...baseBody, __ovoThinking: toolThinking, messages: input.messages.slice(0, toolBaseLength), stream: false }, { 'Content-Type': 'application/json' }, '', false);
                        const extra = [];
                        input.messages.slice(toolBaseLength).forEach(message => {
                            if (!message) return;
                            if (message.role === 'tool') {
                                const resultText = typeof message.content === 'string' ? message.content : JSON.stringify(message.content || '');
                                const resultImages = Array.isArray(message.__images) ? message.__images : [];
                                // 工具返回的图片作为真正的图片放进 tool_result，模型能直接看
                                const block = { type: 'tool_result', tool_use_id: message.tool_call_id, content: resultImages.length
                                    ? [{ type: 'text', text: resultText }, ...resultImages.map(image => ({ type: 'image', source: { type: 'base64', media_type: image.mimeType || 'image/png', data: image.data } }))]
                                    : resultText };
                                const prev = extra[extra.length - 1];
                                if (prev && prev.role === 'user' && Array.isArray(prev.content) && prev.content.every(b => b.type === 'tool_result')) prev.content.push(block);
                                else extra.push({ role: 'user', content: [block] });
                                return;
                            }
                            if (message.role === 'assistant' && Array.isArray(message.__anthropicContent)) {
                                extra.push({ role: 'assistant', content: message.__anthropicContent });
                                return;
                            }
                            extra.push({ role: message.role === 'assistant' ? 'assistant' : 'user', content: typeof message.content === 'string' ? message.content : JSON.stringify(message.content || '') });
                        });
                        const definitions = (lastToolDefinitions || []).map(tool => tool.function).filter(Boolean)
                            .map(fn => ({ name: fn.name, description: fn.description || '', input_schema: fn.parameters || { type: 'object', properties: {} } }));
                        if (extra.length && window.OvoCacheMode?.dropLeadingSystemMark) window.OvoCacheMode.dropLeadingSystemMark(prepared.body);
                        const tailed = extra.length && window.OvoCacheMode?.markTail ? window.OvoCacheMode.markTail(extra) : extra;
                        const breakpointsBefore = (JSON.stringify(prepared.body).match(/"cache_control"/g) || []).length;
                        toolRequestBody = { ...prepared.body, messages: [...prepared.body.messages, ...(breakpointsBefore < 4 ? tailed : extra)], stream: false };
                        if (definitions.length) {
                            toolRequestBody.tools = definitions;
                            // 开着思考时官方只允许 auto / none
                            toolRequestBody.tool_choice = input.forceFinal ? { type: 'none' } : (input.requireTool && !toolRequestBody.thinking ? { type: 'any' } : { type: 'auto' });
                        }
                        toolEndpoint = prepared.endpoint;
                        toolHeaders = prepared.headers;
                    } else if (provider === 'gemini') {
                        const contents = input.messages.map(message => {
                            if (message && Array.isArray(message.parts)) return message;
                            if (message && message.role === 'tool') {
                                let responseValue;
                                try { responseValue = JSON.parse(message.content || '{}'); } catch (error) { responseValue = { result: String(message.content || '') }; }
                                const resultImages = Array.isArray(message.__images) ? message.__images : [];
                                return { role: 'user', parts: [{ functionResponse: { name: message.name, response: responseValue } }, ...resultImages.map(image => ({ inlineData: { mimeType: image.mimeType || 'image/png', data: image.data } }))] };
                            }
                            return { role: message.role === 'assistant' ? 'model' : 'user', parts: [{ text: typeof message.content === 'string' ? message.content : JSON.stringify(message.content || '') }] };
                        });
                        const functionDeclarations = (input.tools || []).map(tool => tool.function).filter(Boolean).map(fn => ({ name: fn.name, description: fn.description, parameters: fn.parameters }));
                        const nativeTools = (requestBody.tools || []).filter(tool => !tool.functionDeclarations);
                        toolRequestBody = {
                            ...requestBody,
                            contents,
                            tools: functionDeclarations.length ? [...nativeTools, { functionDeclarations }] : nativeTools,
                            generationConfig: { ...(requestBody.generationConfig || {}) },
                            ...(input.requireTool && functionDeclarations.length ? { toolConfig: { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: functionDeclarations.map(item => item.name) } } } : {})
                        };
                        toolEndpoint = `${url}/v1beta/models/${model}:generateContent?key=${getRandomValue(key)}`;
                    } else {
                        const { __ovoThinking: _ignoredThinking, ...baseBody } = requestBody;
                        // 和平时一样给系统提示词、历史末尾打缓存断点，再给这次请求的末尾打一个
                        // tool 消息带不了图片：一串工具结果之后补一条 user 消息放图片，模型才看得见
                        let toolMessages = [];
                        input.messages.forEach((message, index) => {
                            if (message && message.role === 'tool' && message.__images) {
                                const { __images: _images, ...clean } = message;
                                toolMessages.push(clean);
                            } else toolMessages.push(message);
                            if (index < toolBaseLength) return;
                            const next = input.messages[index + 1];
                            if (!message || message.role !== 'tool' || (next && next.role === 'tool')) return;
                            // 往回收集这一串工具结果里的图片
                            const images = [];
                            for (let i = index; i >= toolBaseLength && input.messages[i] && input.messages[i].role === 'tool'; i--) {
                                images.unshift(...(input.messages[i].__images || []));
                            }
                            if (images.length) toolMessages.push({ role: 'user', content: [
                                { type: 'text', text: '[系统：以下是刚才工具返回的图片，不是珂珂发的]' },
                                ...images.map(image => ({ type: 'image_url', image_url: { url: `data:${image.mimeType || 'image/png'};base64,${image.data}` } }))
                            ] });
                        });
                        const baseToolMessages = toolMessages;
                        const cacheMode = window.OvoCacheMode;
                        if (cacheMode) {
                            try {
                                toolMessages = cacheMode.applyOpenAiBreakpoints(toolMessages, cacheMode.historyBreakpoints(toolMessages), baseBody.model || model);
                                if (toolMessages.length > toolBaseLength) toolMessages = cacheMode.markTail(toolMessages, baseBody.model || model);
                            } catch (error) { toolMessages = baseToolMessages; }
                        }
                        toolRequestBody = {
                            ...baseBody,
                            messages: toolMessages,
                            ...(apiConfig.customBody || {}),
                            stream: false,
                            ...(input.tools && input.tools.length ? { tools: input.tools, tool_choice: input.forceFinal ? 'none' : input.requireTool ? 'required' : 'auto' } : { tools: undefined, tool_choice: undefined })
                        };
                        // 平时的思考开关（reasoning_effort 等）工具回合也要带上，不然思考就没了
                        try { applyNativeThinkingConfig(toolRequestBody, toolProtocol, model, toolThinking); } catch (error) { console.warn('[MCP] thinking config skipped', error); }
                        toolEndpoint = `${url}/v1/chat/completions`;
                    }
                    // 缓存诊断只比每轮回复的第一次请求，看它和上一轮回复比是从哪里断开的
                    if (!toolTokenRecords.length && window.OvoCacheMode) { try { window.OvoCacheMode.recordRequest(chat.id, toolRequestBody); } catch (error) { /* 诊断失败不影响回复 */ } }
                    if (!toolTokenRecords.length && chatType === 'private' && window.OvoProactive?.captureRequest) window.OvoProactive.captureRequest(chat, { protocol: toolProtocol === 'anthropic' && provider !== 'gemini' ? 'anthropic' : toolProtocol, body: toolRequestBody });
                    const toolTokenRecord = typeof recordChatTokenRequest === 'function' ? recordChatTokenRequest(chat, chatType, toolRequestBody, apiConfig, { history: historySlice, systemPrompt, scope: 'tools', roundId: replyTask?.id || '' }) : null;
                    const roundNo = toolTokenRecords.length + 1;
                    const sendRound = body => fetchRetryingStaleConnection(toolEndpoint, {
                        method: 'POST',
                        headers: toolHeaders || (provider === 'gemini' ? { 'Content-Type': 'application/json' } : { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }),
                        body: JSON.stringify(body),
                        signal
                    });
                    let payload = null;
                    let streamedThisRound = false;
                    // Claude 原生协议：这一轮也走流式，思考边想边进小框；流里出任何岔子就退回下面的非流式重来这一轮
                    if (toolHeaders && streamEnabled) {
                        traceStage(`带工具的第 ${roundNo} 轮：边想边收`);
                        touchReplyProgress(OVO_TOOL_ROUND_IDLE_TIMEOUT_MS);
                        let streamResponse;
                        try { streamResponse = await sendRound({ ...toolRequestBody, stream: true }); } catch (error) { if (toolTokenRecord) toolTokenRecord.status = 'failed'; throw error; }
                        if (toolTokenRecord) { toolTokenRecord.status = streamResponse.ok ? 'responded' : 'failed'; toolTokenRecord.headersAt = Date.now(); }
                        if (!streamResponse.ok) throw new Error(`MCP 工具回合 API 错误：${streamResponse.status} ${(await streamResponse.text()).slice(0, 300)}`);
                        let roundThought = false;
                        let roundText = '';
                        try {
                            payload = await readAnthropicToolStream(streamResponse, {
                                signal,
                                onProgress: () => touchReplyProgress(OVO_TOOL_ROUND_IDLE_TIMEOUT_MS),
                                onThinking: delta => {
                                    if (delta) { toolLivePartial.used = true; toolLivePartial.reasoning += delta; }
                                    if (!mcpThinkToken || !delta) return;
                                    if (!roundThought && mcpLiveHasThinking) mcpThinkLive.pushNative(mcpThinkToken, '\n\n');
                                    roundThought = true; mcpLiveHasThinking = true;
                                    mcpThinkLive.pushNative(mcpThinkToken, delta);
                                },
                                onText: delta => {
                                    roundText += delta;
                                    toolLivePartial.used = true; toolLivePartial.text = roundText;
                                    if (mcpThinkToken && !mcpLiveHasThinking) mcpThinkLive.pushTagged(mcpThinkToken, roundText);
                                }
                            });
                            streamedThisRound = true;
                        } catch (error) {
                            if ((signal && signal.aborted) || (error && error.name === 'AbortError')) throw error;
                            console.warn('[MCP] 流式工具回合没收完整，这一轮改用非流式重来', error);
                            payload = null;
                        }
                    }
                    if (!payload) {
                    let toolResponse;
                    traceStage(`带工具的第 ${roundNo} 轮：等他整轮想完写完（这种不会边想边出字）`);
                    touchReplyProgress(OVO_TOOL_ROUND_IDLE_TIMEOUT_MS);
                    try { toolResponse = await sendRound(toolRequestBody); } catch (error) { if (toolTokenRecord) toolTokenRecord.status = 'failed'; throw error; }
                    if (toolTokenRecord) { toolTokenRecord.status = toolResponse.ok ? 'responded' : 'failed'; toolTokenRecord.headersAt = Date.now(); }
                    traceStage(`第 ${roundNo} 轮连上了，正在收完整回复`);
                    touchReplyProgress(OVO_TOOL_ROUND_IDLE_TIMEOUT_MS);
                    if (!toolResponse.ok) throw new Error(`MCP 工具回合 API 错误：${toolResponse.status} ${(await toolResponse.text()).slice(0, 300)}`);
                    payload = await toolResponse.json();
                    }
                    if (toolTokenRecord && typeof captureChatTokenUsage === 'function') captureChatTokenUsage(chat, payload, toolTokenRecord);
                    if (toolTokenRecord) { toolTokenRecord.doneAt = Date.now(); toolTokenRecord.firstOutputAt = toolTokenRecord.doneAt; toolTokenRecords.push(toolTokenRecord); }
                    try {
                        const extractedTool = extractAiProviderResponse(payload, toolHeaders ? 'anthropic' : provider === 'gemini' ? 'gemini' : 'openai');
                        if (extractedTool && extractedTool.reasoning && extractedTool.reasoning.trim()) {
                            toolReasoning.push(extractedTool.reasoning.trim());
                            // 没走流式的这一轮：想完一次性放进小框
                            if (mcpThinkToken && !streamedThisRound) {
                                mcpThinkLive.pushNative(mcpThinkToken, (mcpLiveHasThinking ? '\n\n' : '') + extractedTool.reasoning.trim());
                                mcpLiveHasThinking = true;
                            }
                        }
                    } catch (error) { console.warn('[MCP] reasoning extract failed', error); }
                    touchReplyProgress();
                    try {
                        const roundText = provider === 'gemini'
                            ? (payload.candidates?.[0]?.content?.parts || []).filter(part => part && part.text && !part.thought).map(part => part.text).join('')
                            : toolHeaders
                                ? (Array.isArray(payload.content) ? payload.content : []).filter(block => block && block.type === 'text').map(block => block.text || '').join('')
                                : (typeof payload.choices?.[0]?.message?.content === 'string' ? payload.choices[0].message.content : '');
                        toolRoundTexts.push(roundText || '');
                    } catch (_) { toolRoundTexts.push(''); }
                    if (provider === 'gemini') {
                        const assistantMessage = payload.candidates?.[0]?.content || { role: 'model', parts: [] };
                        const parts = assistantMessage.parts || [];
                        return {
                            text: parts.filter(part => part && part.text && !part.thought).map(part => part.text).join(''),
                            assistantMessage,
                            toolCalls: parts.filter(part => part && part.functionCall).map((part, index) => ({ id: `gemini_${Date.now()}_${index}`, name: part.functionCall.name, arguments: part.functionCall.args || {} }))
                        };
                    }
                    if (toolHeaders) {
                        const blocks = Array.isArray(payload.content) ? payload.content : [];
                        const calls = blocks.filter(block => block && block.type === 'tool_use').map(block => ({ id: block.id, name: block.name, arguments: block.input || {} }));
                        const text = blocks.filter(block => block && block.type === 'text').map(block => block.text || '').join('');
                        return {
                            text,
                            assistantMessage: {
                                role: 'assistant',
                                content: text,
                                __anthropicContent: blocks,
                                ...(calls.length ? { tool_calls: calls.map(call => ({ id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } })) } : {})
                            },
                            toolCalls: calls
                        };
                    }
                    const assistantMessage = payload.choices?.[0]?.message || {};
                    return {
                        text: typeof assistantMessage.content === 'string' ? assistantMessage.content : '',
                        assistantMessage,
                        toolCalls: (assistantMessage.tool_calls || []).map(call => ({ id: call.id, name: call.function && call.function.name, arguments: call.function && call.function.arguments }))
                    };
                };
                let mcpResponse;
                try {
                    mcpResponse = await window.McpChatOrchestrator.run({ chat, messages: initialMessages, signal, send: sendToolAwareRequest });
                } catch (error) {
                    if (mcpThinkToken) mcpThinkLive.abort(mcpThinkToken);
                    throw error;
                }
                if (mcpThinkToken) mcpThinkLive.finish(mcpThinkToken);
                // 手写思维链：调工具那几轮写的 <thinking> 也收回来，不然最后的回复里没有，小苹果就没了
                if (mcpResponse && !/<(thinking|think)>/i.test(mcpResponse)) {
                    const tagged = [];
                    toolRoundTexts.slice(0, -1).forEach(text => {
                        const source = String(text || '');
                        const re = /<(thinking|think)>([\s\S]*?)(?:<\/\1>|$)/gi;
                        let m;
                        while ((m = re.exec(source)) !== null) { if (m[2].trim()) tagged.push(m[2].trim()); }
                    });
                    if (tagged.length) toolReasoning.push(...tagged);
                }
                if (toolReasoning.length && mcpResponse && !/<(thinking|think)>/i.test(mcpResponse)) {
                    const reasoning = toolReasoning.join('\n\n');
                    chat._lastNativeReasoning = reasoning;
                    mcpResponse = `<thinking>${reasoning}</thinking>\n${mcpResponse}`;
                }
                if (toolTokenRecords.length) activeTokenRecord = mergeToolTokenRecords(toolTokenRecords);
                if (replyTask) window.ReplyResilience.checkpoint(replyTask, mcpResponse || '', '', { state: 'finalizing' });
                await finalizeReply(mcpResponse || '');
                return true;
            }
        }
        console.log('[DEBUG] AutoReply Request:', provider, model,
            'messages:', (requestBody.contents || requestBody.messages || []).length);
        let endpoint = (provider === 'gemini') ? `${url}/v1beta/models/${model}:streamGenerateContent?key=${getRandomValue(key)}` : `${url}/v1/chat/completions`;
        let headers = (provider === 'gemini') ? {'Content-Type': 'application/json'} : {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${key}`
        };
        // prepareAiProviderRequest 自己复制请求体；保留原对象供重试，避免额外序列化图片。
        const unpreparedRequestBody = requestBody;
        const preparedRequest = prepareAiProviderRequest(apiConfig, requestBody, headers, endpoint, streamEnabled);
        requestBody = preparedRequest.body; headers = preparedRequest.headers; endpoint = preparedRequest.endpoint; provider = preparedRequest.provider;
        if (latestTurnProtectionEnabled && latestTurnIds.length) {
            const check = validateAndStripLatestTurnProtection(requestBody, preparedRequest.protocol, latestTurnIds);
            stripLatestTurnProtectionMetadata(unpreparedRequestBody);
            recordLatestTurnProtectionCheck(check);
            if (!check.valid) throw new Error('最新轮次保护校验失败：最终请求未以本轮用户消息作为对话触发点');
        }
        if (!isBackground && !isSummary && window.OvoCacheMode) window.OvoCacheMode.recordRequest(chat.id, requestBody);
        if (!isBackground && !isSummary && chatType === 'private' && window.OvoProactive?.captureRequest) window.OvoProactive.captureRequest(chat, { protocol: preparedRequest.protocol, body: requestBody });
        const sendPrepared = async (targetEndpoint, targetHeaders, targetBody, tokenSettings = apiConfig) => {
            const tokenRecord = typeof recordChatTokenRequest === 'function' ? recordChatTokenRequest(chat, chatType, targetBody, tokenSettings, {
                history: historySlice, systemPrompt, scope: isBackground ? 'background' : isSummary ? 'summary' : 'chat', memberId: replyOptions.member?.id || '', roundId: replyTask?.id || ''
            }) : null;
            try {
                traceStage('已发出，等他开口');
                const preparedResponse = await fetchRetryingStaleConnection(targetEndpoint, {
                    method: 'POST', headers: targetHeaders, body: JSON.stringify(targetBody),
                    signal: requestAbortController ? requestAbortController.signal : undefined
                });
                if (tokenRecord) { tokenRecord.status = preparedResponse.ok ? 'responded' : 'failed'; tokenRecord.headersAt = Date.now(); preparedResponse._ovoTokenRecord = tokenRecord; if (preparedResponse.ok) activeTokenRecord = tokenRecord; }
                traceStage(preparedResponse.ok ? '连上了，正在收' : `接口报错 ${preparedResponse.status}`);
                touchReplyProgress();
                return preparedResponse;
            } catch (error) { if (tokenRecord) tokenRecord.status = 'failed'; throw error; }
        };
        let response;
        const triedRoleFallbacks = new Set();
        try { response = await sendPrepared(endpoint, headers, requestBody); }
        catch (error) {
            if (!apiConfig._roleBinding || requestAbortController?.signal.aborted) throw error;
            let lastError = error;
            for (const fallbackConfig of getApiFallbackConfigsForFeature(apiFeature, apiConfig._nodeId || '', apiConfig)) {
                triedRoleFallbacks.add(fallbackConfig._nodeId || 'system');
                try {
                    const fallbackStream = fallbackConfig.streamEnabled ?? streamEnabled;
                    const next = prepareAiProviderRequest(fallbackConfig, unpreparedRequestBody, getApiConfigHeaders(fallbackConfig), getApiConfigEndpoint(fallbackConfig, fallbackStream), fallbackStream);
                    response = await sendPrepared(next.endpoint, next.headers, next.body, fallbackConfig);
                    if (response.ok) { streamEnabled = fallbackStream; provider = next.provider; apiConfig = { ...fallbackConfig, _roleBinding: { ...fallbackConfig._roleBinding, usedFallback: true } }; break; }
                } catch (fallbackError) { lastError = fallbackError; if (requestAbortController?.signal.aborted) throw fallbackError; }
            }
            if (!response) throw lastError;
        }
        if (!response.ok) {
            const firstErrorText = await response.text();
            let failureMode = activeCotRuntime?.prefillFailure;
            if (response.status === 400 && failureMode === 'ask') {
                failureMode = await resolveCotPerRequestChoice('预填不兼容处理', ['retry_without', 'retry_simulated', 'error']);
            }
            if (response.status === 400 && (failureMode === 'retry_without' || failureMode === 'retry_simulated')) {
                const retryBody = JSON.parse(JSON.stringify(unpreparedRequestBody));
                const last = retryBody.messages?.[retryBody.messages.length - 1];
                if (last?.role === 'assistant') retryBody.messages.pop();
                if (failureMode === 'retry_simulated') retryBody.messages.push({ role: 'user', content: activeCotRuntime.simulatedPrefillContent || '请遵循已配置的回复开头与格式要求。' });
                const retryPrepared = prepareAiProviderRequest(apiConfig, retryBody, headers, endpoint, streamEnabled);
                requestBody = retryPrepared.body; headers = retryPrepared.headers; endpoint = retryPrepared.endpoint; provider = retryPrepared.provider;
                response = await sendPrepared(endpoint, headers, requestBody);
            }
            if (!response.ok) {
                const fallbacks = typeof getApiFallbackConfigsForFeature === 'function' ? getApiFallbackConfigsForFeature(apiFeature, apiConfig._nodeId || '', apiConfig) : [];
                for (const fallbackConfig of fallbacks) {
                    if (triedRoleFallbacks.has(fallbackConfig._nodeId || 'system')) continue;
                    try {
                        const fallbackStream = apiConfig._roleBinding ? fallbackConfig.streamEnabled ?? streamEnabled : streamEnabled;
                        const fallbackEndpoint = getApiConfigEndpoint(fallbackConfig, fallbackStream);
                        const fallbackHeaders = getApiConfigHeaders(fallbackConfig);
                        const fallbackPrepared = prepareAiProviderRequest(fallbackConfig, unpreparedRequestBody, fallbackHeaders, fallbackEndpoint, fallbackStream);
                        response = await sendPrepared(fallbackPrepared.endpoint, fallbackPrepared.headers, fallbackPrepared.body, fallbackConfig);
                        if (response.ok) { streamEnabled = fallbackStream; provider = fallbackPrepared.provider; apiConfig = { ...fallbackConfig, _roleBinding: fallbackConfig._roleBinding ? { ...fallbackConfig._roleBinding, usedFallback: true } : undefined }; break; }
                    } catch (fallbackError) { if (!apiConfig._roleBinding || requestAbortController?.signal.aborted) throw fallbackError; }
                }
            }
            if (!response.ok) {
                const errorText = response.bodyUsed ? firstErrorText : await response.text();
                const error = new Error(`API Error: ${response.status} ${errorText}`);
                error.response = response;
                throw error;
            }
        }
        
        if (streamEnabled) {
            const streamedResponse = await processStream(response, chat, provider, chatId, chatType, isBackground, isCharBlockedMonologue, replyTask, requestAbortController ? requestAbortController.signal : null, touchReplyProgress);
            await finalizeReply(streamedResponse);
        } else {
            let result;
            try {
                result = await response.json();
                touchReplyProgress();
                if (typeof captureChatTokenUsage === 'function') captureChatTokenUsage(chat, result, response._ovoTokenRecord);
                if (response._ovoTokenRecord) response._ovoTokenRecord.firstOutputAt = response._ovoTokenRecord.doneAt = Date.now();
                console.log('【API完整响应数据】:', result);
            } catch (e) {
                const text = await response.text();
                console.error("Failed to parse JSON:", text);
                throw new Error(`API返回了非JSON格式数据 (可能是网页HTML)。请检查API地址是否正确。原始内容开头: ${text.substring(0, 50)}...`);
            }

            let fullResponse = "";
            const extracted = extractAiProviderResponse(result, provider);
            fullResponse = extracted.content;
            
            // === 【补丁：把被吃掉的开头补回来】 ===
            // 仅在 CoT 开启且检测到闭合标签时补全
            let isOfflineNode = false;
            if (chatType === 'private' && chat.activeNodeId && chat.nodes) {
                const activeNode = chat.nodes.find(n => n.id === chat.activeNodeId);
                if (activeNode) {
                    let baseMode = (activeNode.customConfig && activeNode.customConfig.baseMode) ? activeNode.customConfig.baseMode : 
                                   (activeNode.type === 'offline' || (activeNode.type === 'spinoff' && activeNode.spinoffMode === 'offline') ? 'offline' : 'online');
                    if (baseMode === 'offline') {
                        isOfflineNode = true;
                    }
                }
            }
            
            let useCharCot = false;
            if (chatType === 'private' && chat.cotSettings && chat.cotSettings.enabled) {
                useCharCot = true;
            }
            
            let cotEnabled = false;
            if (isOfflineNode) {
                cotEnabled = useCharCot ? chat.cotSettings.offlineEnabled : (db.cotSettings && db.cotSettings.offlineEnabled);
            } else {
                cotEnabled = useCharCot ? chat.cotSettings.chatEnabled : (db.cotSettings && db.cotSettings.enabled);
            }
            // 【修改】去掉了 !isBackground，确保后台模式也能正确补全标签
            fullResponse = restoreMissingThinkingStart(fullResponse, cotEnabled, chat);
            if (extracted.reasoning) {
                chat._lastNativeReasoning = extracted.reasoning;
                fullResponse = `<thinking>${extracted.reasoning}</thinking>\n${fullResponse}`;
            }
            // ===================================
            
            
            if (replyTask) window.ReplyResilience.checkpoint(replyTask, fullResponse, extracted.reasoning || '', { state: 'finalizing' });
            await finalizeReply(fullResponse);
        }

        return true;

    } catch (error) {
        // 点了停止：已经写出来的正文留下来，当成这一版回复，不再整条丢掉
        if (error && error.name === 'AbortError' && !isBackground && !isSummary && !replyOptions.memberTask) {
            const partialText = toolLivePartial.used ? toolLivePartial.text : String(replyTask && replyTask.rawPartial || '');
            const partialReasoning = toolLivePartial.used ? toolLivePartial.reasoning : String(replyTask && replyTask.reasoningPartial || '');
            const visible = partialText.replace(/<(thinking|think)>[\s\S]*?(?:<\/\1>|$)/gi, '').trim();
            if (visible) {
                try {
                    const kept = partialReasoning.trim() && !/<(thinking|think)>/i.test(partialText)
                        ? `<thinking>${partialReasoning}</thinking>\n${partialText}`
                        : partialText;
                    traceStage('停下了，把写到一半的留下');
                    await finalizeReply(kept, { keepStopped: true });
                    if (typeof showToast === 'function') showToast('已停下，写到一半的这条留着');
                    return true;
                } catch (keepError) {
                    console.warn('[Reply] 停下后保留半截回复失败:', keepError);
                }
            } else {
                // 只想了一半、正文还没出：把想到一半的这段留成这一版，翻页器里也算一个版本
                const tagged = partialText.match(/<(thinking|think)>([\s\S]*?)(?:<\/\1>|$)/i);
                const thought = (partialReasoning.trim() || (tagged ? tagged[2] : '')).trim();
                if (thought && Array.isArray(chat.history)) {
                    try {
                        const thinkingMsg = {
                            id: `msg_${Date.now()}_${Math.random()}`,
                            role: 'assistant',
                            content: `<thinking>${thought}</thinking>`,
                            timestamp: Date.now(),
                            isThinking: true,
                            isContextDisabled: true,
                            thinkingDisplay: chat._cotDisplayMode || '',
                            stoppedPartial: true,
                            ...(window.OvoThinkingLive ? window.OvoThinkingLive.takeMeta(chatId) : {})
                        };
                        if (replyTask) thinkingMsg.replyRequestId = replyTask.id;
                        chat.history.push(thinkingMsg);
                        if (typeof currentChatId !== 'undefined' && currentChatId === chatId && currentChatType === chatType && typeof addMessageBubble === 'function') {
                            addMessageBubble(thinkingMsg, chatId, chatType);
                        }
                        traceStage('停下了，把想到一半的留下');
                        await persistTargetChat();
                        if (typeof showToast === 'function') showToast('已停下，想到一半的这段留着');
                        return true;
                    } catch (keepError) {
                        console.warn('[Reply] 停下后保留半截思考失败:', keepError);
                    }
                }
            }
        }
        if (replyOptions.memberTask) replyOptions.onError?.(error);
        if (replyTask && window.ReplyResilience) {
            try {
                await window.ReplyResilience.fail(
                    replyTask,
                    error,
                    error.name === 'AbortError' || error.name === 'FollowUpCancelledError'
                );
            } catch (_) { /* preserve original error handling */ }
        }
        const cutByBackground = !!(replyTask && window.ReplyResilience?.isBackgroundCut?.(replyTask, error));
        if (replyOptions.memberTask) {
            // Group orchestration owns per-member feedback and foreground controls.
        } else if (cutByBackground) {
            // 切到后台连接被系统掐了：不弹错误，切回来自动重新回复
            if (typeof showToast === 'function') showToast('切走时连接断了，正在重新回复');
        } else if (error.name === 'StorageWriteError') {
            // 保存入口已统一提示；保留恢复任务和页面回复，避免再弹 API 错误。
            console.error('Reply persistence failed:', error);
        } else if (error.name === 'AbortError') {
            if (!isBackground && typeof showToast === 'function') showToast('已暂停调用');
        } else if (error.name === 'TimeoutError') {
            if (!isBackground && typeof showToast === 'function') showToast(error.message || '回复等待超时，请重试');
            else console.error('Background Auto-Reply Timeout:', error);
        } else if (error.name !== 'FollowUpCancelledError') {
            if (!isBackground) showApiError(error);
            else console.error("Background Auto-Reply Error:", error);
        }
        return false;
    } finally {
        if (replyOptions.signal) replyOptions.signal.removeEventListener('abort', abortMemberRequest);
        stopReplyWatchdog();
        if (window.OvoThinkingLive) window.OvoThinkingLive.end(chatId);
        // 收尾的进度登记不等它：数据库卡住时「正在输入」不能跟着一直转
        if (replyTask && window.ReplyResilience) {
            const flushing = window.ReplyResilience.flush(replyTask).catch(() => {});
            await Promise.race([flushing, new Promise(resolve => setTimeout(resolve, 3000))]);
        }
        if (!isBackground && !replyOptions.memberTask) {
            if (currentReplyAbortController === requestAbortController) currentReplyAbortController = null;
            isGenerating = false;
            getReplyBtn.disabled = false;
            regenerateBtn.disabled = false;
            // 如果正在生成小剧场，不隐藏提示（让小剧场生成过程显示提示）
            if (typingIndicator && typingIndicator.getAttribute('data-theater-generating') !== 'true') {
                typingIndicator.style.display = 'none';
            }
        }
    }
}

// 带工具的 Anthropic 回合用流式收：把事件流拼回和非流式一模一样的整包（content 块、usage、stop_reason），
// 后面的代码照旧读。思考的签名、工具参数的 JSON 碎片都在这里拼；拼不对就抛错，外面退回非流式重来这一轮。
async function readAnthropicToolStream(response, { signal = null, onThinking = null, onText = null, onProgress = null } = {}) {
    if (!response.body || typeof response.body.getReader !== 'function') throw new Error('stream body unavailable');
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const blocks = [];
    const partialJson = new Map();
    let message = null;
    let usage = {};
    let stopReason = null;
    let stopSequence = null;
    let buffer = '';
    let finished = false;
    const handle = data => {
        if (!data || data === '[DONE]') return;
        const event = JSON.parse(data);
        switch (event.type) {
            case 'message_start':
                message = event.message || {};
                usage = { ...(message.usage || {}) };
                break;
            case 'content_block_start': {
                const block = { ...(event.content_block || {}) };
                if (block.type === 'text') block.text = block.text || '';
                if (block.type === 'thinking') { block.thinking = block.thinking || ''; block.signature = block.signature || ''; }
                if (block.type === 'tool_use') partialJson.set(event.index, '');
                blocks[event.index] = block;
                break;
            }
            case 'content_block_delta': {
                const block = blocks[event.index];
                const delta = event.delta || {};
                if (!block) throw new Error('delta before block start');
                if (delta.type === 'text_delta') { block.text = (block.text || '') + (delta.text || ''); if (onText) onText(delta.text || ''); }
                else if (delta.type === 'thinking_delta') { block.thinking = (block.thinking || '') + (delta.thinking || ''); if (onThinking) onThinking(delta.thinking || ''); }
                else if (delta.type === 'signature_delta') block.signature = (block.signature || '') + (delta.signature || '');
                else if (delta.type === 'input_json_delta') partialJson.set(event.index, (partialJson.get(event.index) || '') + (delta.partial_json || ''));
                else if (delta.type === 'citations_delta') { block.citations = [...(block.citations || []), delta.citation]; }
                break;
            }
            case 'content_block_stop': {
                const block = blocks[event.index];
                if (block && block.type === 'tool_use' && partialJson.has(event.index)) {
                    const raw = partialJson.get(event.index);
                    block.input = raw && raw.trim() ? JSON.parse(raw) : (block.input || {});
                    partialJson.delete(event.index);
                }
                break;
            }
            case 'message_delta':
                if (event.delta) { stopReason = event.delta.stop_reason ?? stopReason; stopSequence = event.delta.stop_sequence ?? stopSequence; }
                if (event.usage) usage = { ...usage, ...event.usage };
                break;
            case 'message_stop':
                finished = true;
                break;
            case 'error':
                throw new Error(`stream error: ${event.error?.type || ''} ${event.error?.message || ''}`.trim());
            default:
                break;
        }
    };
    const processBlock = raw => {
        const data = raw.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, '')).join('\n');
        if (data) handle(data.trim());
    };
    const abortRead = () => { void reader.cancel(signal && signal.reason ? signal.reason : undefined).catch(() => {}); };
    if (signal) { if (signal.aborted) abortRead(); else signal.addEventListener('abort', abortRead, { once: true }); }
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (onProgress) onProgress();
            buffer += decoder.decode(value, { stream: true });
            const parts = buffer.split(/\r?\n\r?\n/);
            buffer = parts.pop();
            for (const part of parts) processBlock(part);
            if (finished) { await reader.cancel().catch(() => {}); break; }
        }
        buffer += decoder.decode();
        if (buffer.trim() && !finished) processBlock(buffer);
    } finally {
        if (signal) signal.removeEventListener('abort', abortRead);
    }
    if (signal && signal.aborted) throw signal.reason || new DOMException('The operation was aborted.', 'AbortError');
    if (!message || !finished) throw new Error('stream ended early');
    if (partialJson.size) throw new Error('tool input incomplete');
    const content = blocks.filter(Boolean);
    if (content.some(block => block.type === 'thinking' && !block.signature)) throw new Error('thinking signature missing');
    return { ...message, content, stop_reason: stopReason, stop_sequence: stopSequence, usage };
}

async function processStream(response, chat, apiType, targetChatId, targetChatType, isBackground = false, isCharBlockedMonologue = false, replyTask = null, signal = null, onProgress = null) {
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let fullResponse = "", fullReasoning = "", accumulatedChunk = "";
    const tokenRecord = response._ovoTokenRecord || null;
    let streamFinished = false;
    // 思维链实时展示（开关关着时 thinkToken 为 null，下面几处都不做事）
    const thinkLive = !isBackground && window.OvoThinkingLive ? window.OvoThinkingLive : null;
    const thinkToken = thinkLive ? thinkLive.begin(targetChatId, targetChatType) : null;
    const processSseBlock = block => {
        const data = block.split(/\r?\n/)
            .filter(line => line.startsWith('data:'))
            .map(line => line.slice(5).replace(/^ /, ''))
            .join('\n');
        if (!data) return false;
        if (data.trim() === '[DONE]') return true;
        try {
            const parsed = JSON.parse(data);
            if (typeof captureChatTokenUsage === 'function') captureChatTokenUsage(chat, parsed, tokenRecord);
            const extracted = extractAiProviderResponse(parsed, apiType, true);
            fullResponse += extracted.content;
            fullReasoning += extracted.reasoning || '';
            if (tokenRecord) { if (!tokenRecord.firstOutputAt && (extracted.content || extracted.reasoning)) tokenRecord.firstOutputAt = Date.now(); tokenRecord.doneAt = Date.now(); }
            if (thinkToken) {
                if (extracted.reasoning) thinkLive.pushNative(thinkToken, extracted.reasoning);
                else if (extracted.content && !fullReasoning) thinkLive.pushTagged(thinkToken, fullResponse);
            }
        } catch (error) {
            console.warn('[ReplyStream] ignored malformed SSE event:', error);
        }
        return false;
    };
    const abortStream = () => {
        void reader.cancel(signal && signal.reason ? signal.reason : undefined).catch(() => {});
    };
    if (signal) {
        if (signal.aborted) abortStream();
        else signal.addEventListener('abort', abortStream, { once: true });
    }
    try {
        for (; ;) {
            const {done, value} = await reader.read();
            if (done) break;
            if (typeof onProgress === 'function') onProgress();
            accumulatedChunk += decoder.decode(value, {stream: true});
            if (apiType !== "gemini") {
                const parts = accumulatedChunk.split(/\r?\n\r?\n/);
                accumulatedChunk = parts.pop();
                for (const part of parts) {
                    if (processSseBlock(part)) {
                        streamFinished = true;
                        break;
                    }
                }
                if (streamFinished) {
                    await reader.cancel().catch(() => {});
                    break;
                }
            }
            if (replyTask && window.ReplyResilience) {
                window.ReplyResilience.checkpoint(replyTask, fullResponse, fullReasoning, {
                    transportBytes: (replyTask.transportBytes || 0) + (value ? value.byteLength : 0)
                });
            }
            // 语音自动播放：写完一条语音就先去合成，不等整段回复
            if (!isBackground && targetChatType === 'private' && window.OvoVoiceAutoplay && window.OvoVoiceAutoplay.streamPrefetch) window.OvoVoiceAutoplay.streamPrefetch(targetChatId, fullResponse);
        }
    } catch (error) {
        if (thinkToken) thinkLive.abort(thinkToken);
        throw error;
    } finally {
        if (signal) signal.removeEventListener('abort', abortStream);
    }
    if (signal && signal.aborted) {
        if (thinkToken) thinkLive.abort(thinkToken);
        throw signal.reason || new DOMException('The operation was aborted.', 'AbortError');
    }
    accumulatedChunk += decoder.decode();
    if (apiType !== "gemini" && accumulatedChunk.trim() && !streamFinished) {
        streamFinished = processSseBlock(accumulatedChunk);
        if (streamFinished) {
            await reader.cancel().catch(() => {});
        }
    }
    if (apiType === "gemini") {
        try {
            const parsedStream = JSON.parse(accumulatedChunk);
            fullResponse = parsedStream.map(item => {
                if (typeof captureChatTokenUsage === 'function') captureChatTokenUsage(chat, item, tokenRecord);
                const extracted = extractAiProviderResponse(item, apiType, true);
                fullReasoning += extracted.reasoning || '';
                if (thinkToken && extracted.reasoning) thinkLive.pushNative(thinkToken, extracted.reasoning);
                return extracted.content;
            }).join('');
        } catch (e) {
            console.error("Error parsing Gemini stream:", e, "Chunk:", accumulatedChunk);
            if (thinkToken) thinkLive.abort(thinkToken);
            if (!isBackground) showToast("解析Gemini响应失败");
            throw e;
        }
    }
    if (replyTask && window.ReplyResilience) window.ReplyResilience.checkpoint(replyTask, fullResponse, fullReasoning);
    if (thinkToken) thinkLive.finish(thinkToken);
    // === 【补丁：补全流式输出时丢失的开头标签】 ===
    // 无论前台后台，只要是CoT开启且被预填吃掉了开头，都要补回来
    let isOfflineNode = false;
    if (targetChatType === 'private' && chat.activeNodeId && chat.nodes) {
        const activeNode = chat.nodes.find(n => n.id === chat.activeNodeId);
        if (activeNode) {
            let baseMode = (activeNode.customConfig && activeNode.customConfig.baseMode) ? activeNode.customConfig.baseMode : 
                           (activeNode.type === 'offline' || (activeNode.type === 'spinoff' && activeNode.spinoffMode === 'offline') ? 'offline' : 'online');
            if (baseMode === 'offline') {
                isOfflineNode = true;
            }
        }
    }
    
    let useCharCot = false;
    if (targetChatType === 'private' && chat.cotSettings && chat.cotSettings.enabled) {
        useCharCot = true;
    }
    
    let cotEnabled = false;
    if (isOfflineNode) {
        cotEnabled = useCharCot ? chat.cotSettings.offlineEnabled : (db.cotSettings && db.cotSettings.offlineEnabled);
    } else {
        cotEnabled = useCharCot ? chat.cotSettings.chatEnabled : (db.cotSettings && db.cotSettings.enabled);
    }
    // 【修改】去掉了 !isBackground，确保后台模式也能正确补全标签
    fullResponse = restoreMissingThinkingStart(fullResponse, cotEnabled, chat);
    if (fullReasoning) {
        chat._lastNativeReasoning = fullReasoning;
        fullResponse = `<thinking>${fullReasoning}</thinking>\n${fullResponse}`;
    }

    // ===================
    return fullResponse;
}

/** 返回该角色在手机掌控下可见的角色与群聊（未开启角色过滤则返回全部，开启则只返回指定的角色及所在群聊） */
