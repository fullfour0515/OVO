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
            name: 'TG·雾蓝', desc: '蓝紫磨砂半透明，配冷色照片壁纸',
            bg: '#6f7d9e', bgImg: 'linear-gradient(170deg,#b3c2e2,#56637f)', pattern: 'rgba(255,255,255,0.08)',
            head: '#e8ecf5', headFg: '#222', sub: '#7f879a', accent: '#4a78c8',
            out: 'rgba(168,190,246,0.38)', outFg: '#fff', outMeta: 'rgba(255,255,255,0.88)',
            inn: 'rgba(214,220,236,0.42)', innFg: '#1c1c1e', inMeta: 'rgba(255,255,255,0.92)',
            bar: 'rgba(232,236,245,0.90)', field: '#ffffff', fieldFg: '#222', icon: '#7f879a',
            pill: 'rgba(60,72,104,0.42)', pillFg: '#fff', line: 'rgba(0,0,0,0.08)', shadow: '0 1px 3px rgba(20,30,60,0.16)', blur: '3px',
            extra: S => `
/* 雾蓝：双勾是蓝的；发出去的卡片按钮用蓝色，免得白底白字 */
${S}.show-timestamp .message-wrapper .message-bubble .message-time::after { color: #2b98c5; }
${S} .message-wrapper.sent .transfer-card, ${S} .message-wrapper.sent .location-card, ${S} .message-wrapper.sent .gift-card,
${S} .message-wrapper.sent .receipt-bubble { --tg-card-btn: #4a78c8; }
/* 头像：自己这边不显示；对方只在一组的最后一条旁边显示，贴着底边 */
${S} .message-wrapper.sent .message-bubble-row > .message-info { display: none !important; }
${S} .message-wrapper.received .message-bubble-row { align-items: flex-end !important; }
${S} .message-wrapper.received .message-bubble-row > .message-info {
  align-self: flex-end !important; position: relative !important; width: 44px !important; min-width: 44px !important;
  height: 0 !important; min-height: 0 !important; overflow: visible !important;
}
${S} .message-wrapper.received .message-bubble-row > .message-info > .message-avatar {
  position: absolute !important; left: 0 !important; bottom: 0 !important; top: auto !important; margin: 0 !important;
  width: 44px !important; height: 44px !important; border-radius: 50% !important;
}
${S} .message-wrapper.received:has(+ .message-wrapper.received:not(.ovo-think-wrap)) .message-bubble-row > .message-info { visibility: hidden !important; }`
        },
        {
            name: 'TG·焦糖拿铁', desc: '奶咖暖棕毛玻璃，配秋冬棕色毛绒壁纸',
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
    const TAIL_R_GLASS = svgUri(`M21 8.4L21.02 8.53L21.05 8.7L21.08 8.9L21.12 9.12L21.16 9.36L21.21 9.59L21.25 9.81L21.3 10L21.35 10.17L21.41 10.33L21.47 10.48L21.54 10.62L21.6 10.76L21.67 10.9L21.74 11.05L21.8 11.2L21.86 11.36L21.92 11.52L21.98 11.69L22.04 11.85L22.1 12.01L22.16 12.18L22.23 12.34L22.3 12.5L22.38 12.66L22.46 12.81L22.54 12.96L22.62 13.11L22.71 13.26L22.8 13.4L22.9 13.55L23 13.7L23.1 13.85L23.21 14L23.32 14.16L23.43 14.31L23.55 14.46L23.66 14.61L23.78 14.76L23.9 14.9L24.02 15.04L24.15 15.17L24.28 15.31L24.41 15.43L24.54 15.56L24.67 15.68L24.79 15.79L24.9 15.9L25.01 16.01L25.12 16.11L25.23 16.21L25.34 16.3L25.43 16.38L25.52 16.46L25.61 16.53L25.68 16.6L25.75 16.67L25.79 16.74L25.81 16.81L25.8 16.87L25.76 16.92L25.7 16.96L25.59 16.99L25.45 17L25.32 17L25.19 17L25.06 17L24.93 17L24.79 17L24.66 17L24.53 17L24.4 17L24.2 17L23.98 17L23.75 17L23.5 17L23.25 17L22.99 17L22.74 17L22.5 17L22.26 17L22 17L21.75 16.99L21.49 16.99L21.24 16.99L21.01 16.98L20.79 16.97L20.6 16.95L20.44 16.93L20.31 16.91L20.2 16.88L20.1 16.86L20.01 16.83L19.91 16.8L19.81 16.76L19.7 16.72L19.57 16.68L19.44 16.63L19.31 16.57L19.17 16.52L19.03 16.46L18.89 16.4L18.74 16.34L18.6 16.28L18.46 16.22L18.31 16.16L18.16 16.1L18.01 16.04L17.86 15.98L17.7 15.92L17.55 15.86L17.4 15.8L17.25 15.74L17.1 15.68L16.95 15.62L16.8 15.56L16.65 15.5L16.5 15.43L16.35 15.37L16.2 15.3L16.05 15.23L15.9 15.16L15.74 15.08L15.59 15.01L15.44 14.93L15.29 14.85L15.14 14.78L15 14.7L14.86 14.62L14.71 14.54L14.57 14.46L14.43 14.38L14.29 14.31L14.16 14.23L14.03 14.16L13.9 14.1L13.78 14.04L13.66 13.99L13.54 13.94L13.43 13.89L13.32 13.85L13.21 13.81L13.11 13.78L13 13.75L12.9 13.73L12.79 13.76L12.7 13.82L12.6 13.88L12.5 13.94L12.4 14L12.3 14.06L12.2 14.11L12.1 14.17L12 14.23L11.91 14.28L11.81 14.33L11.71 14.39L11.61 14.44L11.51 14.49L11.4 14.55L11.29 14.61L11.17 14.67L11.05 14.73L10.93 14.79L10.8 14.85L10.67 14.91L10.54 14.97L10.4 15.04L10.26 15.1L10.12 15.16L9.97 15.22L9.82 15.29L9.67 15.35L9.52 15.41L9.36 15.47L9.2 15.54L9.04 15.6L8.87 15.66L8.71 15.72L8.54 15.79L8.36 15.87L8.18 15.95L7.99 16.03L7.8 16.1L7.6 16.17L7.38 16.24L7.16 16.3L6.94 16.36L6.71 16.42L6.47 16.48L6.24 16.53L6 16.58L5.76 16.63L5.51 16.68L5.25 16.72L4.99 16.76L4.73 16.8L4.48 16.84L4.23 16.87L4 16.9L3.77 16.92L3.53 16.94L3.3 16.96L3.08 16.97L2.87 16.98L2.68 16.99L2.52 16.99L2.4 17L1 17A20 17 0 0 0 21 0Z`);
    const TAIL_L_GLASS = svgUri(`M6 8.4L5.98 8.53L5.95 8.7L5.92 8.9L5.88 9.12L5.84 9.36L5.79 9.59L5.75 9.81L5.7 10L5.65 10.17L5.59 10.33L5.53 10.48L5.46 10.62L5.4 10.76L5.33 10.9L5.26 11.05L5.2 11.2L5.14 11.36L5.08 11.52L5.02 11.69L4.96 11.85L4.9 12.01L4.84 12.18L4.77 12.34L4.7 12.5L4.62 12.66L4.54 12.81L4.46 12.96L4.38 13.11L4.29 13.26L4.2 13.4L4.1 13.55L4 13.7L3.9 13.85L3.79 14L3.68 14.16L3.57 14.31L3.45 14.46L3.34 14.61L3.22 14.76L3.1 14.9L2.98 15.04L2.85 15.17L2.72 15.31L2.58 15.43L2.46 15.56L2.33 15.68L2.21 15.79L2.1 15.9L1.99 16.01L1.88 16.11L1.77 16.21L1.67 16.3L1.57 16.38L1.48 16.46L1.39 16.53L1.32 16.6L1.25 16.67L1.21 16.74L1.19 16.81L1.2 16.87L1.24 16.92L1.3 16.96L1.41 16.99L1.55 17L1.68 17L1.81 17L1.94 17L2.08 17L2.21 17L2.34 17L2.47 17L2.6 17L2.8 17L3.02 17L3.25 17L3.5 17L3.75 17L4.01 17L4.26 17L4.5 17L4.74 17L5 17L5.25 16.99L5.51 16.99L5.76 16.99L5.99 16.98L6.21 16.97L6.4 16.95L6.56 16.93L6.69 16.91L6.8 16.88L6.9 16.86L6.99 16.83L7.09 16.8L7.19 16.76L7.3 16.72L7.43 16.68L7.56 16.63L7.69 16.57L7.83 16.52L7.97 16.46L8.11 16.4L8.26 16.34L8.4 16.28L8.54 16.22L8.69 16.16L8.84 16.1L8.99 16.04L9.14 15.98L9.3 15.92L9.45 15.86L9.6 15.8L9.75 15.74L9.9 15.68L10.05 15.62L10.2 15.56L10.35 15.5L10.5 15.43L10.65 15.37L10.8 15.3L10.95 15.23L11.1 15.16L11.26 15.08L11.41 15.01L11.56 14.93L11.71 14.85L11.86 14.78L12 14.7L12.14 14.62L12.29 14.54L12.43 14.46L12.57 14.38L12.71 14.31L12.84 14.23L12.97 14.16L13.1 14.1L13.22 14.04L13.34 13.99L13.46 13.94L13.57 13.89L13.68 13.85L13.79 13.81L13.89 13.78L14 13.75L14.1 13.73L14.21 13.76L14.3 13.82L14.4 13.88L14.5 13.94L14.6 14L14.7 14.06L14.8 14.11L14.9 14.17L15 14.23L15.09 14.28L15.19 14.33L15.29 14.39L15.39 14.44L15.49 14.49L15.6 14.55L15.71 14.61L15.83 14.67L15.95 14.73L16.07 14.79L16.2 14.85L16.33 14.91L16.46 14.97L16.6 15.04L16.74 15.1L16.88 15.16L17.03 15.22L17.18 15.29L17.33 15.35L17.48 15.41L17.64 15.47L17.8 15.54L17.96 15.6L18.13 15.66L18.29 15.72L18.46 15.79L18.64 15.87L18.82 15.95L19.01 16.03L19.2 16.1L19.4 16.17L19.62 16.24L19.84 16.3L20.06 16.36L20.29 16.42L20.53 16.48L20.76 16.53L21 16.58L21.24 16.63L21.49 16.68L21.75 16.72L22.01 16.76L22.27 16.8L22.52 16.84L22.77 16.87L23 16.9L23.23 16.92L23.47 16.94L23.7 16.96L23.92 16.97L24.13 16.98L24.32 16.99L24.48 16.99L24.6 17L26 17A20 17 0 0 1 6 0Z`);
    // 半透明的几套用 *_GLASS：不和气泡叠边（叠了会变亮成白线），也不越过气泡圆角，尾尖略圆
    const TAIL_R = k => k === 0 ? TAIL_R_GLASS : svgUri(`M21 8.4C21.05 8.67 21.17 9.53 21.3 10C21.43 10.47 21.63 10.78 21.8 11.2C21.97 11.62 22.1 12.08 22.3 12.5C22.5 12.92 22.73 13.3 23 13.7C23.27 14.1 23.58 14.53 23.9 14.9C24.22 15.27 24.62 15.62 24.9 15.9C25.18 16.18 25.43 16.39 25.6 16.55C25.77 16.71 25.92 16.8 25.9 16.88C25.88 16.95 25.75 16.98 25.5 17C25.25 17.02 24.9 17 24.4 17C23.9 17 23.13 17.01 22.5 17C21.87 16.99 21.07 17 20.6 16.95C20.13 16.9 20.03 16.83 19.7 16.72C19.37 16.61 18.98 16.43 18.6 16.28C18.22 16.13 17.8 15.96 17.4 15.8C17 15.64 16.6 15.48 16.2 15.3C15.8 15.12 15.38 14.9 15 14.7C14.62 14.5 14.23 14.26 13.9 14.1C13.57 13.94 13.28 13.82 13 13.75C12.72 13.68 12.47 13.65 12.2 13.7C11.93 13.75 11.7 13.88 11.4 14.05C11.1 14.22 10.77 14.47 10.4 14.7C10.03 14.93 9.63 15.22 9.2 15.45C8.77 15.68 8.33 15.91 7.8 16.1C7.27 16.29 6.63 16.45 6 16.58C5.37 16.71 4.6 16.83 4 16.9C3.4 16.97 2.67 16.98 2.4 17L1 17L1 17L1 ${17 - k}A${20 - k} ${17 - k} 0 0 0 ${21 - k} 0L21 0Z`);
    const TAIL_L = k => k === 0 ? TAIL_L_GLASS : svgUri(`M6 8.4C5.95 8.67 5.83 9.53 5.7 10C5.57 10.47 5.37 10.78 5.2 11.2C5.03 11.62 4.9 12.08 4.7 12.5C4.5 12.92 4.27 13.3 4 13.7C3.73 14.1 3.42 14.53 3.1 14.9C2.78 15.27 2.38 15.62 2.1 15.9C1.82 16.18 1.57 16.39 1.4 16.55C1.23 16.71 1.08 16.8 1.1 16.88C1.12 16.95 1.25 16.98 1.5 17C1.75 17.02 2.1 17 2.6 17C3.1 17 3.87 17.01 4.5 17C5.13 16.99 5.93 17 6.4 16.95C6.87 16.9 6.97 16.83 7.3 16.72C7.63 16.61 8.02 16.43 8.4 16.28C8.78 16.13 9.2 15.96 9.6 15.8C10 15.64 10.4 15.48 10.8 15.3C11.2 15.12 11.62 14.9 12 14.7C12.38 14.5 12.77 14.26 13.1 14.1C13.43 13.94 13.72 13.82 14 13.75C14.28 13.68 14.53 13.65 14.8 13.7C15.07 13.75 15.3 13.88 15.6 14.05C15.9 14.22 16.23 14.47 16.6 14.7C16.97 14.93 17.37 15.22 17.8 15.45C18.23 15.68 18.67 15.91 19.2 16.1C19.73 16.29 20.37 16.45 21 16.58C21.63 16.71 22.4 16.83 23 16.9C23.6 16.97 24.33 16.98 24.6 17L26 17L26 17L26 ${17 - k}A${20 - k} ${17 - k} 0 0 1 ${6 + k} 0L6 0Z`);
    const seamK = c => /rgba/.test(c) ? 0 : 0.8;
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
${S} .message-wrapper.received:has(+ .message-wrapper.received:not(.ovo-think-wrap)) .message-bubble { border-bottom-left-radius: var(--tg-r-s) !important; }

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
    const OLD_VERSIONS = {"TG·夜蓝": ["jivw28_26324", "afaph3_27993", "92ve04_28276", "166zbft_32480", "150uqo7_32973"], "TG·粉紫奶油": ["l594iy_25893", "1d403pp_27562", "3oa8im_27845", "pjlz8z_32049", "azzzwd_32542"], "TG·橘子汽水": ["6gkdeq_25886", "1dhoo85_27555", "1hl5uie_27838", "1je5cuz_32042", "15d16s5_32535"], "TG·粉蓝汽水": ["1kf6em6_25891", "s41ruh_27560", "1cs5ngq_27843", "sltt7r_32047", "2ja9ft_32540"], "TG·烟灰": ["x7jimt_25909", "4arylu_27578", "4ckxep_27861", "brsggc_32065", "xpp4hu_32558"], "TG·百合粉": ["iv2esy_25889", "9058ad_27558", "1aeivye_27841", "197egh7_32045", "cw80lh_32538"], "TG·焦糖拿铁": ["1m6owuo_32703", "1g1j2yo_32730", "mvao24_32730", "1x0el46_32729"], "TG·雾蓝": ["ih0lfr_32980", "c68fvc_33656", "rgsg0e_33980", "1x7tn81_33979"]};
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
