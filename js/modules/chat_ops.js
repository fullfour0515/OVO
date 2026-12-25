// --- 消息操作模块 (编辑、撤回、多选、截图、历史记录管理) ---

let currentMultiSelectMode = 'delete'; // 'delete' or 'capture'

function messageCopyText(message) {
    let text = String(message.content || '');
    if (!text && Array.isArray(message.parts)) text = message.parts.filter(p => p && p.type === 'text').map(p => p.text || '').join('\n');
    text = text.replace(/\[[^\[\]]*?的(?:消息|语音|声音)[：:]([\s\S]*?)\]/g, '$1');
    const whole = text.trim().match(/^\[[^\[\]]*?[：:]([\s\S]*)\]$/);
    if (whole) text = whole[1];
    return text.trim();
}

async function copyMessageText(message) {
    const text = messageCopyText(message);
    if (!text) { showToast('这条消息没有可复制的文字'); return; }
    try {
        await navigator.clipboard.writeText(text);
    } catch (e) {
        const area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.cssText = 'position:fixed;top:-1000px;opacity:0;';
        document.body.appendChild(area);
        area.select();
        area.setSelectionRange(0, text.length);
        let ok = false;
        try { ok = document.execCommand('copy'); } catch (_) {}
        area.remove();
        if (!ok) { showToast('复制失败'); return; }
    }
    showToast('已复制');
}

function handleMessageLongPress(messageWrapper, x, y) {
    if (isInMultiSelectMode) return;
    const messageId = messageWrapper.dataset.id;
    const chat = (currentChatType === 'private') ? db.characters.find(c => c.id === currentChatId) : db.groups.find(g => g.id === currentChatId);
    const message = chat.history.find(m => m.id === messageId);
    if (!message) return;

    // The menu must not interpret command examples embedded in HTML source.
    const actionContent = window.InteractiveMessages?.sourceOf(message) ? '' : message.content;

    let menuItems = [];
    if (message.apiUsage) menuItems.push({ label: 'API 调用详情', action: () => {
        const usage = message.apiUsage;
        customAlert(`API：${usage.name}\n模型：${usage.model}\n来源：${usage.source}\n${usage.fallback ? '本次使用备用配置' : '本次使用选定配置'}${usage.elapsedMs != null ? `\n耗时：${(usage.elapsedMs / 1000).toFixed(1)} 秒` : ''}`, 'API 调用详情');
    } });

    if (message.isNodeBoundary) {
        menuItems.push({
            label: '删除节点标记',
            action: async () => {
                if (confirm('确定要删除该节点标记吗？如果是开始标记，将同时删除该节点记录。')) {
                    const char = db.characters.find(c => c.id === currentChatId);
                    if (!char) return;
                    
                    if (message.nodeAction === 'start') {
                        if (char.nodes) {
                            char.nodes = char.nodes.filter(n => n.id !== message.nodeId);
                        }
                        if (char.activeNodeId === message.nodeId) {
                            char.activeNodeId = null;
                        }
                    } else if (message.nodeAction === 'end') {
                        if (char.nodes) {
                            const node = char.nodes.find(n => n.id === message.nodeId);
                            if (node) {
                                node.status = 'active';
                                char.activeNodeId = message.nodeId;
                            }
                        }
                    }
                    
                    char.history = char.history.filter(m => m.id !== messageId);
                    
                    await saveCurrentChat();
                    renderMessages(false, true);
                    if (typeof NodeSystem !== 'undefined') {
                        NodeSystem.checkActiveNodeUI();
                    }
                    showToast('节点标记已删除');
                }
            }
        });
        
        if (menuItems.length > 0) {
            triggerHapticFeedback('medium');
            createContextMenu(menuItems, x, y);
        }
        return;
    }

    const isImageRecognitionMsg = message.parts && message.parts.some(p => p.type === 'image');
    const isVoiceMessage = /\[.*?的语音：.*?\]/.test(actionContent);
    const isStickerMessage = /\[.*?的表情包：.*?\]|\[.*?发送的表情包：.*?\]/.test(actionContent);
    const isPhotoVideoMessage = /\[.*?发来的照片\/视频：.*?\]/.test(actionContent);
    const isTransferMessage = /\[.*?给你转账：.*?\]|\[.*?的转账：.*?\]|\[.*?向.*?转账：.*?\]/.test(actionContent);
    const isGiftMessage = /\[.*?送来的礼物：.*?\]|\[.*?向.*?送来了礼物：.*?\]/.test(actionContent);
    const timeGapMatch = actionContent.match(/\[system-display:距离上次聊天已经过去 (.*?)\]/);
    
    let invisibleRegex;
    if (chat.showStatusUpdateMsg) {
        invisibleRegex = /\[.*?(?:接收|退回).*?的转账\]|\[.*?已接收礼物\]|\[system:.*?\]|\[.*?邀请.*?加入了群聊\]|\[.*?修改群名为：.*?\]|\[system-display:.*?\]|\[avatar-action:.*?\]/;
    } else {
        invisibleRegex = /\[.*?(?:接收|退回).*?的转账\]|\[.*?更新状态为：.*?\]|\[.*?已接收礼物\]|\[system:.*?\]|\[.*?邀请.*?加入了群聊\]|\[.*?修改群名为：.*?\]|\[system-display:.*?\]|\[avatar-action:.*?\]/;
    }
    const isInvisibleMessage = invisibleRegex.test(actionContent);
    const isWithdrawn = message.isWithdrawn; 

    if (!isWithdrawn) {
        if (!isImageRecognitionMsg && !isVoiceMessage && !isStickerMessage && !isPhotoVideoMessage && !isTransferMessage && !isGiftMessage && !isInvisibleMessage) {
            menuItems.push({label: '编辑', action: () => startMessageEdit(messageId)});
        }
        
        if (!isInvisibleMessage) {
            menuItems.push({label: '引用', action: () => startQuoteReply(messageId)});
        }

        if (message.role === 'user') {
            menuItems.push({label: '撤回', action: () => withdrawMessage(messageId)});
        }
    }

    if (timeGapMatch) {
        menuItems.push({
            label: '编辑时间',
            action: async () => {
                const newTime = await customPrompt('修改经过的时间', timeGapMatch[1], '编辑时间');
                if (newTime !== null && newTime.trim() !== '') {
                    message.content = `[system-display:距离上次聊天已经过去 ${newTime.trim()}]`;
                    if (message.parts && message.parts.length > 0) {
                        message.parts = [{type: 'text', text: message.content}];
                    }
                    if (typeof saveCurrentChat === 'function') await saveCurrentChat();
                    renderMessages(false, true);
                    if (typeof showToast === 'function') showToast('时间已修改');
                }
            }
        });
    }

    if (!isInvisibleMessage) {
        menuItems.push({label: '复制', action: () => copyMessageText(message)});
        menuItems.push({label: '收藏', action: () => { if (typeof addMessageToFavorites === 'function') addMessageToFavorites(messageId); }});
    }

    menuItems.push({
        label: isDebugMode ? '退出调试' : '进入调试',
        action: () => {
            isDebugMode = !isDebugMode;
            showToast(isDebugMode ? '已进入调试模式' : '已退出调试模式');
            renderMessages(false, true); 
        }
    });

    // 下载语音：检查消息对应的角色/用户配置，并保留当前聊天语音开关
    if (!isWithdrawn && !isInvisibleMessage &&
        typeof MinimaxTTSService !== 'undefined' && (message.role === 'user' ? MinimaxTTSService.isUserConfigured() : MinimaxTTSService.isConfigured()) &&
        chat.ttsConfig && chat.ttsConfig.chatTtsEnabled &&
        typeof VoiceSelector !== 'undefined') {
        menuItems.push({
            label: '下载语音',
            action: async () => {
                const isUserMsg = message.role === 'user';
                const mode = isUserMsg ? 'user' : 'char';
                // 用户消息需要用户 TTS 也配置好
                if (isUserMsg && !MinimaxTTSService.isUserConfigured()) {
                    showToast('用户 TTS 未配置');
                    return;
                }
                const voiceConfig = VoiceSelector.getVoiceConfig(currentChatId, mode);
                if (!voiceConfig || !voiceConfig.voiceId) {
                    showToast('未设置' + (isUserMsg ? '用户' : '角色') + '音色');
                    return;
                }
                // 提取纯文本
                let text = message.content || '';
                const textMatch = text.match(/^\[.*?：([\s\S]*?)\]$/);
                if (textMatch && textMatch[1]) {
                    text = textMatch[1];
                }
                text = MinimaxTTSService.cleanText(text, isUserMsg ? MinimaxTTSService.userConfig : MinimaxTTSService.config);
                if (!text) {
                    showToast('消息内容为空');
                    return;
                }
                try {
                    showToast('🔊 正在生成语音...');
                    const opts = { speed: voiceConfig.speed };
                    if (isUserMsg) opts.forUser = true;
                    await MinimaxTTSService.download(text, voiceConfig.voiceId, voiceConfig.language || 'auto', opts);
                } catch (err) {
                    console.error('[ChatOps] 下载语音失败:', err);
                    showToast('❌ 下载失败: ' + err.message);
                }
            }
        });
    }

    // 生成图片/重新生图：无论是否开启，都显示选项，在点击时判断
    if (!isWithdrawn && !isInvisibleMessage) {
        menuItems.push({
            label: isPhotoVideoMessage ? '重新生图' : '生成图片',
            action: async () => {
                const gptSettings = db.gptImageSettings || {};
                const naiSettings = db.novelAiSettings || {};
                const googleSettings = db.googleImageSettings || {};
                const stabilitySettings = db.stabilityImageSettings || {};
                
                const isGptOn = gptSettings.enabled;
                const isNaiOn = naiSettings.enabled;
                const isGoogleOn = googleSettings.enabled;
                const isStabilityOn = stabilitySettings.enabled;
                
                if (!isGptOn && !isNaiOn && !isGoogleOn && !isStabilityOn) {
                    showToast('未开启生图功能，请先在设置中开启生图引擎');
                    return;
                }
                
                const activeProvider = db.activeImageProvider || (isGptOn ? 'gpt' : isNaiOn ? 'novelai' : isGoogleOn ? 'google' : 'stability');
                if (activeProvider === 'gpt') {
                    if (!gptSettings.url || !gptSettings.key) {
                        showToast('已开启 GPT 生图，但未填写 URL 或 API Key');
                        return;
                    }
                } else if (activeProvider === 'novelai') {
                    if (!naiSettings.token && naiSettings.authMode !== 'none') {
                        showToast('已开启 NovelAI 生图，但未填写 Token');
                        return;
                    }
                } else if (activeProvider === 'google' && (!googleSettings.url || !googleSettings.key)) {
                    showToast('已开启 Google 生图，但未填写地址或 API Key');
                    return;
                } else if (activeProvider === 'stability' && (!stabilitySettings.url || !stabilitySettings.key)) {
                    showToast('已开启 Stability 生图，但未填写地址或 API Key');
                    return;
                }

                if (typeof window.retryImageGen === 'function') {
                    showToast('🎨 已加入重新生成队列...');
                    window.retryImageGen(message.id, currentChatId, currentChatType);
                } else {
                    showToast('❌ 生图组件未就绪');
                }
            }
        });
    }

    if (currentChatType === 'private' && window.OvoCacheMode) menuItems.push(...window.OvoCacheMode.menuItems(chat, message));
    menuItems.push({label: '删除', action: () => enterMultiSelectMode(messageId)});
    if (!isInvisibleMessage) {
        menuItems.push({label: '多选收藏', action: () => enterMultiSelectMode(messageId, 'favorite')});
    }
    
    // 新增：转发选项
    menuItems.push({
        label: '转发',
        action: () => {
            enterMultiSelectMode(messageId, 'forward');
        }
    });

    if (menuItems.length > 0) {
        triggerHapticFeedback('medium');
        createContextMenu(menuItems, x, y);
    }
}

function startDebugEdit(messageId) {
    exitMultiSelectMode();
    editingMessageId = messageId;
    isRawEditMode = true; 

    const chat = (currentChatType === 'private') ? db.characters.find(c => c.id === currentChatId) : db.groups.find(g => g.id === currentChatId);
    const message = chat.history.find(m => m.id === messageId);
    if (!message) return;

    const modal = document.getElementById('message-edit-modal');
    const textarea = document.getElementById('message-edit-textarea');
    const title = modal.querySelector('h3');
    const deleteBtn = document.getElementById('debug-delete-msg-btn'); 

    if (!modal.dataset.originalTitle) modal.dataset.originalTitle = title.textContent;
    title.textContent = "调试/编辑源码";

    const textMatch = message.content.match(/^\[(.*?)的消息：([\s\S]+?)\]$/);
    if (message.quote && textMatch) {
        const name = textMatch[1];
        const text = textMatch[2];
        const quoteContent = message.quote.content;
        textarea.value = `[${name}引用“${quoteContent}”并回复：${text}]`;
    } else if (window.InteractiveMessages?.sourceOf(message)) {
        textarea.value = message.parts[0].text;
    } else if (message.parts && message.parts.some(p => p.type !== 'text')) {
        // 如果是多模态消息，在调试模式下以 JSON 格式显示其结构，并保护 Base64 数据
        const partsCopy = JSON.parse(JSON.stringify(message.parts));
        partsCopy.forEach(p => {
            if (p.type === 'image' && p.data) {
                p.data = '[[BASE64_DATA_PRESERVED]]';
                if (!p.description) {
                    p.description = ''; // 预留空字段方便用户填写
                }
            }
        });
        textarea.value = JSON.stringify(partsCopy, null, 2);
    } else {
        textarea.value = message.content; 
    }

    const timestampInput = document.getElementById('message-edit-timestamp');
    const timestampGroup = document.getElementById('message-edit-timestamp-group');
    if (timestampInput && timestampGroup) {
        const date = new Date(message.timestamp);
        const Y = date.getFullYear();
        const M = String(date.getMonth() + 1).padStart(2, '0');
        const D = String(date.getDate()).padStart(2, '0');
        const h = String(date.getHours()).padStart(2, '0');
        const m = String(date.getMinutes()).padStart(2, '0');
        timestampInput.value = `${Y}-${M}-${D}T${h}:${m}`;
        timestampInput.dataset.originalValue = timestampInput.value;
        timestampGroup.style.display = 'flex';
    }
    
    if (deleteBtn) {
        deleteBtn.style.display = 'block';
        const newDeleteBtn = deleteBtn.cloneNode(true);
        deleteBtn.parentNode.replaceChild(newDeleteBtn, deleteBtn);
        
        newDeleteBtn.addEventListener('click', async () => {
            if (confirm('【调试模式】确定要永久删除这条消息吗？')) {
                const turnSnapshots = captureTurnsBeforeDelete(chat, new Set([messageId]));
                chat.history = chat.history.filter(m => m.id !== messageId);
                keepTurnsAfterDelete(chat, turnSnapshots);
                
                if (currentChatType === 'private') {
                    recalculateChatStatus(chat);
                }

                await saveCurrentChat(); 
                renderMessages(false, true); 
                cancelMessageEdit(); 
                showToast('消息已删除');
            }
        });
    }

    window.InteractiveMessages?.setupEditor(message);
    modal.classList.add('visible');
    textarea.focus();
}

function startQuoteReply(messageId) {
    const chat = (currentChatType === 'private') ? db.characters.find(c => c.id === currentChatId) : db.groups.find(g => g.id === currentChatId);
    const message = chat.history.find(m => m.id === messageId);
    if (!message) return;

    let senderName = '';
    let senderId = '';
    if (message.role === 'user') {
        senderName = currentChatType === 'private' ? window.CharacterProfile?.getUserNickname(chat) || chat.myName : chat.me.nickname;
        senderId = 'user_me';
    } else { 
        if (currentChatType === 'private') {
            senderName = chat.remarkName;
            senderId = chat.id;
        } else {
            const sender = chat.members.find(m => m.id === message.senderId);
            senderName = sender ? sender.groupNickname : '未知成员';
            senderId = sender ? sender.id : 'unknown';
        }
    }
    
    let previewContent = window.InteractiveMessages?.contextText(message) || message.content;
    const textMatch = message.content.match(/\[.*?的消息：([\s\S]+?)\]/);
    if (window.InteractiveMessages?.contextText(message)) {
        previewContent = window.InteractiveMessages.contextText(message);
    } else if (textMatch) {
        previewContent = textMatch[1];
    } else if (/\[.*?的表情包：.*?\]/.test(message.content)) {
        previewContent = '[表情包]';
    } else if (/\[.*?的语音：.*?\]/.test(message.content)) {
        previewContent = '[语音]';
    } else if (/\[.*?发来的照片\/视频：.*?\]/.test(message.content)) {
        previewContent = '[照片/视频]';
    } else if (message.parts && message.parts.some(p => p.type === 'image')) {
        previewContent = '[图片]';
    }
    
    currentQuoteInfo = {
        id: message.id,
        senderId: senderId,
        senderName: senderName,
        content: previewContent.substring(0, 100) 
    };

    const previewBar = document.getElementById('reply-preview-bar');
    previewBar.querySelector('.reply-preview-name').textContent = `回复 ${senderName}`;
    previewBar.querySelector('.reply-preview-text').textContent = currentQuoteInfo.content;
    previewBar.classList.add('visible');
    
    messageInput.focus();
}

function cancelQuoteReply() {
    currentQuoteInfo = null;
    const previewBar = document.getElementById('reply-preview-bar');
    previewBar.classList.remove('visible');
}

// 「普通消息不用套格式」开着时：长按他这一轮里的任何一个普通气泡，编辑框里出来的是这一轮连着的所有普通气泡，
// 用空行分开；保存时再按空行拆回一个个气泡（多了就加，少了就删）。语音、表情包、引用、思考、工具卡片这些不算进来，碰到就停。
let editingBubbleGroup = null;
function ovoIsPlainBubble(m) {
    if (!m || m.role !== 'assistant' || m.isThinking || m.isWithdrawn || m.quote || m.type || m.isStatusUpdate || m.hiddenFromDisplay || m.excludeFromContext) return false;
    if (window.InteractiveMessages?.sourceOf(m)) return false;
    if (Array.isArray(m.parts) && m.parts.some(part => part && part.type !== 'text')) return false;
    return typeof m.content === 'string' && /^\[[^\[\]\n]*?的消息：[\s\S]*\]$/.test(m.content.trim());
}
function ovoBubbleGroupOf(chat, messageId) {
    if (currentChatType !== 'private' || !chat || !chat.plainTextReplies) return null;
    const history = chat.history || [];
    const index = history.findIndex(m => m && m.id === messageId);
    const target = history[index];
    if (!ovoIsPlainBubble(target)) return null;
    const same = m => ovoIsPlainBubble(m) && (m.proactiveItemId || '') === (target.proactiveItemId || '');
    let start = index, end = index;
    while (start > 0 && same(history[start - 1])) start--;
    while (end < history.length - 1 && same(history[end + 1])) end++;
    if (end === start) return null;
    return history.slice(start, end + 1).map(m => m.id);
}
const ovoBubbleText = m => (m.content.trim().match(/^\[[^\[\]\n]*?的消息：([\s\S]*)\]$/) || [, m.content])[1].replace(/\[发送时间:.*?\]/g, '').trim();

function startMessageEdit(messageId) {
    exitMultiSelectMode();
    editingMessageId = messageId;
    isRawEditMode = false;
    const chat = (currentChatType === 'private') ? db.characters.find(c => c.id === currentChatId) : db.groups.find(g => g.id === currentChatId);
    const message = chat.history.find(m => m.id === messageId);
    if (!message) return;

    const modal = document.getElementById('message-edit-modal');
    const textarea = document.getElementById('message-edit-textarea');

    let contentToEdit = window.InteractiveMessages?.sourceOf(message) ? message.parts[0].text : message.content;
    const plainTextMatch = contentToEdit.match(/^\[.*?：([\s\S]*)\]$/);
    if (!window.InteractiveMessages?.sourceOf(message) && plainTextMatch && plainTextMatch[1]) {
        contentToEdit = plainTextMatch[1].trim();
    }
    if (!window.InteractiveMessages?.sourceOf(message)) contentToEdit = contentToEdit.replace(/\[发送时间:.*?\]/g, '').trim();

    editingBubbleGroup = null;
    const groupIds = ovoBubbleGroupOf(chat, messageId);
    const groupFirst = groupIds ? chat.history.find(m => m.id === groupIds[0]) : null;
    if (groupIds) {
        editingBubbleGroup = { ids: groupIds, anchorId: messageId };
        contentToEdit = groupIds.map(id => ovoBubbleText(chat.history.find(m => m.id === id))).join('\n\n');
    }

    textarea.value = contentToEdit;

    const timestampInput = document.getElementById('message-edit-timestamp');
    const timestampGroup = document.getElementById('message-edit-timestamp-group');
    if (timestampInput && timestampGroup) {
        const date = new Date(message.timestamp);
        const Y = date.getFullYear();
        const M = String(date.getMonth() + 1).padStart(2, '0');
        const D = String(date.getDate()).padStart(2, '0');
        const h = String(date.getHours()).padStart(2, '0');
        const m = String(date.getMinutes()).padStart(2, '0');
        timestampInput.value = `${Y}-${M}-${D}T${h}:${m}`;
        timestampInput.dataset.originalValue = timestampInput.value;
        timestampGroup.style.display = 'flex';
    }

    window.InteractiveMessages?.setupEditor(message);
    if (groupIds) {
        const titleEl = modal.querySelector('h3');
        if (titleEl) titleEl.textContent = `编辑这一轮（${groupIds.length} 个气泡，空行分开）`;
        if (timestampInput && groupFirst) {
            const d = new Date(groupFirst.timestamp);
            timestampInput.value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
            timestampInput.dataset.originalValue = timestampInput.value;
        }
    }
    modal.classList.add('visible');
    textarea.focus();
}

function trimToolResultsOfTurn(chat, messageId) {
    const settings = window.mcpManager?.getSettings?.() || {};
    if (settings.trimToolsOnEdit === false) return [];
    const history = chat.history || [];
    const index = history.findIndex(m => m.id === messageId);
    const edited = history[index];
    if (!edited || edited.role !== 'assistant' || edited.type === 'mcp_activity') return [];
    const isTurnBoundary = m => m && m.role === 'user' && m.type !== 'mcp_activity';
    let start = index;
    while (start > 0 && !isTurnBoundary(history[start - 1])) start--;
    let end = index;
    while (end < history.length - 1 && !isTurnBoundary(history[end + 1])) end++;
    const changed = [];
    for (let i = start; i <= end; i++) {
        const message = history[i];
        const card = message && message.type === 'mcp_activity' && message.mcpActivity;
        if (!card || card.contextTrimmed || !['success', 'failed'].includes(card.status)) continue;
        // 主动消息拉回来的几轮之间没有珂珂的消息隔开，只清跟被编辑那条同一轮的
        if ((message.proactiveItemId || '') !== (edited.proactiveItemId || '')) continue;
        changed.push({ message, card });
        message.mcpActivity = { ...card, contextTrimmed: true };
    }
    if (changed.length) showToast(`这轮的 ${changed.length} 次工具返回已移出上下文`, 'success', 1800);
    return changed;
}

// 编辑框里写成 [某某引用“原话”并回复：回复内容]：存成带引用的消息（气泡上方那条引用），内容只留回复
// 原来就有引用就改它，没有就新建；按原话去找被引用的那条，找不到时他的消息当引用她的、她的消息当引用他的
function ovoApplyQuoteEdit(chat, msg, newText) {
    const match = String(newText).match(/^\[(.*?)引用[“"]([\s\S]*?)[”"]并回复[：:]([\s\S]*?)\]$/);
    if (!match) return false;
    const name = match[1];
    const quoteContent = match[2].trim();
    const replyText = match[3];
    if (!quoteContent) {
        msg.content = `[${name}的消息：${replyText}]`;
        return true;
    }
    if (!msg.quote) msg.quote = { senderId: msg.role === 'user' ? (currentChatType === 'private' ? chat.id : 'unknown') : 'user_me' };
    msg.quote.content = quoteContent;
    const originalMessage = chat.history.slice().reverse().find(m => {
        if (m.id === msg.id || typeof m.content !== 'string') return false;
        let text = m.content;
        const plainTextMatch = text.match(/^\[.*?：([\s\S]*)\]$/);
        if (plainTextMatch && plainTextMatch[1]) text = plainTextMatch[1].trim();
        text = text.replace(/\[发送时间:.*?\]$/, '').trim();
        return text === quoteContent;
    });
    if (originalMessage) {
        msg.quote.senderId = originalMessage.role === 'user' ? 'user_me' : (originalMessage.senderId || (currentChatType === 'private' ? chat.id : 'unknown'));
        msg.quote.messageId = originalMessage.id;
    }
    msg.content = `[${name}的消息：${replyText}]`;
    return true;
}

async function saveMessageEdit() {
    const newText = document.getElementById('message-edit-textarea').value.trim();
    if (!newText || !editingMessageId) {
        cancelMessageEdit();
        return;
    }

    const chat = (currentChatType === 'private') ? db.characters.find(c => c.id === currentChatId) : db.groups.find(g => g.id === currentChatId);
    const messageIndex = chat.history.findIndex(m => m.id === editingMessageId);
    if (messageIndex === -1) {
        cancelMessageEdit();
        return;
    }

    if (editingBubbleGroup && editingBubbleGroup.anchorId === editingMessageId && currentChatType === 'private'
        && (document.getElementById('message-edit-html-mode')?.value || 'auto') !== 'html' && !isRawEditMode) {
        return saveBubbleGroupEdit(chat, editingBubbleGroup, newText);
    }
    const editType = currentChatType;
    const editId = editingMessageId;
    const htmlMode = document.getElementById('message-edit-html-mode')?.value || 'auto';
    const htmlFound = htmlMode !== 'text' && window.InteractiveMessages?.extract(newText, htmlMode === 'html');
    const originalMessage = JSON.parse(JSON.stringify(chat.history[messageIndex]));
    // 改他的回复前先把这一轮原样存一版，改过的成为翻页器里新的一版
    const rollSnapshot = window.OvoRerollPager?.captureForEdit?.(chat, editId) || null;
    if (htmlFound) {
        try {
            const resources = window.InteractiveMessages.editorResources();
            window.InteractiveMessages.apply(chat.history[messageIndex], newText, htmlMode);
            chat.history[messageIndex].interactive.resources = resources;
            const importedState = document.getElementById('message-edit-textarea').ovoImportedState;
            if (importedState !== undefined) {
                chat.history[messageIndex].interactive.state = JSON.parse(JSON.stringify(importedState));
                chat.history[messageIndex].interactive.summary = '';
            }
            chat.history[messageIndex].isStatusUpdate = false;
            delete chat.history[messageIndex].statusSnapshot;
        } catch (error) { showToast(error.message); return; }
    } else if (isRawEditMode) {
        // 尝试解析 JSON（处理多模态消息的编辑）
        let isJsonEdit = false;
        try {
            if (newText.trim().startsWith('[') && newText.trim().endsWith(']')) {
                const parsedParts = JSON.parse(newText);
                if (Array.isArray(parsedParts) && parsedParts.some(p => p.type)) {
                    isJsonEdit = true;
                    // 恢复 Base64 数据
                    const originalParts = chat.history[messageIndex].parts || [];
                    parsedParts.forEach((p, i) => {
                        if (p.type === 'image' && p.data === '[[BASE64_DATA_PRESERVED]]') {
                            const originalPart = originalParts.find(op => op.type === 'image' && op.data);
                            if (originalPart) {
                                p.data = originalPart.data;
                            }
                        }
                    });
                    chat.history[messageIndex].parts = parsedParts;
                    // 更新 content 为纯文本表示
                    chat.history[messageIndex].content = parsedParts.map(p => {
                        if (p.type === 'text' || p.type === 'html') return p.text;
                        if (p.type === 'image') return p.description ? `[图片描述：${p.description}]` : '[图片]';
                        return '';
                    }).join('');
                }
            }
        } catch (e) {
            // 不是合法的 JSON，按普通文本处理
        }

        if (!isJsonEdit) {
            if (!ovoApplyQuoteEdit(chat, chat.history[messageIndex], newText)) {
                chat.history[messageIndex].content = newText;
            }

            if (chat.history[messageIndex].parts) {
                chat.history[messageIndex].parts = [{type: 'text', text: chat.history[messageIndex].content}];
            }
        }
    } else {
        const oldContent = chat.history[messageIndex].content;
        // 插入引用写成的 [某某引用“…”并回复：…]：存成真的引用
        const quoted = ovoApplyQuoteEdit(chat, chat.history[messageIndex], newText);
        // 如果编辑的内容已经是 [xxx] 的形式（用户使用了插入模板等）直接应用新文本
        let newContent = quoted ? chat.history[messageIndex].content : newText;
        if (!quoted && !newText.match(/^\[.*?\]$/)) {
            // 普通文本，沿用原消息的前缀
            const prefixMatch = oldContent.match(/(\[.*?：)[\s\S]*\]/);
            if (prefixMatch && prefixMatch[1]) {
                const prefix = prefixMatch[1];
                newContent = `${prefix}${newText}]`;
            } else if (oldContent.startsWith('[') && oldContent.endsWith(']')) {
                // 原文有括号但没匹配到冒号，尽量保留发送者名字前缀
                const nameMatch = oldContent.match(/^\[(.*?的消息：)/);
                if (nameMatch) {
                    newContent = `${nameMatch[1]}${newText}]`;
                }
            }
        }

        chat.history[messageIndex].content = newContent;
        if (chat.history[messageIndex].parts) {
            chat.history[messageIndex].parts = [{type: 'text', text: newContent}];
        }
    }

    if (!htmlFound) {
        if (htmlMode === 'text') {
            chat.history[messageIndex].interactive = { mode: 'text' };
            chat.history[messageIndex].parts = [{ type: 'text', text: chat.history[messageIndex].content }];
        }
        else delete chat.history[messageIndex].interactive;
    }
    const timestampInput = document.getElementById('message-edit-timestamp');
    if (timestampInput && timestampInput.value) {
        if (timestampInput.value !== timestampInput.dataset.originalValue) {
            const newTime = new Date(timestampInput.value).getTime();
            if (!isNaN(newTime)) {
                chat.history[messageIndex].timestamp = newTime;
                chat.history.sort((a, b) => a.timestamp - b.timestamp);
            }
        }
    }
    
    if (currentChatType === 'private') {
        recalculateChatStatus(chat);

        if (!htmlFound && chat.statusPanel && chat.statusPanel.enabled && chat.statusPanel.regexPattern) {
            try {
                let pattern = chat.statusPanel.regexPattern;
                let flags = 'gs'; 

                const matchParts = pattern.match(/^\/(.*?)\/([a-z]*)$/);
                if (matchParts) {
                    pattern = matchParts[1];
                    flags = matchParts[2] || 'gs';
                    if (!flags.includes('s')) flags += 's';
                }

                const regex = new RegExp(pattern, flags);
                const match = regex.exec(chat.history[messageIndex].content);
                
                if (match) {
                    const rawStatus = match[0];
                    
                    let html = chat.statusPanel.replacePattern;
                    
                    for (let i = 1; i < match.length; i++) {
                        html = html.replace(new RegExp(`\\$${i}`, 'g'), match[i]);
                    }

                    // 更新 history 中对应的旧条目
                    if (!chat.statusPanel.history) chat.statusPanel.history = [];
                    const oldRaw = chat.history[messageIndex].statusSnapshot
                        ? chat.history[messageIndex].statusSnapshot.oldRaw || ''
                        : '';
                    const existingIndex = chat.statusPanel.history.findIndex(h => h.raw === oldRaw || h.raw === rawStatus);
                    if (existingIndex !== -1) {
                        chat.statusPanel.history[existingIndex].raw = rawStatus;
                        chat.statusPanel.history[existingIndex].html = html;
                        chat.statusPanel.history[existingIndex].timestamp = Date.now();
                    } else {
                        // 之前不是状态消息，现在编辑成了状态消息，新增一条
                        chat.statusPanel.history.unshift({
                            raw: rawStatus,
                            html: html,
                            timestamp: Date.now()
                        });
                        const storedLimit = chat.statusPanel.historyRetentionLimit;
                        const retentionLimit = Number.isSafeInteger(storedLimit) && storedLimit >= 0 ? storedLimit : 20;
                        if (retentionLimit > 0 && chat.statusPanel.history.length === retentionLimit + 1) {
                            showToast('状态栏历史已超过参考数量，可在存储分析中手动整理');
                        }
                    }

                    chat.statusPanel.currentStatusRaw = rawStatus;
                    chat.statusPanel.currentStatusHtml = html;
                    
                    chat.history[messageIndex].isStatusUpdate = true;
                    chat.history[messageIndex].statusSnapshot = window.StatusStorage
                        ? window.StatusStorage.makeSnapshot(chat, pattern, rawStatus, chat.history[messageIndex].statusSnapshot) : {
                        regex: pattern,
                        replacePattern: chat.statusPanel.replacePattern,
                        oldRaw: rawStatus
                    };
                } else {
                    // 编辑后不再匹配状态，从 history 中移除旧条目
                    if (chat.history[messageIndex].isStatusUpdate && chat.statusPanel.history) {
                        const oldRaw = chat.history[messageIndex].statusSnapshot
                            ? chat.history[messageIndex].statusSnapshot.oldRaw || ''
                            : '';
                        if (oldRaw) {
                            const removeIndex = chat.statusPanel.history.findIndex(h => h.raw === oldRaw);
                            if (removeIndex !== -1) {
                                chat.statusPanel.history.splice(removeIndex, 1);
                            }
                        }
                        // 重新计算 currentStatus 为最新的 history 条目
                        if (chat.statusPanel.history.length > 0) {
                            chat.statusPanel.currentStatusRaw = chat.statusPanel.history[0].raw;
                            chat.statusPanel.currentStatusHtml = chat.statusPanel.history[0].html;
                        } else {
                            chat.statusPanel.currentStatusRaw = '';
                            chat.statusPanel.currentStatusHtml = '';
                        }
                    }
                    chat.history[messageIndex].isStatusUpdate = false;
                    delete chat.history[messageIndex].statusSnapshot;
                }
            } catch (e) {
                console.error("编辑时解析状态栏错误:", e);
            }
        }
    }

    // 编辑了他的某条回复：这一轮里的工具返回不再进上下文（卡片保留），给上下文瘦身
    const trimmedCards = trimToolResultsOfTurn(chat, editId);
    if (rollSnapshot) window.OvoRerollPager.keepOriginalOnEdit(chat, rollSnapshot);
    // 先关编辑框、画出改好的样子，再在后台存库。大聊天存一次可能要几十秒，
    // 以前要等存完才关框，看起来就是点了保存没反应
    const stillEditing = currentChatType === editType && currentChatId === chat.id && editingMessageId === editId;
    if (stillEditing) {
        currentPage = 1;
        renderMessages(false, true);
        renderChatList();
        cancelMessageEdit();
    }
    const slowTimer = setTimeout(() => showToast('正在保存，聊天记录大，要等一会儿'), 4000);
    let saved;
    try { saved = editType === 'group' ? await saveGroup(chat.id) : await saveCharacter(chat.id); }
    finally { clearTimeout(slowTimer); }
    if (saved === false) {
        if (rollSnapshot) window.OvoRerollPager.undoKeepOriginal(chat, rollSnapshot);
        trimmedCards.forEach(({ message, card }) => { message.mcpActivity = card; });
        const index = chat.history.findIndex(message => message.id === editId);
        if (index !== -1) {
            const target = chat.history[index];
            for (const key of Object.keys(target)) delete target[key];
            Object.assign(target, originalMessage);
        }
        if (currentChatType === editType && currentChatId === chat.id) { renderMessages(false, true); renderChatList(); }
        // 改的字放进剪贴板，免得白打
        try { await navigator.clipboard?.writeText(newText); showToast('消息没存上，已恢复原样；你改的内容已复制，可以再编辑一次粘贴'); }
        catch (_) { showToast('消息没存上，已恢复原样，请再编辑一次'); }
        return;
    }
    window.InteractiveMessages?.clearDraft(editId, editType, chat.id);
}

async function saveBubbleGroupEdit(chat, groupInfo, newText) {
    const editId = editingMessageId;
    const group = groupInfo.ids.map(id => chat.history.find(m => m && m.id === id)).filter(Boolean);
    if (!group.length) { cancelMessageEdit(); return; }
    const pieces = newText.split(/\n[ \t\u3000]*\n/).map(t => t.trim()).filter(Boolean);
    if (!pieces.length) { cancelMessageEdit(); return; }
    const historyBefore = chat.history.slice();
    const originals = group.map(m => JSON.parse(JSON.stringify(m)));
    const rollSnapshot = window.OvoRerollPager?.captureForEdit?.(chat, group[0].id) || null;
    const prefix = (group[0].content.trim().match(/^(\[[^\[\]\n]*?的消息：)/) || [, `[${chat.realName}的消息：`])[1];
    const tokenStats = [...group].reverse().find(m => m.tokenStats)?.tokenStats;
    group.forEach(m => { delete m.tokenStats; });
    const contentOf = piece => (/^\[[\s\S]*\]$/.test(piece) && typeof isPlainModeSpecialBracket === 'function' && isPlainModeSpecialBracket(piece)) ? piece : `${prefix}${piece}]`;
    const result = [];
    pieces.forEach((piece, i) => {
        const content = contentOf(piece);
        let m = group[i];
        if (m) {
            m.content = content;
            if (m.parts) m.parts = [{ type: 'text', text: content }];
        } else {
            const last = result[result.length - 1];
            m = { id: `msg_${Date.now()}_${Math.random()}`, role: 'assistant', content, parts: [{ type: 'text', text: content }], timestamp: last.timestamp + 1 };
            ['proactiveItemId', 'fromProactiveServer', 'senderId'].forEach(k => { if (group[0][k] !== undefined) m[k] = group[0][k]; });
        }
        result.push(m);
    });
    // 换掉原来那一段：多出来的接在后面，少了的删掉
    const startIndex = chat.history.indexOf(group[0]);
    const endIndex = chat.history.indexOf(group[group.length - 1]);
    chat.history.splice(startIndex, endIndex - startIndex + 1, ...result);
    if (tokenStats) result[result.length - 1].tokenStats = tokenStats;
    const timestampInput = document.getElementById('message-edit-timestamp');
    if (timestampInput && timestampInput.value && timestampInput.value !== timestampInput.dataset.originalValue) {
        const newTime = new Date(timestampInput.value).getTime();
        if (!isNaN(newTime)) {
            result.forEach((m, i) => { m.timestamp = newTime + i; });
            chat.history.sort((a, b) => a.timestamp - b.timestamp);
        }
    }
    recalculateChatStatus(chat);
    const trimmedCards = trimToolResultsOfTurn(chat, result[0].id);
    if (rollSnapshot) window.OvoRerollPager.keepOriginalOnEdit(chat, rollSnapshot);
    if (currentChatType === 'private' && currentChatId === chat.id && editingMessageId === editId) {
        currentPage = 1;
        renderMessages(false, true);
        renderChatList();
        cancelMessageEdit();
    }
    const slowTimer = setTimeout(() => showToast('正在保存，聊天记录大，要等一会儿'), 4000);
    let saved;
    try { saved = await saveCharacter(chat.id); } finally { clearTimeout(slowTimer); }
    if (saved === false) {
        if (rollSnapshot) window.OvoRerollPager.undoKeepOriginal(chat, rollSnapshot);
        trimmedCards.forEach(({ message, card }) => { message.mcpActivity = card; });
        group.forEach((m, i) => { for (const key of Object.keys(m)) delete m[key]; Object.assign(m, originals[i]); });
        chat.history = historyBefore;
        if (currentChatId === chat.id) { renderMessages(false, true); renderChatList(); }
        try { await navigator.clipboard?.writeText(newText); showToast('消息没存上，已恢复原样；你改的内容已复制，可以再编辑一次粘贴'); }
        catch (_) { showToast('消息没存上，已恢复原样，请再编辑一次'); }
    }
}

function cancelMessageEdit() {
    window.InteractiveMessages?.closeEditor();
    editingMessageId = null;
    editingBubbleGroup = null;
    isRawEditMode = false; 
    const modal = document.getElementById('message-edit-modal');
    const deleteBtn = document.getElementById('debug-delete-msg-btn');
    if (deleteBtn) deleteBtn.style.display = 'none';

    const timestampInput = document.getElementById('message-edit-timestamp');
    const timestampGroup = document.getElementById('message-edit-timestamp-group');
    if (timestampInput && timestampGroup) {
        timestampInput.value = '';
        timestampGroup.style.display = 'none';
    }

    if (modal) {
        modal.classList.remove('visible');
        const title = modal.querySelector('h3');
        if (modal.dataset.originalTitle) {
            title.textContent = modal.dataset.originalTitle;
        } else {
            title.textContent = "编辑消息";
        }
    }
}

function enterMultiSelectMode(initialMessageId, mode = 'delete') {
    isInMultiSelectMode = true;
    currentMultiSelectMode = mode;
    
    chatRoomHeaderDefault.style.display = 'none';
    chatRoomHeaderSelect.style.display = 'flex';
    document.querySelector('.chat-input-wrapper').style.display = 'none';
    
    const delBtn = document.getElementById('delete-selected-btn');
    const favBtn = document.getElementById('favorite-selected-btn');
    const mergeBtn = document.getElementById('favorite-merge-btn');
    const fwdBtn = document.getElementById('forward-selected-btn');

    if (mode === 'delete') {
        multiSelectBar.classList.add('visible');
        document.getElementById('multi-select-title').textContent = '选择消息';
        if (delBtn) delBtn.style.display = '';
        if (favBtn) favBtn.style.display = 'none';
        if (mergeBtn) mergeBtn.style.display = 'none';
        if (fwdBtn) fwdBtn.style.display = 'none';
    } else if (mode === 'capture') {
        document.getElementById('capture-mode-bar').classList.add('visible');
        document.getElementById('multi-select-title').textContent = '选择截图范围';
    } else if (mode === 'favorite') {
        multiSelectBar.classList.add('visible');
        document.getElementById('multi-select-title').textContent = '选择要收藏的消息';
        if (delBtn) delBtn.style.display = 'none';
        if (fwdBtn) fwdBtn.style.display = 'none';
        if (favBtn) { favBtn.style.display = ''; favBtn.disabled = selectedMessageIds.size === 0; }
        if (mergeBtn) { mergeBtn.style.display = ''; mergeBtn.disabled = selectedMessageIds.size === 0; }
    } else if (mode === 'forward') {
        multiSelectBar.classList.add('visible');
        document.getElementById('multi-select-title').textContent = '选择要转发的消息';
        if (delBtn) delBtn.style.display = 'none';
        if (favBtn) favBtn.style.display = 'none';
        if (mergeBtn) mergeBtn.style.display = 'none';
        if (fwdBtn) { fwdBtn.style.display = ''; fwdBtn.disabled = selectedMessageIds.size === 0; }
    }
    
    chatRoomScreen.classList.add('multi-select-active');
    selectedMessageIds.clear();
    if (initialMessageId) {
        toggleMessageSelection(initialMessageId);
    }
}

function exitMultiSelectMode() {
    isInMultiSelectMode = false;
    chatRoomHeaderDefault.style.display = 'flex';
    chatRoomHeaderSelect.style.display = 'none';
    document.querySelector('.chat-input-wrapper').style.display = 'block';
    
    multiSelectBar.classList.remove('visible');
    document.getElementById('capture-mode-bar').classList.remove('visible');
    const delBtn = document.getElementById('delete-selected-btn');
    const favBtn = document.getElementById('favorite-selected-btn');
    const mergeBtn = document.getElementById('favorite-merge-btn');
    const fwdBtn = document.getElementById('forward-selected-btn');
    if (delBtn) delBtn.style.display = '';
    if (favBtn) favBtn.style.display = 'none';
    if (mergeBtn) mergeBtn.style.display = 'none';
    if (fwdBtn) fwdBtn.style.display = 'none';
    
    chatRoomScreen.classList.remove('multi-select-active');
    selectedMessageIds.forEach(id => {
        const el = messageArea.querySelector(`.message-wrapper[data-id="${id}"]`);
        if (el) el.classList.remove('multi-select-selected');
    });
    selectedMessageIds.clear();
    currentMultiSelectMode = 'delete';
}

function toggleMessageSelection(messageId) {
    const el = messageArea.querySelector(`.message-wrapper[data-id="${messageId}"]`);
    if (!el) return;
    if (selectedMessageIds.has(messageId)) {
        selectedMessageIds.delete(messageId);
        el.classList.remove('multi-select-selected');
    } else {
        selectedMessageIds.add(messageId);
        el.classList.add('multi-select-selected');
    }
    
    if (currentMultiSelectMode === 'delete') {
        selectCount.textContent = `已选择 ${selectedMessageIds.size} 项`;
        deleteSelectedBtn.disabled = selectedMessageIds.size === 0;
    } else if (currentMultiSelectMode === 'capture') {
        document.getElementById('capture-select-count').textContent = `已选择 ${selectedMessageIds.size} 项`;
    } else if (currentMultiSelectMode === 'favorite') {
        selectCount.textContent = `已选择 ${selectedMessageIds.size} 项`;
        const favBtn = document.getElementById('favorite-selected-btn');
        const mergeBtn = document.getElementById('favorite-merge-btn');
        if (favBtn) favBtn.disabled = selectedMessageIds.size === 0;
        if (mergeBtn) mergeBtn.disabled = selectedMessageIds.size === 0;
    } else if (currentMultiSelectMode === 'forward') {
        selectCount.textContent = `已选择 ${selectedMessageIds.size} 项`;
        const fwdBtn = document.getElementById('forward-selected-btn');
        if (fwdBtn) fwdBtn.disabled = selectedMessageIds.size === 0;
    }
}

async function generateCapture() {
    if (selectedMessageIds.size === 0) return showToast('请至少选择一条消息');
    
    showToast('正在生成截图，请稍候...', 3000);
    
    // 1. 获取选中的消息元素并排序
    const chat = (currentChatType === 'private') ? db.characters.find(c => c.id === currentChatId) : db.groups.find(g => g.id === currentChatId);
    const sortedMessages = chat.history.filter(m => selectedMessageIds.has(m.id));
    
    // 2. 创建临时容器
    const tempContainer = document.createElement('div');
    tempContainer.style.position = 'absolute';
    tempContainer.style.top = '-9999px';
    tempContainer.style.left = '0';
    tempContainer.style.width = '400px'; // 固定宽度模拟手机
    tempContainer.style.backgroundColor = '#f5f5f5'; // 默认背景
    if (chat.chatBg) {
        tempContainer.style.backgroundImage = `url(${chat.chatBg})`;
        tempContainer.style.backgroundSize = 'cover';
        tempContainer.style.backgroundPosition = 'center';
    } else if (chat.theme) {
        // 应用主题背景色
        const theme = colorThemes[chat.theme] || colorThemes['white_pink'];
        // 这里简单处理，如果需要更精确的主题背景，可能需要更多逻辑
    }
    
    tempContainer.style.padding = '20px';
    tempContainer.style.display = 'flex';
    tempContainer.style.flexDirection = 'column';
    
    // 3. 克隆并处理消息元素
    // 为了保证样式正确，我们需要重新渲染这些消息，或者克隆现有的 DOM
    // 这里选择重新渲染，因为现有的 DOM 可能包含多选状态的样式
    
    // 临时借用 createMessageBubbleElement，但需要注意它依赖全局状态
    // 我们可以手动构建或者克隆现有的 DOM 并移除 .multi-select-selected 类
    
    sortedMessages.forEach(msg => {
        const originalEl = messageArea.querySelector(`.message-wrapper[data-id="${msg.id}"]`);
        if (originalEl) {
            const clone = originalEl.cloneNode(true);
            clone.classList.remove('multi-select-selected');
            clone.style.marginBottom = '15px';
            
            // 处理一些可能在截图时显示不正常的元素
            // 例如：如果是 HTML 气泡，iframe 可能无法被 html2canvas 捕获
            // 这里暂时不做特殊处理，html2canvas 对 iframe 支持有限
            
            tempContainer.appendChild(clone);
        }
    });
    
    // 添加水印
    
    
    document.body.appendChild(tempContainer);
    
    try {
        // 4. 生成截图
        const canvas = await html2canvas(tempContainer, {
            useCORS: true, // 允许跨域图片
            scale: 2, // 提高清晰度
            backgroundColor: null // 透明背景
        });
        
        const imgUrl = canvas.toDataURL('image/png');
        
        // 5. 显示结果
        const previewContainer = document.getElementById('capture-preview-container');
        previewContainer.innerHTML = '';
        const img = document.createElement('img');
        img.src = imgUrl;
        previewContainer.appendChild(img);
        
        // 设置下载按钮
        const downloadBtn = document.getElementById('download-capture-btn');
        if (downloadBtn) {
            downloadBtn.onclick = () => OvoFileDownload.saveImage(imgUrl, `uwu_chat_${new Date().getTime()}.png`);
        }

        document.getElementById('capture-result-modal').classList.add('visible');
        exitMultiSelectMode();
        
    } catch (error) {
        console.error('截图生成失败:', error);
        showToast('截图生成失败，请重试');
    } finally {
        document.body.removeChild(tempContainer);
    }
}

// 删掉他某一轮里的几个气泡（不是整轮删光）也算改了这一轮：删之前把这一轮原样存进翻页器，删完的成为新的一版
function captureTurnsBeforeDelete(chat, ids) {
    const pager = window.OvoRerollPager;
    if (!pager?.captureForEdit) return [];
    const seen = new Set();
    const snapshots = [];
    for (const id of ids) {
        const message = chat.history.find(m => m.id === id);
        if (!message || message.role !== 'assistant' || message.isThinking) continue;
        const snapshot = pager.captureForEdit(chat, id);
        if (!snapshot || seen.has(snapshot.anchorId) || ids.has(snapshot.anchorId)) continue;
        seen.add(snapshot.anchorId);
        snapshots.push(snapshot);
    }
    return snapshots;
}

function keepTurnsAfterDelete(chat, snapshots) {
    for (const snapshot of snapshots) {
        const history = chat.history;
        const a = history.findIndex(m => m && m.id === snapshot.anchorId);
        if (a === -1) continue;
        let end = a + 1;
        while (end < history.length && !(history[end].role === 'user' || (history[end].isNodeBoundary && history[end].nodeAction === 'start'))) end++;
        const stillHasReply = history.slice(a + 1, end).some(m => m.role === 'assistant' && !m.isThinking);
        if (stillHasReply) window.OvoRerollPager.keepOriginalOnEdit(chat, snapshot);
    }
}

async function deleteSelectedMessages() {
    if (selectedMessageIds.size === 0) return;
    const deletedCount = selectedMessageIds.size;
    const chat = (currentChatType === 'private') ? db.characters.find(c => c.id === currentChatId) : db.groups.find(g => g.id === currentChatId);

    // 收集需要一并删除的关联消息 ID（思维链 + 状态栏消息）
    const idsToDelete = new Set(selectedMessageIds);

    for (const msgId of selectedMessageIds) {
        const msgIndex = chat.history.findIndex(m => m.id === msgId);
        if (msgIndex === -1) continue;
        const msg = chat.history[msgIndex];

        // 1. 如果删除的是普通 assistant 消息，查找紧邻其前面的 isThinking 消息一并删除
        if (msg.role === 'assistant' && !msg.isThinking) {
            for (let i = msgIndex - 1; i >= 0; i--) {
                const prev = chat.history[i];
                // 找到紧邻的思维链消息（时间差在 30 秒内，属于同一轮对话）
                if (prev.isThinking && prev.role === 'assistant' && (msg.timestamp - prev.timestamp) < 30000) {
                    idsToDelete.add(prev.id);
                }
                // 遇到非 thinking 的 assistant 消息或 user 消息就停止向前搜索
                if (!prev.isThinking) break;
            }
            // 同时查找紧邻其后面的 isStatusUpdate 消息
            for (let i = msgIndex + 1; i < chat.history.length; i++) {
                const next = chat.history[i];
                if (next.isStatusUpdate && next.role === 'assistant' && (next.timestamp - msg.timestamp) < 5000) {
                    idsToDelete.add(next.id);
                }
                if (!next.isStatusUpdate && !next.isThinking) break;
            }
        }

        // 2. 如果删除的消息带有状态栏快照，清理 statusPanel.history 中对应的条目
        if (msg.isStatusUpdate && msg.statusSnapshot && chat.statusPanel && chat.statusPanel.history) {
            const msgContent = msg.content;
            chat.statusPanel.history = chat.statusPanel.history.filter(h => {
                // 通过 raw 内容匹配：如果状态栏历史的 raw 文本包含在被删消息中，则移除
                return !msgContent.includes(h.raw);
            });
            // 更新当前状态为最新的历史记录，或清空
            if (chat.statusPanel.history.length > 0) {
                chat.statusPanel.currentStatusHtml = chat.statusPanel.history[0].html;
                chat.statusPanel.currentStatusRaw = chat.statusPanel.history[0].raw;
            } else {
                chat.statusPanel.currentStatusHtml = '';
                chat.statusPanel.currentStatusRaw = '';
            }
        }
    }

    const turnSnapshots = captureTurnsBeforeDelete(chat, idsToDelete);
    chat.history = chat.history.filter(m => !idsToDelete.has(m.id));
    keepTurnsAfterDelete(chat, turnSnapshots);

    if (currentChatType === 'private') {
        recalculateChatStatus(chat);
    }

    await saveCurrentChat();
    currentPage = 1;
    renderMessages(false, true);
    renderChatList();
    exitMultiSelectMode();
    showToast(`已删除 ${deletedCount} 条消息`);
}

async function withdrawMessage(messageId) {
    const chat = (currentChatType === 'private') ? db.characters.find(c => c.id === currentChatId) : db.groups.find(g => g.id === currentChatId);
    if (!chat) return;

    const messageIndex = chat.history.findIndex(m => m.id === messageId);
    if (messageIndex === -1) return;

    const message = chat.history[messageIndex];
    const messageTime = message.timestamp;
    const now = Date.now();

    if (now - messageTime > 2 * 60 * 1000) {
        showToast('超过2分钟的消息无法撤回');
        return;
    }

    message.isWithdrawn = true;

    const cleanContentMatch = message.content.match(/\[.*?的消息：([\s\S]+?)\]/);
    const cleanOriginalContent = cleanContentMatch ? cleanContentMatch[1] : message.content;
    message.originalContent = cleanOriginalContent; 

    const myName = (currentChatType === 'private') ? chat.myName : chat.me.nickname;

    message.content = `[${myName} 撤回了一条消息：${cleanOriginalContent}]`;

    if (currentChatType === 'private') {
        recalculateChatStatus(chat);
    }

    await saveCurrentChat();

    currentPage = 1;
    renderMessages(false, true);
    renderChatList();
    showToast('消息已撤回');
    triggerHapticFeedback('medium');
}

function openDeleteChunkModal() {
    const chat = (currentChatType === 'private') ? db.characters.find(c => c.id === currentChatId) : db.groups.find(g => g.id === currentChatId);
    if (!chat || !chat.history || chat.history.length === 0) {
        showToast('当前没有聊天记录可管理');
        return;
    }
    const totalMessages = chat.history.length;
    const rangeInfo = document.getElementById('delete-chunk-range-info');
    rangeInfo.textContent = `当前聊天总消息数: ${totalMessages}`;
    
    // 计算并显示已隐藏的范围
    updateHiddenRangesInfo(chat);
    
    document.getElementById('delete-chunk-form').reset();
    document.getElementById('delete-chunk-preview-box').innerHTML = '<p style="color: #999; text-align: center; margin-top: 30px;">输入范围以预览内容</p>';
    
    document.getElementById('delete-chunk-modal').classList.add('visible');
}

function updateHiddenRangesInfo(chat) {
    const hiddenInfo = document.getElementById('delete-chunk-hidden-info');
    if (!hiddenInfo) return;

    if (!chat.history || chat.history.length === 0) {
        hiddenInfo.textContent = '';
        return;
    }

    const ranges = [];
    let start = -1;

    for (let i = 0; i < chat.history.length; i++) {
        const isHidden = chat.history[i].isContextDisabled;
        if (isHidden) {
            if (start === -1) start = i; // Start of a range
        } else {
            if (start !== -1) {
                // End of a range
                ranges.push(start === i - 1 ? `${start + 1}` : `${start + 1}-${i}`);
                start = -1;
            }
        }
    }
    // Handle case where range goes until the end
    if (start !== -1) {
        ranges.push(start === chat.history.length - 1 ? `${start + 1}` : `${start + 1}-${chat.history.length}`);
    }

    if (ranges.length > 0) {
        hiddenInfo.textContent = `当前已隐藏范围: ${ranges.join(', ')}`;
        hiddenInfo.style.display = 'block';
    } else {
        hiddenInfo.textContent = '';
        hiddenInfo.style.display = 'none';
    }
}

function generateRangePreview(chat, startIndex, endIndex) {
    const previewBox = document.getElementById('delete-chunk-preview-box');
    if (!previewBox) return;

    if (startIndex < 0 || endIndex > chat.history.length || startIndex >= endIndex) {
        previewBox.innerHTML = '<p style="color: #999; text-align: center; margin-top: 30px;">无效的范围</p>';
        return;
    }

    const messagesToPreview = chat.history.slice(startIndex, endIndex);
    const totalToPreview = messagesToPreview.length;
    let previewHtml = '';

    if (totalToPreview === 0) {
        previewBox.innerHTML = '<p style="color: #999; text-align: center; margin-top: 30px;">范围为空</p>';
        return;
    }

    const renderMsg = (msg) => {
        const contentMatch = msg.content.match(/\[.*?的消息：([\s\S]+)\]/);
        let text = contentMatch ? contentMatch[1] : msg.content;
        text = text.replace(/</g, '<').replace(/>/g, '>'); // Escape HTML
        const sender = msg.role === 'user' ? '我' : (chat.remarkName || chat.name || '对方');
        const status = msg.isContextDisabled ? ' <span style="color:red; font-size:10px;">(已隐藏)</span>' : '';
        return `<div style="margin-bottom:4px; padding-bottom:4px; border-bottom:1px solid #eee;">
            <span style="font-weight:600; color:#555;">${sender}</span>${status}: 
            <span style="color:#666;">${text.substring(0, 60)}${text.length > 60 ? '...' : ''}</span>
        </div>`;
    };

    if (totalToPreview <= 5) {
        previewHtml = messagesToPreview.map(renderMsg).join('');
    } else {
        const firstThree = messagesToPreview.slice(0, 3);
        const lastTwo = messagesToPreview.slice(-2);
        
        previewHtml = firstThree.map(renderMsg).join('') + 
                      `<div style="text-align: center; color: #999; margin: 8px 0; font-size: 10px;">... 共 ${totalToPreview} 条 ...</div>` + 
                      lastTwo.map(renderMsg).join('');
    }
    
    previewBox.innerHTML = previewHtml;
}

function setupDeleteHistoryChunk() {
    const deleteChunkModal = document.getElementById('delete-chunk-modal');
    const startInput = document.getElementById('delete-range-start');
    const endInput = document.getElementById('delete-range-end');
    
    // Real-time Preview Logic
    const updatePreview = () => {
        const chat = (currentChatType === 'private') ? db.characters.find(c => c.id === currentChatId) : db.groups.find(g => g.id === currentChatId);
        if (!chat) return;
        
        const s = parseInt(startInput.value);
        const e = parseInt(endInput.value);
        
        if (!isNaN(s) && !isNaN(e) && s > 0 && e >= s && e <= chat.history.length) {
            generateRangePreview(chat, s - 1, e);
        }
    };

    startInput.addEventListener('input', updatePreview);
    endInput.addEventListener('input', updatePreview);

    // Button Actions
    const btnBlock = document.getElementById('btn-block-range');
    const btnRestore = document.getElementById('btn-restore-range');
    const btnDelete = document.getElementById('btn-delete-range');
    
    const getRange = () => {
        const chat = (currentChatType === 'private') ? db.characters.find(c => c.id === currentChatId) : db.groups.find(g => g.id === currentChatId);
        const s = parseInt(startInput.value);
        const e = parseInt(endInput.value);
        if (!chat || isNaN(s) || isNaN(e) || s <= 0 || e < s || e > chat.history.length) {
            showToast('请输入有效的起止范围');
            return null;
        }
        return { chat, startIndex: s - 1, endIndex: e, count: e - s + 1 };
    };

    if (btnBlock) {
        btnBlock.addEventListener('click', async () => {
            const range = getRange();
            if (!range) return;
            
            let changedCount = 0;
            const modifiedIds = [];
            for (let i = range.startIndex; i < range.endIndex; i++) {
                if (!range.chat.history[i].isContextDisabled) {
                    range.chat.history[i].isContextDisabled = true;
                    modifiedIds.push(range.chat.history[i].id);
                    changedCount++;
                }
            }
            
            if (changedCount > 0) {
                await saveCurrentChat();
                showToast(`已屏蔽 ${changedCount} 条消息`);
                // Update DOM in-place
                modifiedIds.forEach(id => {
                    const el = document.querySelector(`.message-wrapper[data-id="${id}"]`);
                    if (el) el.classList.add('context-disabled');
                });
                updateHiddenRangesInfo(range.chat);
                generateRangePreview(range.chat, range.startIndex, range.endIndex);
            } else {
                showToast('选中范围内没有需要屏蔽的消息');
            }
        });
    }

    if (btnRestore) {
        btnRestore.addEventListener('click', async () => {
            const range = getRange();
            if (!range) return;
            
            let changedCount = 0;
            const modifiedIds = [];
            for (let i = range.startIndex; i < range.endIndex; i++) {
                const msg = range.chat.history[i];
                // 检查是否为思维链消息 (isThinking 标记或内容以 <thinking> 开头)
                const isThinkingMsg = msg.isThinking || (msg.content && typeof msg.content === 'string' && msg.content.trim().startsWith('<thinking>'));
                
                if (msg.isContextDisabled && !isThinkingMsg) {
                    msg.isContextDisabled = false;
                    modifiedIds.push(msg.id);
                    changedCount++;
                }
            }
            
            if (changedCount > 0) {
                await saveCurrentChat();
                showToast(`已恢复 ${changedCount} 条消息`);
                // Update DOM in-place
                modifiedIds.forEach(id => {
                    const el = document.querySelector(`.message-wrapper[data-id="${id}"]`);
                    if (el) el.classList.remove('context-disabled');
                });
                updateHiddenRangesInfo(range.chat);
                generateRangePreview(range.chat, range.startIndex, range.endIndex);
            } else {
                showToast('选中范围内没有被屏蔽的消息');
            }
        });
    }

    // Delete Logic (With Confirmation)
    const confirmDeleteModal = document.getElementById('delete-chunk-confirm-modal');
    const confirmDeleteBtn = document.getElementById('confirm-delete-chunk-btn');
    const cancelDeleteBtn = document.getElementById('cancel-delete-chunk-btn');
    
    let pendingDeleteRange = null;

    if (btnDelete) {
        btnDelete.addEventListener('click', () => {
            const range = getRange();
            if (range) {
                pendingDeleteRange = range;
                confirmDeleteModal.classList.add('visible');
            }
        });
    }

    if (confirmDeleteBtn) {
        confirmDeleteBtn.addEventListener('click', async () => {
            if (!pendingDeleteRange) return;
            
            const { chat, startIndex, count } = pendingDeleteRange;

            // 清理被删除消息中关联的状态栏历史
            if (currentChatType === 'private' && chat.statusPanel && chat.statusPanel.history) {
                const deletedMsgs = chat.history.slice(startIndex, startIndex + count);
                for (const msg of deletedMsgs) {
                    if (msg.isStatusUpdate && msg.statusSnapshot) {
                        chat.statusPanel.history = chat.statusPanel.history.filter(h => !msg.content.includes(h.raw));
                    }
                }
                if (chat.statusPanel.history.length > 0) {
                    chat.statusPanel.currentStatusHtml = chat.statusPanel.history[0].html;
                    chat.statusPanel.currentStatusRaw = chat.statusPanel.history[0].raw;
                } else {
                    chat.statusPanel.currentStatusHtml = '';
                    chat.statusPanel.currentStatusRaw = '';
                }
            }

            chat.history.splice(startIndex, count);

            if (currentChatType === 'private') {
                recalculateChatStatus(chat);
            }

            await saveCurrentChat();
            confirmDeleteModal.classList.remove('visible');
            deleteChunkModal.classList.remove('visible');
            showToast(`已永久删除 ${count} 条消息`);
            
            currentPage = 1;
            renderMessages(false, true);
            renderChatList();
            
            pendingDeleteRange = null;
        });
    }

    if (cancelDeleteBtn) {
        cancelDeleteBtn.addEventListener('click', () => {
            confirmDeleteModal.classList.remove('visible');
            pendingDeleteRange = null;
        });
    }

    document.getElementById('close-delete-modal-btn').addEventListener('click', () => {
        deleteChunkModal.classList.remove('visible');
    });
}

function setChatStatus(chat, status) {
    chat.status = status;
    if (currentChatId === chat.id) {
        const statusText = document.getElementById('chat-room-status-text');
        if (statusText) statusText.textContent = status || '在线';
    }
}

function resetChatStatus(chat) {
    chat.onlineStatusResetAt = Date.now();
    setChatStatus(chat, '在线');
}

// 编辑或删除消息后，只从本次重置之后的消息恢复状态。
function recalculateChatStatus(chat) {
    if (!chat?.realName || !chat.history) return;
    const escapedName = chat.realName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const updateStatusRegex = new RegExp(`\\[${escapedName}更新状态为[：:](.*?)\\]`);
    let foundStatus = '在线'; // 默认状态

    // 倒序遍历历史记录
    for (let i = chat.history.length - 1; i >= 0; i--) {
        const msg = chat.history[i];
        // 忽略被撤回的消息
        if (msg.isWithdrawn || window.InteractiveMessages?.sourceOf(msg)) continue;
        if (chat.onlineStatusResetAt && !(msg.timestamp > chat.onlineStatusResetAt)) continue;

        const match = msg.content?.match(updateStatusRegex);
        if (match) {
            foundStatus = match[1];
            break; // 找到最近的一个状态，停止遍历
        }
    }

    setChatStatus(chat, foundStatus);
}

// 快捷插入文本功能
window.insertFormatText = function(textareaId, type) {
    const textarea = document.getElementById(textareaId);
    if (!textarea) return;
    
    const chat = (currentChatType === 'private') ? db.characters.find(c => c.id === currentChatId) : db.groups.find(g => g.id === currentChatId);
    
    // 确定发送者身份名称
    let senderName = chat ? (chat.remarkName || chat.name || '角色') : '角色';
    
    // 如果是在新增消息面板，判断选择了谁
    const senderRoleRadio = document.querySelector('input[name="insert-sender-role"]:checked');
    if (textareaId === 'insert-message-textarea' && senderRoleRadio && senderRoleRadio.value === 'user') {
        senderName = (currentChatType === 'private') ? (chat.myName || '我') : (chat.me ? chat.me.nickname : '我');
    } else if (textareaId === 'message-edit-textarea') {
        // 如果是普通编辑面板，尝试从已有消息推断角色名，或者直接用默认角色名
        const currentMessageIndex = chat.history.findIndex(m => m.id === editingMessageId);
        if (currentMessageIndex !== -1) {
            const msg = chat.history[currentMessageIndex];
            if (msg.role === 'user') {
                senderName = (currentChatType === 'private') ? (chat.myName || '我') : (chat.me ? chat.me.nickname : '我');
            }
        }
    }

    // 提取当前输入框中已有的话（如果本身有带[]的前缀，就把前缀清理掉提取纯文本）
    let currentText = textarea.value.trim();
    if (currentText.match(/^\[.*?：([\s\S]*)\]$/)) {
        currentText = currentText.match(/^\[.*?：([\s\S]*)\]$/)[1].trim();
    } else if (currentText.match(/^\[(.*?)\]$/)) {
        // 对于有些没冒号但带括号的特殊情况
        currentText = currentText.match(/^\[(.*?)\]$/)[1].trim();
    }
    
    let template = '';
    let newCursorPos = -1;
    
    switch(type) {
        case 'voice':
            template = `[${senderName}的语音：${currentText}]`;
            newCursorPos = template.length - 1; // 光标留在 ] 前
            break;
        case 'quote':
            // 引用的话，原本的话当做回复内容，引用的内容需要用户去填
            template = `[${senderName}引用“”并回复：${currentText}]`;
            // 光标留在第一个 ” 里
            newCursorPos = template.indexOf('”');
            break;
        case 'visual':
            template = `[${senderName}发来的照片/视频：${currentText}]`;
            newCursorPos = template.length - 1;
            break;
    }
    
    if (template) {
        textarea.value = template;
        textarea.focus();
        if (newCursorPos !== -1) {
            textarea.setSelectionRange(newCursorPos, newCursorPos);
        }
    }
};

// 在当前编辑的消息下方插入新消息
function insertMessageBelow() {
    if (!editingMessageId) {
        showToast('无法获取当前编辑的消息');
        return;
    }

    // 显示自定义插入消息弹窗
    const insertModal = document.getElementById('insert-message-modal');
    const insertTextarea = document.getElementById('insert-message-textarea');
    
    if (!insertModal || !insertTextarea) {
        showToast('弹窗元素不存在，请刷新页面');
        return;
    }
    
    insertTextarea.value = '';
    
    // 初始化选择发送者的radio
    const currentMessageIndex = ((currentChatType === 'private') ? db.characters.find(c => c.id === currentChatId) : db.groups.find(g => g.id === currentChatId))?.history.findIndex(m => m.id === editingMessageId);
    if (currentMessageIndex !== undefined && currentMessageIndex !== -1) {
        const chat = (currentChatType === 'private') ? db.characters.find(c => c.id === currentChatId) : db.groups.find(g => g.id === currentChatId);
        const currentMessage = chat.history[currentMessageIndex];
        const isCharMessage = currentMessage.role === 'char' || currentMessage.role === 'assistant';
        if (isCharMessage) {
            document.getElementById('insert-sender-char').checked = true;
        } else {
            document.getElementById('insert-sender-me').checked = true;
        }
    }
    
    insertModal.classList.add('visible');
    insertTextarea.focus();
}

// 确认插入新消息
async function confirmInsertMessage() {
    let newContent = document.getElementById('insert-message-textarea').value.trim();
    if (!newContent) {
        showToast('请输入消息内容');
        return;
    }

    const chat = (currentChatType === 'private') ? db.characters.find(c => c.id === currentChatId) : db.groups.find(g => g.id === currentChatId);
    if (!chat) {
        showToast('无法获取聊天数据');
        return;
    }

    const currentMessageIndex = chat.history.findIndex(m => m.id === editingMessageId);
    if (currentMessageIndex === -1) {
        showToast('找不到当前消息');
        return;
    }

    const currentMessage = chat.history[currentMessageIndex];
    
    // 计算新消息的时间戳
    let newTimestamp;
    if (currentMessageIndex < chat.history.length - 1) {
        const nextMessage = chat.history[currentMessageIndex + 1];
        // 在当前消息和下一条消息之间插入（取中间时间）
        newTimestamp = Math.floor((currentMessage.timestamp + nextMessage.timestamp) / 2);
    } else {
        // 如果当前消息是最后一条，则在其后1分钟
        newTimestamp = currentMessage.timestamp + 60000;
    }

    // 获取选择的发送者身份
    const senderRole = document.querySelector('input[name="insert-sender-role"]:checked').value;
    const isCharMessage = senderRole === 'char';
    const myName = (currentChatType === 'private') ? (chat.myName || '我') : (chat.me ? chat.me.nickname : '我');
    const senderName = isCharMessage ? (chat.name || '角色') : myName;

    // 如果文本本身已经被 [] 包裹了(如用户使用了插入语音/引用格式), 就直接使用它，不再重复包裹
    // 但如果它是以 [xxx发送的xxx：开头这种特定格式就不重复包，否则还是包一下普通的
    let messageContent = newContent;
    if (!newContent.match(/^\[.*?\]$/)) {
        messageContent = `[${senderName}的消息：${newContent}]`;
    }

    const newMessage = {
        id: 'msg_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9),
        content: messageContent,
        parts: [{type: 'text', text: messageContent}],
        timestamp: newTimestamp,
        role: isCharMessage ? 'assistant' : 'user',
        senderId: isCharMessage ? (currentMessage.senderId || chat.id) : 'user_me'
    };

    try { window.InteractiveMessages?.apply(newMessage, newContent); }
    catch (error) { showToast(error.message); return; }

    // 插入新消息到数组
    chat.history.splice(currentMessageIndex + 1, 0, newMessage);

    // 保存数据
    if (currentChatType === 'private') {
        recalculateChatStatus(chat);
    }

    await saveCurrentChat();
    currentPage = 1;
    renderMessages(false, true);
    renderChatList();

    // 关闭插入弹窗和编辑弹窗
    document.getElementById('insert-message-modal').classList.remove('visible');
    cancelMessageEdit();
    
    showToast('新消息已插入');
}

// 打开转发选择目标弹窗
function openForwardModal() {
    if (selectedMessageIds.size === 0) {
        showToast('请至少选择一条要转发的消息');
        return;
    }

    const modal = document.getElementById('forward-message-modal');
    const targetList = document.getElementById('forward-target-list');
    const searchInput = document.getElementById('forward-search-input');
    if (!modal || !targetList) return;

    // 获取所有联系人(角色)和群聊
    let allTargets = [];
    db.characters.forEach(c => {
        allTargets.push({
            id: c.id,
            type: 'private',
            name: c.remarkName || c.realName || c.name,
            avatar: c.avatar || 'https://i.postimg.cc/Y96LPskq/o-o-2.jpg'
        });
    });
    db.groups.forEach(g => {
        allTargets.push({
            id: g.id,
            type: 'group',
            name: g.name,
            avatar: g.avatar || 'https://i.postimg.cc/mDMBh2R8/group-default.png'
        });
    });

    // 渲染列表函数
    const renderList = (targets) => {
        targetList.innerHTML = '';
        if (targets.length === 0) {
            targetList.innerHTML = '<div style="text-align: center; color: #999; padding: 20px;">没有找到联系人</div>';
            return;
        }

        targets.forEach(target => {
            const li = document.createElement('li');
            li.style.display = 'flex';
            li.style.alignItems = 'center';
            li.style.padding = '10px';
            li.style.borderBottom = '1px solid #f0f0f0';
            li.style.cursor = 'pointer';

            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.value = `${target.type}:${target.id}`;
            checkbox.className = 'forward-target-checkbox';
            checkbox.style.marginRight = '10px';
            checkbox.style.width = '18px';
            checkbox.style.height = '18px';

            const avatar = document.createElement('img');
            avatar.src = target.avatar;
            avatar.className = 'squircle';
            avatar.style.width = '40px';
            avatar.style.height = '40px';
            avatar.style.marginRight = '10px';
            avatar.style.objectFit = 'cover';

            const nameSpan = document.createElement('span');
            nameSpan.textContent = target.name;
            nameSpan.style.flex = '1';
            nameSpan.style.fontSize = '14px';
            nameSpan.style.fontWeight = '500';

            li.appendChild(checkbox);
            li.appendChild(avatar);
            li.appendChild(nameSpan);

            // 点击整行触发选中
            li.addEventListener('click', (e) => {
                if (e.target !== checkbox) {
                    checkbox.checked = !checkbox.checked;
                }
            });

            targetList.appendChild(li);
        });
    };

    renderList(allTargets);

    // 搜索功能
    if (searchInput) {
        searchInput.value = '';
        searchInput.oninput = () => {
            const keyword = searchInput.value.toLowerCase();
            const filtered = allTargets.filter(t => t.name.toLowerCase().includes(keyword));
            renderList(filtered);
        };
    }

    modal.classList.add('visible');

    // 绑定确认/取消按钮
    document.getElementById('confirm-forward-btn').onclick = confirmForwardMessages;
    document.getElementById('cancel-forward-btn').onclick = () => modal.classList.remove('visible');
}

// 确认转发消息
async function confirmForwardMessages() {
    const checkboxes = document.querySelectorAll('.forward-target-checkbox:checked');
    if (checkboxes.length === 0) {
        showToast('请至少选择一个转发目标');
        return;
    }

    // 获取当前聊天中选中的消息
    const chat = (currentChatType === 'private') ? db.characters.find(c => c.id === currentChatId) : db.groups.find(g => g.id === currentChatId);
    if (!chat || !chat.history) return;

    // 按时间顺序获取选中的消息内容
    const messagesToForward = chat.history
        .filter(m => selectedMessageIds.has(m.id))
        .sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));

    let forwardCount = 0;

    // 遍历选中的接收目标
    for (const cb of checkboxes) {
        const [targetType, targetId] = cb.value.split(':');
        const targetChat = (targetType === 'private') ? db.characters.find(c => c.id === targetId) : db.groups.find(g => g.id === targetId);
        
        if (!targetChat) continue;
        if (!targetChat.history) targetChat.history = [];

        // 获取用户在这个聊天里的名字
        const myName = (targetType === 'private') ? (targetChat.myName || '我') : (targetChat.me ? targetChat.me.nickname : '我');

        // 转发每条消息
        for (let i = 0; i < messagesToForward.length; i++) {
            const originalMsg = messagesToForward[i];
            let cleanText = '';

            // 提取纯文本内容，去掉原本的 [xxx的消息：...] 等
            if (typeof originalMsg.content === 'string') {
                const match = originalMsg.content.match(/^\[.*?：([\s\S]*?)\]$/);
                if (match && match[1]) {
                    cleanText = match[1].trim();
                } else {
                    // 如果不是标准格式，直接取原内容但需要稍微清理可能的括号
                    cleanText = originalMsg.content.replace(/^\[(.*?)\]$/, '$1').trim();
                }
            } else if (originalMsg.parts && originalMsg.parts.length > 0) {
                // 如果是复合消息(通常新版不会，但以防万一)
                cleanText = originalMsg.parts.map(p => p.text || '').join('');
                const match = cleanText.match(/^\[.*?：([\s\S]*?)\]$/);
                if (match && match[1]) cleanText = match[1].trim();
            }

            if (!cleanText) cleanText = "不支持转发的消息格式";

            const newContent = `[${myName}的消息：${cleanText}]`;
            
            // 为了保证时间戳递增，在当前时间基础上微加偏移
            const newTimestamp = Date.now() + i;

            const newMessage = {
                id: `msg_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
                role: 'user', // 转成用户发出的
                content: newContent,
                parts: [{type: 'text', text: newContent}],
                timestamp: newTimestamp,
                senderId: 'user_me'
            };

            if (window.InteractiveMessages?.sourceOf(originalMsg)) {
                window.InteractiveMessages.apply(newMessage, originalMsg.parts[0].text, 'html');
                // Forward templates, not private interaction progress.
                newMessage.interactive.resources = JSON.parse(JSON.stringify(originalMsg.interactive?.resources || {}));
            }

            targetChat.history.push(newMessage);
        }

        // 如果是私聊，更新一下状态
        if (targetType === 'private' && typeof recalculateChatStatus === 'function') {
            recalculateChatStatus(targetChat);
        }

        forwardCount++;
    }

    await saveCurrentChat();
    
    // 更新外层聊天列表显示
    if (typeof renderChatList === 'function') {
        renderChatList();
    }

    // 关闭弹窗和多选模式
    document.getElementById('forward-message-modal').classList.remove('visible');
    exitMultiSelectMode();

    showToast(`已成功转发 ${messagesToForward.length} 条消息给 ${forwardCount} 个联系人`);
}

// 供外部调用
window.openForwardModal = openForwardModal;
