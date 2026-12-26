// TG 风格气泡预设：六套，第一次打开时放进「气泡 CSS 预设」列表，之后跟自己的预设一样用。
(function () {
    const SEED_KEY = 'ovo_tg_bubble_presets_v1';
    const SEEDED_KEY = 'ovo_tg_bubble_presets_seeded';
    const FIRST_SIX = ['TG·夜蓝', 'TG·粉紫奶油', 'TG·橘子汽水', 'TG·粉蓝汽水', 'TG·烟灰', 'TG·百合粉'];

    // 小图案：心、星、点、圈，自己画的
    const PATTERN = (stroke) => "url(\"data:image/svg+xml," + encodeURIComponent(
        `<svg xmlns='http://www.w3.org/2000/svg' width='160' height='160' fill='none' stroke='${stroke}' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'>` +
        `<path d='M30 38c-6-6-14-1-10 6l10 10 10-10c4-7-4-12-10-6z'/>` +
        `<path d='M118 22l3 7 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z'/>` +
        `<circle cx='86' cy='86' r='7'/>` +
        `<path d='M24 118c8-8 18 8 26 0'/>` +
        `<path d='M128 112c-5-5-11 0-8 5l8 8 8-8c3-5-3-10-8-5z'/>` +
        `<path d='M70 140l2 4 4 1-3 3 1 4-4-2-4 2 1-4-3-3 4-1z'/>` +
        `<circle cx='140' cy='64' r='2'/><circle cx='52' cy='80' r='2'/><circle cx='100' cy='150' r='2'/>` +
        `</svg>`) + "\")";

    // 加号（遮罩用）：底栏左边「重回」键用
    const PLUS = "url(\"data:image/svg+xml," + encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='#000' stroke-width='2' stroke-linecap='round'><path d='M12 5v14M5 12h14'/></svg>") + "\")";

    // 语音条的波形（遮罩用）
    const WAVE = "url(\"data:image/svg+xml," + encodeURIComponent(
        "<svg xmlns='http://www.w3.org/2000/svg' width='96' height='20'>" +
        [6, 10, 14, 8, 16, 12, 18, 10, 6, 12, 16, 9, 13, 18, 11, 7, 14, 10, 16, 8, 12, 6, 10, 14]
            .map((h, i) => `<rect x='${i * 4}' y='${(20 - h) / 2}' width='2' height='${h}' rx='1'/>`).join('') +
        "</svg>") + "\")";

    const THEMES = [
        {
            name: 'TG·夜蓝', desc: '深蓝夜间',
            bg: '#17212b', bgImg: 'linear-gradient(160deg,#1b2836,#111a23)', pattern: 'rgba(120,160,200,0.09)',
            head: 'rgba(33,47,63,0.96)', headFg: '#fff', sub: '#7d8fa3', accent: '#6ab3f3',
            out: '#3a6894', outFg: '#fff', outMeta: '#a9d0f5',
            inn: '#253547', innFg: '#fff', inMeta: '#7d8fa3',
            bar: 'rgba(23,33,43,0.98)', field: '#242f3d', fieldFg: '#fff', icon: '#7d8fa3',
            pill: 'rgba(0,0,0,0.32)', pillFg: '#e8eef4', line: 'rgba(255,255,255,0.10)', shadow: 'none', blur: '0px', dark: true
        },
        {
            name: 'TG·粉紫奶油', desc: '粉紫到奶油黄的渐变',
            bg: '#e7b6dd', bgImg: 'linear-gradient(200deg,#d9a0e6 0%,#e9a9cf 45%,#f1dca6 100%)', pattern: 'rgba(150,80,140,0.13)',
            head: 'rgba(246,226,238,0.94)', headFg: '#222', sub: '#8b8b8b', accent: '#9b6ad0',
            out: '#f5dcfa', outFg: '#222', outMeta: '#9c7bb8',
            inn: '#ffffff', innFg: '#222', inMeta: '#a0a0a0',
            bar: 'rgba(250,244,236,0.96)', field: '#ffffff', fieldFg: '#222', icon: '#9a9a9a',
            pill: 'rgba(120,60,120,0.22)', pillFg: '#fff', line: 'rgba(0,0,0,0.08)', shadow: '0 1px 1px rgba(80,30,80,0.10)', blur: '0px'
        },
        {
            name: 'TG·橘子汽水', desc: '橘色渐变',
            bg: '#f2b077', bgImg: 'linear-gradient(200deg,#f6c98a 0%,#f3a874 55%,#ee9a63 100%)', pattern: 'rgba(170,80,20,0.14)',
            head: 'rgba(250,228,206,0.94)', headFg: '#222', sub: '#8b8b8b', accent: '#d2564a',
            out: '#fcf4c8', outFg: '#222', outMeta: '#c4574a',
            inn: '#ffffff', innFg: '#222', inMeta: '#a0a0a0',
            bar: 'rgba(252,243,233,0.96)', field: '#ffffff', fieldFg: '#222', icon: '#9a9a9a',
            pill: 'rgba(150,70,20,0.24)', pillFg: '#fff', line: 'rgba(0,0,0,0.08)', shadow: '0 1px 1px rgba(120,50,0,0.12)', blur: '0px'
        },
        {
            name: 'TG·粉蓝汽水', desc: '粉色到浅蓝的渐变',
            bg: '#d8d4e6', bgImg: 'linear-gradient(200deg,#f6cad8 0%,#dfd6ea 45%,#a8dfe4 100%)', pattern: 'rgba(60,140,150,0.13)',
            head: 'rgba(250,245,248,0.94)', headFg: '#222', sub: '#8b8b8b', accent: '#e07fbf',
            out: '#e3f7f7', outFg: '#222', outMeta: '#8fb4b8',
            inn: '#ffffff', innFg: '#222', inMeta: '#a0a0a0',
            bar: 'rgba(250,250,252,0.96)', field: '#ffffff', fieldFg: '#222', icon: '#9a9a9a',
            pill: 'rgba(60,90,120,0.20)', pillFg: '#fff', line: 'rgba(0,0,0,0.08)', shadow: '0 1px 1px rgba(40,60,90,0.10)', blur: '0px'
        },
        {
            name: 'TG·烟灰', desc: '灰色半透明，配深色照片壁纸',
            bg: '#3a3a3c', bgImg: 'linear-gradient(170deg,#4a4a4d,#252527)', pattern: 'rgba(255,255,255,0.06)',
            head: 'rgba(236,236,238,0.92)', headFg: '#222', sub: '#8b8b8b', accent: '#222',
            out: 'rgba(98,98,100,0.82)', outFg: '#fff', outMeta: 'rgba(255,255,255,0.75)',
            inn: 'rgba(255,255,255,0.96)', innFg: '#222', inMeta: '#9a9a9a',
            bar: 'rgba(236,236,238,0.92)', field: '#ffffff', fieldFg: '#222', icon: '#8e8e93',
            pill: 'rgba(48,48,52,0.62)', pillFg: '#fff', line: 'rgba(0,0,0,0.10)', shadow: '0 1px 2px rgba(0,0,0,0.18)', blur: '12px'
        },
        {
            name: 'TG·百合粉', desc: '粉色气泡，配照片壁纸',
            bg: '#c9b8c0', bgImg: 'linear-gradient(170deg,#efe3e8,#bfb0b8)', pattern: 'rgba(140,80,110,0.10)',
            head: 'rgba(236,236,238,0.92)', headFg: '#222', sub: '#8b8b8b', accent: '#222',
            out: 'rgba(237,212,226,0.96)', outFg: '#222', outMeta: '#9a8590',
            inn: 'rgba(255,255,255,0.97)', innFg: '#222', inMeta: '#9a9a9a',
            bar: 'rgba(244,242,243,0.94)', field: '#ffffff', fieldFg: '#222', icon: '#8e8e93',
            pill: 'rgba(0,0,0,0.30)', pillFg: '#fff', line: 'rgba(0,0,0,0.08)', shadow: '0 1px 2px rgba(0,0,0,0.15)', blur: '8px'
        },
        {
            glassTail: 'flare', name: 'TG·雾蓝', desc: '蓝紫磨砂半透明，配冷色照片壁纸',
            bg: '#6f7d9e', bgImg: 'linear-gradient(170deg,#b3c2e2,#56637f)', pattern: 'rgba(255,255,255,0.08)',
            head: '#e8ecf5', headFg: '#222', sub: '#7f879a', accent: '#4a78c8',
            out: 'rgba(168,190,246,0.50)', outFg: '#fff', outMeta: 'rgba(255,255,255,0.88)',
            inn: 'rgba(214,220,236,0.54)', innFg: '#1c1c1e', inMeta: 'rgba(255,255,255,0.92)',
            bar: 'rgba(232,236,245,0.90)', field: '#ffffff', fieldFg: '#222', icon: '#7f879a',
            pill: 'rgba(60,72,104,0.42)', pillFg: '#fff', line: 'rgba(0,0,0,0.08)', shadow: '0 1px 3px rgba(20,30,60,0.16)', blur: '7px',
            extra: S => `
/* 雾蓝：双勾是蓝的；发出去的卡片按钮用蓝色，免得白底白字 */
${S}.show-timestamp .message-wrapper .message-bubble .message-time::after { color: #2b98c5; }
${S} .message-wrapper.sent .transfer-card, ${S} .message-wrapper.sent .location-card, ${S} .message-wrapper.sent .gift-card,
${S} .message-wrapper.sent .receipt-bubble { --tg-card-btn: #4a78c8; }
/* 头像：自己这边不显示；对方只在一组的最后一条旁边显示，贴着底边 */
${S} .message-wrapper.sent .message-bubble-row > .message-info { display: none !important; }
${S} .message-wrapper.received .message-bubble-row { align-items: flex-end !important; }
${S} .message-wrapper.received .message-bubble-row > .message-info {
  align-self: flex-end !important; position: relative !important; width: 38px !important; min-width: 38px !important;
  height: 0 !important; min-height: 0 !important; overflow: visible !important;
}
${S} .message-wrapper.received .message-bubble-row > .message-info > .message-avatar {
  position: absolute !important; left: 0 !important; bottom: 0 !important; top: auto !important; margin: 0 !important;
  width: 38px !important; height: 38px !important; border-radius: 50% !important;
}
${S} .message-wrapper.received:has(+ .message-wrapper.received:not(.ovo-think-wrap)) .message-bubble-row > .message-info { visibility: hidden !important; }
/* 思维链小苹果挪到头像正上方（js/modules/think-tag-avatar.js 看这个变量） */
${S} { --ovo-think-tag-place: avatar; }
${S} .ovo-think-wrap.ovo-think-moved-avatar { display: none !important; }
${S} .message-wrapper.received .message-bubble-row > .message-info > .ovo-think-tag.ovo-think-on-avatar {
  position: absolute !important; left: 0 !important; bottom: 42px !important; min-width: 38px; padding: 0 2px; z-index: 2;
}`
        },
        {
            glassTail: 'tg', name: 'TG·焦糖拿铁', desc: '奶咖暖棕毛玻璃，配秋冬棕色毛绒壁纸',
            bg: '#8a6a52', bgImg: 'linear-gradient(170deg,#cfae8d,#6e4f3a)', pattern: 'rgba(255,236,214,0.09)',
            head: 'rgba(247,238,228,0.93)', headFg: '#3b2a1e', sub: '#9a8470', accent: '#a8693a',
            out: 'rgba(240,210,174,0.34)', outFg: '#33241a', outMeta: 'rgba(92,60,34,0.72)',
            inn: 'rgba(255,246,236,0.38)', innFg: '#33241a', inMeta: 'rgba(92,60,34,0.62)',
            bar: 'rgba(247,238,228,0.93)', field: '#fffaf4', fieldFg: '#3b2a1e', icon: '#9a8470',
            pill: 'rgba(86,58,38,0.45)', pillFg: '#fff6ec', line: 'rgba(80,50,20,0.10)', shadow: '0 1px 3px rgba(60,35,15,0.16)', blur: '4px',
            extra: S => `
/* 焦糖拿铁：双勾焦糖色 */
${S}.show-timestamp .message-wrapper .message-bubble .message-time::after { color: #8a5a2e; }`
        }
    ];

    // 卡片类消息：除了文字气泡以外，要跟着换颜色的
    const CARDS = ['.transfer-card', '.location-card', '.gift-card', '.pv-card', '.receipt-bubble', '.forum-share-card', '.theater-share-card-bubble', '.pomodoro-record-card', '.family-card-bubble'];
    // 尾巴形状：照 TG 截图逐像素描的（单位 px，盒子 27×17，气泡边在 x=21/6），贴边往下甩出圆头尖，
    // 底边一个圆弧小凹口。上缘沿气泡那角（椭圆 20×17）往里压 k px 盖住接缝；半透明的气泡压少一点，免得叠出一道亮边
    const svgUri = d => 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 27 17" preserveAspectRatio="none"><path d="${d}" fill="#000"/></svg>`);
    const TAIL_R = k => svgUri(`M21 8.4C21.05 8.67 21.17 9.53 21.3 10C21.43 10.47 21.63 10.78 21.8 11.2C21.97 11.62 22.1 12.08 22.3 12.5C22.5 12.92 22.73 13.3 23 13.7C23.27 14.1 23.58 14.53 23.9 14.9C24.22 15.27 24.62 15.62 24.9 15.9C25.18 16.18 25.43 16.39 25.6 16.55C25.77 16.71 25.92 16.8 25.9 16.88C25.88 16.95 25.75 16.98 25.5 17C25.25 17.02 24.9 17 24.4 17C23.9 17 23.13 17.01 22.5 17C21.87 16.99 21.07 17 20.6 16.95C20.13 16.9 20.03 16.83 19.7 16.72C19.37 16.61 18.98 16.43 18.6 16.28C18.22 16.13 17.8 15.96 17.4 15.8C17 15.64 16.6 15.48 16.2 15.3C15.8 15.12 15.38 14.9 15 14.7C14.62 14.5 14.23 14.26 13.9 14.1C13.57 13.94 13.28 13.82 13 13.75C12.72 13.68 12.47 13.65 12.2 13.7C11.93 13.75 11.7 13.88 11.4 14.05C11.1 14.22 10.77 14.47 10.4 14.7C10.03 14.93 9.63 15.22 9.2 15.45C8.77 15.68 8.33 15.91 7.8 16.1C7.27 16.29 6.63 16.45 6 16.58C5.37 16.71 4.6 16.83 4 16.9C3.4 16.97 2.67 16.98 2.4 17L1 17L1 17L1 ${17 - k}A${20 - k} ${17 - k} 0 0 0 ${21 - k} 0L21 0Z`);
    const TAIL_L = k => svgUri(`M6 8.4C5.95 8.67 5.83 9.53 5.7 10C5.57 10.47 5.37 10.78 5.2 11.2C5.03 11.62 4.9 12.08 4.7 12.5C4.5 12.92 4.27 13.3 4 13.7C3.73 14.1 3.42 14.53 3.1 14.9C2.78 15.27 2.38 15.62 2.1 15.9C1.82 16.18 1.57 16.39 1.4 16.55C1.23 16.71 1.08 16.8 1.1 16.88C1.12 16.95 1.25 16.98 1.5 17C1.75 17.02 2.1 17 2.6 17C3.1 17 3.87 17.01 4.5 17C5.13 16.99 5.93 17 6.4 16.95C6.87 16.9 6.97 16.83 7.3 16.72C7.63 16.61 8.02 16.43 8.4 16.28C8.78 16.13 9.2 15.96 9.6 15.8C10 15.64 10.4 15.48 10.8 15.3C11.2 15.12 11.62 14.9 12 14.7C12.38 14.5 12.77 14.26 13.1 14.1C13.43 13.94 13.72 13.82 14 13.75C14.28 13.68 14.53 13.65 14.8 13.7C15.07 13.75 15.3 13.88 15.6 14.05C15.9 14.22 16.23 14.47 16.6 14.7C16.97 14.93 17.37 15.22 17.8 15.45C18.23 15.68 18.67 15.91 19.2 16.1C19.73 16.29 20.37 16.45 21 16.58C21.63 16.71 22.4 16.83 23 16.9C23.6 16.97 24.33 16.98 24.6 17L26 17L26 17L26 ${17 - k}A${20 - k} ${17 - k} 0 0 1 ${6 + k} 0L6 0Z`);
    const seamK = c => /rgba/.test(c) ? 0.3 : 0.8;
    // 半透明的几套：带尾巴的那条，气泡和尾巴合成一个形状一起画（不再两块拼），半透明下就没有接缝线和棱角。
    // 尾巴轮廓：从气泡边往下甩到尖、再沿底边凹口回到气泡底；每对是 (离尾巴那侧的 x, 离底边的距离)，单位 px
    const GLASS_TAIL = [6,8.6,5.93,8.17,5.88,7.88,5.82,7.56,5.76,7.26,5.7,7,5.55,6.57,5.38,6.19,5.2,5.8,5.04,5.37,4.88,4.93,4.7,4.5,4.49,4.09,4.26,3.7,4,3.3,3.72,2.89,3.57,2.69,3.42,2.49,3.26,2.29,2.93,1.92,2.58,1.57,2.25,1.25,1.95,0.96,1.67,0.7,1.42,0.49,1.24,0.3,1.37,0.02,1.73,-0,2.08,-0,2.43,-0,2.87,-0,3.17,-0,3.5,-0,3.84,-0,4.18,-0,4.5,0,4.83,0,5.17,0.01,5.51,0.01,5.84,0.02,6.14,0.03,6.4,0.05,6.77,0.11,7.02,0.19,7.3,0.28,7.65,0.41,8.02,0.56,8.4,0.72,8.79,0.88,9.2,1.04,9.6,1.2,10,1.36,10.4,1.53,10.8,1.74,11.2,1.94,11.61,2.15,12,2.35,12.38,2.53,12.75,2.69,13.1,2.81,13.42,2.89,13.72,2.93,14,2.94,14.27,2.92,14.53,2.88,14.8,2.81,15.06,2.74,15.32,2.65,15.6,2.54,15.91,2.41,16.24,2.25,16.6,2.08,16.98,1.89,17.38,1.68,17.8,1.47,18.24,1.31,18.7,1.1,18.94,1,19.2,0.9,19.47,0.81,19.76,0.72,20.06,0.64,20.37,0.56,20.68,0.49,21,0.42,21.33,0.36,21.67,0.3,22.01,0.24,22.35,0.19,22.69,0.14,23,0.1,23.31,0.07,23.62,0.05,23.92,0.03,24.2,0.02,24.6,0];
    // 雾蓝的尾巴：边直着下来，底下往外甩一个小尖，底边平（照 TG 雾蓝截图量的）
    const FLARE_TAIL = [6,8.2,5.99,7.76,5.98,7.33,5.95,6.9,5.9,6.49,5.85,6.08,5.78,5.69,5.71,5.31,5.62,4.93,5.51,4.57,5.4,4.22,5.28,3.88,5.14,3.55,5,3.24,4.84,2.94,4.67,2.65,4.49,2.37,4.3,2.11,4.1,1.86,3.89,1.63,3.67,1.41,3.43,1.2,3.19,1.01,2.94,0.84,2.67,0.68,2.4,0.53,2.11,0.4,1.82,0.29,1.51,0.2,1.2,0.12,0.88,0.06,0.54,0.02,0.2,0];
    const glassPoly = (side, rt, tail = GLASS_TAIL) => {
        const right = side === 'sent';
        const P = [];
        const n2 = v => +v.toFixed(2);
        const add = (x, far, y, fromBottom) => {
            const xs = (right ? !far : far) ? `calc(100% - ${n2(x)}px)` : `${n2(x)}px`;
            P.push(xs + ' ' + (fromBottom ? `calc(100% - ${n2(y)}px)` : `${n2(y)}px`));
        };
        const N = 12, Q = Math.PI / 2;
        for (let i = 0; i <= N; i++) { const a = Q * i / N; add(6 + rt - rt * Math.cos(a), false, rt - rt * Math.sin(a), false); }
        for (let i = 0; i <= N; i++) { const a = Q * i / N; add(17 - 17 * Math.sin(a), true, 17 - 17 * Math.cos(a), false); }
        for (let i = 0; i <= N; i++) { const a = Q * i / N; add(17 - 17 * Math.cos(a), true, 17 - 17 * Math.sin(a), true); }
        for (let i = tail.length - 2; i >= 0; i -= 2) add(tail[i], false, tail[i + 1], true);
        return P.join(', ');
    };
    const glassCss = (S, side, kind) => {
        const tail = kind === 'flare' ? FLARE_TAIL : GLASS_TAIL;
        const last = `.message-wrapper.${side}:not(:has(+ .message-wrapper.${side}:not(.ovo-think-wrap)))`;
        const B = `${S} ${last} .message-bubble`;
        const B6 = `${S} .message-wrapper.${side}:not(.ovo-think-wrap) + ${last} .message-bubble`;
        const near = side === 'sent' ? 'right' : 'left', far = side === 'sent' ? 'left' : 'right';
        return `
/* 半透明：带尾巴的那条，气泡+尾巴整块一个形状 */
${B} { background: transparent !important; box-shadow: none !important; -webkit-backdrop-filter: none !important; backdrop-filter: none !important; isolation: isolate; }
${B}::before {
  ${near}: -6px !important; ${far}: 0 !important; top: 0 !important; bottom: 0 !important; width: auto !important; height: auto !important; z-index: -1;
  -webkit-mask-image: none !important; mask-image: none !important;
  -webkit-backdrop-filter: blur(var(--tg-blur)); backdrop-filter: blur(var(--tg-blur));
  -webkit-clip-path: polygon(${glassPoly(side, 12, tail)}); clip-path: polygon(${glassPoly(side, 12, tail)});
}
${B6}::before { -webkit-clip-path: polygon(${glassPoly(side, 6, tail)}); clip-path: polygon(${glassPoly(side, 6, tail)}); }`;
    };
    const both = (side, list) => list.map(c => `#chat-room-screen .message-wrapper.${side} ${c}`).join(',\n');

    function buildCss(t) {
        const S = '#chat-room-screen';
        return `/* ${t.name} · OVO 自带 TG 风格（${t.desc}） */
${S} {
  --tg-out: ${t.out}; --tg-out-fg: ${t.outFg}; --tg-out-meta: ${t.outMeta};
  --tg-in: ${t.inn}; --tg-in-fg: ${t.innFg}; --tg-in-meta: ${t.inMeta};
  --tg-accent: ${t.accent}; --tg-line: ${t.line}; --tg-shadow: ${t.shadow}; --tg-blur: ${t.blur};
  --tg-pill: ${t.pill}; --tg-pill-fg: ${t.pillFg};
  --tg-r: 17px; --tg-r-s: 6px; --tg-r-m: 12px;
  background-color: ${t.bg};
}
/* 没设聊天壁纸时用自带底色；设了壁纸就用壁纸 */
${S}[style*="background-image: none"], ${S}:not([style*="background-image"]) {
  background: ${PATTERN(t.pattern)}, ${t.bgImg} !important;
  background-size: 160px 160px, cover !important;
  background-attachment: scroll !important;
}
${S} > main.content, ${S} .message-area { background: transparent !important; }

/* 顶栏 */
${S} > .app-header {
  background: ${t.head} !important; color: ${t.headFg} !important;
  border-bottom: 0.5px solid var(--tg-line) !important; box-shadow: none !important;
  -webkit-backdrop-filter: blur(20px); backdrop-filter: blur(20px);
}
${S} > .app-header .title, ${S} > .app-header h1 { color: ${t.headFg} !important; }
${S} > .app-header .subtitle, ${S} > .app-header .subtitle span { color: ${t.sub} !important; }
${S} > .app-header .back-btn, ${S} > .app-header .action-btn { color: ${t.accent} !important; }

/* 文字气泡 */
${S} .message-bubble.sent, ${S} .message-wrapper.sent .message-bubble {
  background: var(--tg-out) !important; color: var(--tg-out-fg) !important;
}
${S} .message-bubble.received, ${S} .message-wrapper.received .message-bubble {
  background: var(--tg-in) !important; color: var(--tg-in-fg) !important;
}
${S} .message-bubble {
  border-radius: var(--tg-r) !important; padding: 9px 12px !important;
  box-shadow: var(--tg-shadow) !important;
  -webkit-backdrop-filter: blur(var(--tg-blur)) !important; backdrop-filter: blur(var(--tg-blur)) !important;
  line-height: 1.38;
}
${S} .message-wrapper.sent .message-bubble { border-bottom-right-radius: 20px 17px !important; }
${S} .message-wrapper.received .message-bubble { border-bottom-left-radius: 20px 17px !important; }
/* 尾巴那一侧：一组里第一条的上角中等圆，后面几条的上角、非最后一条的下角都是小圆角 */
${S} .message-wrapper.sent .message-bubble { border-top-right-radius: var(--tg-r-m) !important; }
${S} .message-wrapper.received .message-bubble { border-top-left-radius: var(--tg-r-m) !important; }
${S} .message-wrapper.sent:not(.ovo-think-wrap) + .message-wrapper.sent .message-bubble { border-top-right-radius: var(--tg-r-s) !important; }
${S} .message-wrapper.received:not(.ovo-think-wrap) + .message-wrapper.received .message-bubble { border-top-left-radius: var(--tg-r-s) !important; }
${S} .message-bubble .bubble-content, ${S} .message-bubble .translation-text { color: inherit !important; }

/* 小尾巴：同一边连着发的，只有最后一条带；尾巴那一角是直角，尾巴从角上弯出去 */
${S} .message-wrapper.sent .message-bubble::before,
${S} .message-wrapper.received .message-bubble::before {
  content: ''; position: absolute; bottom: 0; width: 27px; height: 17px; pointer-events: none;
  -webkit-mask-size: 100% 100%; mask-size: 100% 100%; -webkit-mask-repeat: no-repeat; mask-repeat: no-repeat;
}
${S} .message-wrapper.sent .message-bubble::before {
  right: -6px; background: var(--tg-out);
  -webkit-mask-image: url("${TAIL_R(seamK(t.out))}"); mask-image: url("${TAIL_R(seamK(t.out))}");
}
${S} .message-wrapper.received .message-bubble::before {
  left: -6px; background: var(--tg-in);
  -webkit-mask-image: url("${TAIL_L(seamK(t.inn))}"); mask-image: url("${TAIL_L(seamK(t.inn))}");
}
${S} .message-wrapper.sent:has(+ .message-wrapper.sent:not(.ovo-think-wrap)) .message-bubble::before,
${S} .message-wrapper.received:has(+ .message-wrapper.received:not(.ovo-think-wrap)) .message-bubble::before { display: none; }
${S} .message-wrapper.sent:has(+ .message-wrapper.sent:not(.ovo-think-wrap)) .message-bubble { border-bottom-right-radius: var(--tg-r-s) !important; }
${S} .message-wrapper.received:has(+ .message-wrapper.received:not(.ovo-think-wrap)) .message-bubble { border-bottom-left-radius: var(--tg-r-s) !important; }${t.glassTail ? glassCss(S, 'sent', t.glassTail) + glassCss(S, 'received', t.glassTail) + `
/* 尾巴贴着屏幕边，别让聊天页能左右拖 */
${S} .message-area { overflow-x: hidden !important; overscroll-behavior-x: none; }` : ''}

/* 时间放进气泡右下角（聊天设置里开了显示时间才有） */
${S}.show-timestamp .message-bubble .message-time {
  position: relative !important; left: auto !important; right: auto !important; bottom: -4px !important;
  float: right; margin: 6px -3px 0 10px !important; display: inline-block !important;
  font-size: 11px !important; line-height: 1 !important;
}
${S}.show-timestamp .message-wrapper.sent .message-bubble .message-time { color: var(--tg-out-meta) !important; }
${S}.show-timestamp .message-wrapper.received .message-bubble .message-time { color: var(--tg-in-meta) !important; }
${S}.show-timestamp .message-wrapper .message-bubble .message-time::after { content: ' ✓✓'; letter-spacing: -3px; margin-left: 1px; }

/* 卡片、语音条、照片的时间：盖在右下角 */
${S}.show-timestamp .voice-bubble .message-time,
${CARDS.map(c => `${S}.show-timestamp ${c} .message-time`).join(',\n')} {
  position: absolute !important; left: auto !important; right: 10px !important; bottom: 6px !important; margin: 0 !important;
  font-size: 10px !important; z-index: 5;
}
${S}.show-timestamp .message-wrapper.sent .voice-bubble .message-time,
${CARDS.map(c => `${S}.show-timestamp .message-wrapper.sent ${c} .message-time`).join(',\n')} { color: var(--tg-out-meta) !important; }
${S}.show-timestamp .message-wrapper.received .voice-bubble .message-time,
${CARDS.map(c => `${S}.show-timestamp .message-wrapper.received ${c} .message-time`).join(',\n')} { color: var(--tg-in-meta) !important; }
${S}.show-timestamp .message-wrapper.sent .pv-card .message-time, ${S}.show-timestamp .message-wrapper.received .pv-card .message-time { color: #fff !important; text-shadow: 0 1px 2px rgba(0,0,0,.5); }

/* 引用：放进气泡顶上 */
${S} .message-wrapper:has(.quoted-message) { margin-bottom: 12px !important; }
${S} .message-wrapper:has(.quoted-message) .translation-text { margin-top: 0 !important; }
${S} .message-bubble .quoted-message {
  position: static !important; display: block !important; height: auto !important; line-height: 1.3 !important; color: inherit !important;
  min-width: 0 !important; max-width: none !important; text-align: left !important;
  background: color-mix(in srgb, var(--tg-accent) 13%, transparent) !important;
  border: 0 !important; border-left: 3px solid var(--tg-accent) !important;
  border-radius: 6px !important; padding: 4px 8px !important; margin: 2px 0 5px !important;
  -webkit-backdrop-filter: none !important; backdrop-filter: none !important;
}
${S} .message-wrapper.sent .message-bubble .quoted-message {
  background: color-mix(in srgb, var(--tg-out-meta) 18%, transparent) !important; border-left-color: var(--tg-out-meta) !important;
}
${S} .quoted-message .quoted-sender { display: block !important; color: var(--tg-accent) !important; font-weight: 600 !important; font-size: 12.5px !important; margin: 0 !important; }
${S} .message-wrapper.sent .quoted-message .quoted-sender { color: var(--tg-out-meta) !important; }
${S} .quoted-message .quoted-text {
  display: block !important; margin: 0 !important; font-size: 13px !important; color: inherit !important; opacity: .85;
  white-space: nowrap !important; overflow: hidden !important; text-overflow: ellipsis !important; max-width: 220px;
}

/* 语音条：圆形播放键 + 波形 + 时长 */
${S} .message-wrapper.sent .voice-bubble { background: var(--tg-out) !important; color: var(--tg-out-fg) !important; --tg-btn: var(--tg-out-meta); --tg-wave: var(--tg-out-meta); }
${S} .message-wrapper.received .voice-bubble { background: var(--tg-in) !important; color: var(--tg-in-fg) !important; --tg-btn: var(--tg-accent); --tg-wave: var(--tg-accent); }
${S} .voice-bubble {
  flex-direction: row !important; justify-content: flex-start !important; gap: 0;
  min-width: 190px !important; max-width: 240px !important; padding: 7px 12px 16px 8px !important;
  border-radius: var(--tg-r) !important; box-shadow: var(--tg-shadow) !important;
  -webkit-backdrop-filter: blur(var(--tg-blur)) !important; backdrop-filter: blur(var(--tg-blur)) !important;
}
${S} .message-wrapper.sent .voice-bubble { border-bottom-right-radius: 4px !important; }
${S} .message-wrapper.received .voice-bubble { border-bottom-left-radius: 4px !important; }
${S} .voice-bubble .play-icon, ${S} .voice-bubble .pause-icon {
  width: 38px !important; height: 38px !important; padding: 10px; box-sizing: border-box;
  border-radius: 50%; background: var(--tg-btn); color: ${t.dark ? '#fff' : '#fff'}; transform: none !important; flex-shrink: 0;
}
${S} .message-wrapper.sent .voice-bubble .play-icon, ${S} .message-wrapper.sent .voice-bubble .pause-icon { color: var(--tg-out); }
${S} .voice-bubble .play-icon { padding-left: 12px; }
${S} .voice-bubble::after {
  content: ''; flex: 1; height: 20px; margin: 0 0 0 10px; min-width: 70px;
  background: var(--tg-wave); opacity: .85;
  -webkit-mask: ${WAVE} left center / auto 20px repeat-x; mask: ${WAVE} left center / auto 20px repeat-x;
}
${S} .voice-bubble .duration {
  position: absolute; left: 56px; bottom: 4px; margin: 0 !important; font-size: 11px !important; opacity: .75;
}
${S} .voice-transcript, ${S} .gift-card-description {
  border-radius: 14px !important; box-shadow: var(--tg-shadow) !important; font-size: 14px !important;
  -webkit-backdrop-filter: blur(var(--tg-blur)) !important; backdrop-filter: blur(var(--tg-blur)) !important;
}
${S} .message-wrapper.sent .voice-transcript, ${S} .message-wrapper.sent .gift-card-description { background: var(--tg-out) !important; color: var(--tg-out-fg) !important; }
${S} .message-wrapper.received .voice-transcript, ${S} .message-wrapper.received .gift-card-description { background: var(--tg-in) !important; color: var(--tg-in-fg) !important; }

/* 卡片统一：跟气泡一个颜色、一个圆角 */
${both('sent', CARDS)} {
  background: var(--tg-out) !important; color: var(--tg-out-fg) !important; --tg-card-meta: var(--tg-out-meta); --tg-card-fg: var(--tg-out-fg); --tg-card-btn: var(--tg-out-meta);
}
${both('received', CARDS)} {
  background: var(--tg-in) !important; color: var(--tg-in-fg) !important; --tg-card-meta: var(--tg-in-meta); --tg-card-fg: var(--tg-in-fg); --tg-card-btn: var(--tg-accent);
}
${CARDS.map(c => `${S} ${c}`).join(', ')} {
  border: 0 !important; border-radius: var(--tg-r) !important; box-shadow: var(--tg-shadow) !important;
  -webkit-backdrop-filter: blur(var(--tg-blur)) !important; backdrop-filter: blur(var(--tg-blur)) !important;
}
${CARDS.map(c => `${S} .message-wrapper.sent ${c}`).join(', ')} { border-bottom-right-radius: 4px !important; }
${CARDS.map(c => `${S} .message-wrapper.received ${c}`).join(', ')} { border-bottom-left-radius: 4px !important; }

/* 转账 / 定位 */
${S} .transfer-card::after, ${S} .location-card::after { display: none !important; }
${S} .transfer-card, ${S} .location-card { height: auto !important; min-height: 0 !important; width: 210px !important; }
${S} .transfer-content, ${S} .location-content { padding: 11px 13px 10px !important; gap: 2px; }
${S} .transfer-title, ${S} .location-title { color: var(--tg-card-meta) !important; font-size: 12px !important; margin: 0 !important; }
${S} .transfer-title::before {
  content: '¥' !important; width: 18px !important; height: 18px !important; border-radius: 50% !important;
  background: var(--tg-card-btn) !important; color: ${t.dark ? '#fff' : '#fff'} !important; font-size: 11px !important;
}
${S} .location-title::before { width: 18px !important; height: 18px !important; border-radius: 50% !important; background-color: var(--tg-card-btn) !important; }
${S} .transfer-amount, ${S} .location-place { color: var(--tg-card-fg) !important; margin-top: 4px !important; }
${S} .transfer-remark, ${S} .location-distance { color: var(--tg-card-meta) !important; }
${S} .transfer-status, ${S} .location-status {
  background: color-mix(in srgb, var(--tg-card-btn) 16%, transparent) !important; color: var(--tg-card-btn) !important;
  border-radius: 9px !important; padding: 6px 0 !important; font-size: 12px !important; font-weight: 600 !important; margin-top: 8px !important;
}
${S} .transfer-card .overlay, ${S} .location-card .overlay { background: transparent !important; }

/* 礼物 */
${S} .gift-card { padding: 10px 12px !important; width: 220px !important; }
${S} .gift-card-icon { width: 44px !important; height: 44px !important; border-radius: 12px; margin-right: 12px !important; }
${S} .gift-card-text { color: var(--tg-card-fg) !important; font-family: inherit !important; font-size: 15px !important; font-weight: 600 !important; }
${S} .gift-card-received-stamp { color: var(--tg-card-btn) !important; border-color: var(--tg-card-btn) !important; font-family: inherit !important; font-size: 12px !important; }

/* 照片/视频 */
${S} .pv-card { padding: 0 !important; overflow: hidden !important; }
${S} .message-wrapper.sent .pv-card-content { background: var(--tg-out) !important; color: var(--tg-out-fg) !important; }
${S} .message-wrapper.received .pv-card-content { background: var(--tg-in) !important; color: var(--tg-in-fg) !important; }

/* 小票 */
${S} .receipt-bubble .receipt-header, ${S} .receipt-bubble .receipt-items, ${S} .receipt-bubble .receipt-total-section,
${S} .receipt-bubble .receipt-footer { background: transparent !important; border-color: var(--tg-line) !important; }
${S} .receipt-bubble, ${S} .receipt-bubble * { color: inherit; }
${S} .receipt-bubble .receipt-id, ${S} .receipt-bubble .receipt-delivery-info, ${S} .receipt-bubble .receipt-item-qty { color: var(--tg-card-meta) !important; }
${S} .receipt-bubble .receipt-total-price, ${S} .receipt-bubble .receipt-brand { color: var(--tg-card-fg) !important; }
${S} .receipt-bubble .receipt-total-section { border-top: 1px solid var(--tg-line) !important; }
${S} .receipt-bubble .receipt-dots { border-color: var(--tg-line) !important; }
${S} .receipt-bubble::before, ${S} .receipt-bubble::after { display: none !important; }
${S} .receipt-action-btn { background: color-mix(in srgb, var(--tg-card-btn) 16%, transparent) !important; color: var(--tg-card-btn) !important; border: 0 !important; border-radius: 9px !important; }

/* 论坛 / 小剧场 / 专注 分享卡里的小字 */
${S} .forum-share-card *, ${S} .theater-share-card-bubble *, ${S} .pomodoro-record-card * { border-color: var(--tg-line) !important; }
${S} .forum-share-title, ${S} .theater-share-title { color: var(--tg-card-fg) !important; }
${S} .forum-share-summary, ${S} .theater-share-preview, ${S} .theater-share-time, ${S} .theater-share-char, ${S} .pomodoro-record-body { color: var(--tg-card-meta) !important; }

/* 日期、系统提示：半透明小药丸 */
${S} .system-notification-bubble, ${S} .time-divider .system-notification-bubble {
  background: var(--tg-pill) !important; color: var(--tg-pill-fg) !important;
  border-radius: 12px !important; padding: 3px 10px !important; font-size: 12.5px !important; font-weight: 500 !important;
  border: 0 !important; box-shadow: none !important;
  -webkit-backdrop-filter: blur(10px); backdrop-filter: blur(10px);
}
${S} .proactive-skip-thinking { background: var(--tg-in) !important; color: var(--tg-in-fg) !important; border-radius: 12px !important; }

/* 间距：同一个人连着发的挨近一点，换人再空开 */
${S} .message-wrapper.sent:has(+ .message-wrapper.sent:not(.ovo-think-wrap)),
${S} .message-wrapper.received:has(+ .message-wrapper.received:not(.ovo-think-wrap)) { margin-bottom: 4px !important; }
${S} .message-wrapper.sent:has(+ .message-wrapper.received:not(.ovo-think-wrap)),
${S} .message-wrapper.received:has(+ .message-wrapper.sent:not(.ovo-think-wrap)) { margin-bottom: 10px !important; }

/* 底部输入栏 */
${S} .chat-input-wrapper, ${S} .message-input-area {
  background: ${t.bar} !important; border-top: 0 !important; box-shadow: none !important;
}
${S} .message-input-area#message-input-default { padding-bottom: 16px !important; }
${S} .chat-input-wrapper { border-top: 0.5px solid var(--tg-line) !important; -webkit-backdrop-filter: blur(20px); backdrop-filter: blur(20px); }
${S} .message-input-area .input-wrapper {
  background: ${t.field} !important; border-radius: 20px !important; border: ${t.dark ? '0' : '0.5px solid rgba(0,0,0,0.10)'} !important;
}
${S} #message-input { color: ${t.fieldFg} !important; background: transparent !important; }
${S} #message-input::placeholder { color: ${t.icon} !important; }
${S} .message-input-area .icon-btn { color: ${t.icon} !important; }
${S} .message-input-area .icon-btn.circle-bg { background: transparent !important; }
/* 左边加号改成「重回」（图标还是加号）；功能键变透明，藏在输入框里表情包左边 */
${S} #message-input-default > #quick-regenerate-btn { display: flex !important; order: 0; width: 32px; height: 32px; position: relative; background: transparent !important; }
${S} #message-input-default > #quick-regenerate-btn svg { visibility: hidden !important; }
${S} #message-input-default > #quick-regenerate-btn::before {
  content: ''; position: absolute; inset: 0; background: ${t.icon};
  -webkit-mask: ${PLUS} center / 22px 22px no-repeat; mask: ${PLUS} center / 22px 22px no-repeat; pointer-events: none;
}
${S} #message-input-default > .input-wrapper { order: 1; }
${S} #message-input-default > #toggle-expansion-btn { order: 2; width: 28px !important; height: 36px !important; margin-left: -68px; margin-right: 32px; position: relative; z-index: 2; opacity: 0 !important; background: transparent !important; }
${S} #message-input-default > #get-reply-btn { order: 3; }
${S} #message-input-default > #send-message-btn { order: 4; }
${S} #message-input-default #message-input { padding-right: 62px !important; }
${S} #get-reply-btn circle { fill: ${t.dark ? '#2b5278' : 'transparent'}; }
${S} #get-reply-btn g { fill: ${t.dark ? '#fff' : t.icon}; }
${S} .typing-indicator { color: ${t.sub} !important; }
${t.dark ? `
/* 夜间：展开面板和回复条也换深色 */
${S} #chat-expansion-panel { background: #17212b !important; }
${S} #chat-expansion-panel .expansion-item-name { color: #c7d0d9 !important; }
${S} #chat-expansion-panel .expansion-item-icon { background: #242f3d !important; color: #6ab3f3 !important; }
${S} #reply-preview-bar { background: #17212b !important; color: #fff !important; }
${S} .voice-transcript a, ${S} .message-bubble a { color: #6ab3f3 !important; }
` : ''}${t.extra ? t.extra(S) : ''}`;
    }


    // 老版本的样式指纹：已经存进预设列表、或者已经套在聊天上的旧版，打开时换成新版。
    // 只换和旧版一字不差的；自己动过的不碰。以后再改样式：先把当前版每套的 fingerprint(css) 加进这里，再改。
    const OLD_VERSIONS = {"TG·夜蓝": ["jivw28_26324", "afaph3_27993", "92ve04_28276", "166zbft_32480", "150uqo7_32973", "km8qzj_34701", "1i15zs_34632"], "TG·粉紫奶油": ["l594iy_25893", "1d403pp_27562", "3oa8im_27845", "pjlz8z_32049", "azzzwd_32542", "90x2pu_34270", "ii6pvp_34201"], "TG·橘子汽水": ["6gkdeq_25886", "1dhoo85_27555", "1hl5uie_27838", "1je5cuz_32042", "15d16s5_32535", "1uazmp6_34263", "c3a2st_34194"], "TG·粉蓝汽水": ["1kf6em6_25891", "s41ruh_27560", "1cs5ngq_27843", "sltt7r_32047", "2ja9ft_32540", "dnkpdi_34268", "v44pv5_34199"], "TG·烟灰": ["x7jimt_25909", "4arylu_27578", "4ckxep_27861", "brsggc_32065", "xpp4hu_32558", "1su3yiq_38650", "1dbriv5_68494", "fk0ckv_34286", "1n0mc7c_34217"], "TG·百合粉": ["iv2esy_25889", "9058ad_27558", "1aeivye_27841", "197egh7_32045", "cw80lh_32538", "1u9s8lh_38630", "1rk4tqe_68474", "g57k14_34266", "1vmu84v_34197"], "TG·焦糖拿铁": ["1m6owuo_32703", "1g1j2yo_32730", "mvao24_32730", "1x0el46_32729", "scawva_38821", "x6k0x1_68665", "1h4atcg_68785", "1lkn684_70513", "18fga6b_70444"], "TG·雾蓝": ["ih0lfr_32980", "c68fvc_33656", "rgsg0e_33980", "1x7tn81_33979", "9iq25k_40056", "zcmmjv_69900", "23fu3_47012", "ti1uy3_52736", "jd06pd_52856", "1s10b74_54584", "ifga6v_54515", "1q8comt_54515"]};
    function fingerprint(css) {
        const s = String(css || '').trim();
        let x = 5381;
        for (let i = 0; i < s.length; i++) x = ((x * 33) ^ s.charCodeAt(i)) >>> 0;
        return x.toString(36) + '_' + s.length;
    }

    async function upgrade() {
        try {
            if (typeof db === 'undefined' || !db) return 0;
            const latest = {};
            const oldToName = {};
            presets().forEach(p => { latest[p.name] = p.css; });
            Object.keys(OLD_VERSIONS).forEach(name => OLD_VERSIONS[name].forEach(f => { oldToName[f] = name; }));
            const nameOf = css => (typeof css === 'string' && css.trim().startsWith('/* TG·')) ? oldToName[fingerprint(css)] : undefined;
            let changed = 0;
            let presetsChanged = false;
            (Array.isArray(db.bubbleCssPresets) ? db.bubbleCssPresets : []).forEach(p => {
                const name = p && nameOf(p.css);
                if (name && latest[name] && p.css !== latest[name]) { p.css = latest[name]; presetsChanged = true; changed++; }
            });
            if (presetsChanged && typeof saveGlobalSettings === 'function') await saveGlobalSettings(['bubbleCssPresets']);
            const fix = async (list, save) => {
                for (const chat of (Array.isArray(list) ? list : [])) {
                    const name = chat && nameOf(chat.customBubbleCss);
                    if (!name || !latest[name] || chat.customBubbleCss === latest[name]) continue;
                    chat.customBubbleCss = latest[name];
                    changed++;
                    if (typeof save === 'function') await save(chat.id);
                }
            };
            await fix(db.characters, typeof saveCharacter === 'function' ? saveCharacter : null);
            await fix(db.groups, typeof saveGroup === 'function' ? saveGroup : null);
            return changed;
        } catch (e) {
            console.warn('[TG 预设] 升级旧版失败', e);
            return 0;
        }
    }

    function presets() {
        return THEMES.map(t => ({ name: t.name, css: buildCss(t) }));
    }

    // 第一次：把六套放进预设列表（已经有同名的就不动）。删掉的不会再自己冒出来。
    // 第一次打开时把六套放进「气泡 CSS 预设」列表；只存预设这一项，存成功才记下，删掉的不会再回来
    async function seed() {
        try {
            if (typeof db === 'undefined' || !db) return false;
            // 记下已经放过的名字：删掉的不会再回来，以后新加的套会补进去
            let seeded = [];
            try { seeded = JSON.parse(localStorage.getItem(SEEDED_KEY) || '[]'); } catch (e) { seeded = []; }
            if (!Array.isArray(seeded)) seeded = [];
            if (!seeded.length && localStorage.getItem(SEED_KEY)) seeded = FIRST_SIX.slice();
            const todo = presets().filter(p => !seeded.includes(p.name));
            if (!todo.length) return 0;
            if (!Array.isArray(db.bubbleCssPresets)) db.bubbleCssPresets = [];
            let added = 0;
            todo.forEach(p => {
                if (!db.bubbleCssPresets.some(x => x && x.name === p.name)) { db.bubbleCssPresets.push(p); added++; }
            });
            const done = () => {
                localStorage.setItem(SEEDED_KEY, JSON.stringify(seeded.concat(todo.map(p => p.name))));
                if (!localStorage.getItem(SEED_KEY)) localStorage.setItem(SEED_KEY, String(Date.now()));
            };
            if (!added) { done(); return 0; }
            const ok = typeof saveGlobalSettings === 'function' ? await saveGlobalSettings(['bubbleCssPresets']) : false;
            if (ok) done();
            return ok ? added : false;
        } catch (e) {
            console.warn('[TG 预设] 放进列表失败', e);
            return false;
        }
    }

    window.OvoTgBubblePresets = { THEMES, buildCss, presets, seed, upgrade, fingerprint };
})();
