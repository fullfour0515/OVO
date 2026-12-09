// XXHash64 纯 JS 实现（BigInt），与 hashlib 的 XXHash64(seed) 语义一致：
// Kelivo 的 cch 指纹用 XXHash64(0x4d659218e32a3268) 对最终序列化 JSON 取摘要。
const P1 = 11400714785074694791n;
const P2 = 14029467366897019727n;
const P3 = 1609587929392839161n;
const P4 = 9650029242287828579n;
const P5 = 2870177450012600261n;
const MASK = (1n << 64n) - 1n;

const rotl = (x, r) => ((x << r) | (x >> (64n - r))) & MASK;
const round = (acc, input) => {
    acc = (acc + ((input * P2) & MASK)) & MASK;
    acc = rotl(acc, 31n);
    return (acc * P1) & MASK;
};
const mergeRound = (acc, val) => {
    acc ^= round(0n, val);
    return (acc * P1 + P4) & MASK;
};

export function xxhash64(buffer, seed = 0n) {
    const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
    const len = buf.length;
    let p = 0;
    let h;
    if (len >= 32) {
        let v1 = (seed + P1 + P2) & MASK;
        let v2 = (seed + P2) & MASK;
        let v3 = seed & MASK;
        let v4 = (seed - P1) & MASK;
        const limit = len - 32;
        while (p <= limit) {
            v1 = round(v1, buf.readBigUInt64LE(p)); p += 8;
            v2 = round(v2, buf.readBigUInt64LE(p)); p += 8;
            v3 = round(v3, buf.readBigUInt64LE(p)); p += 8;
            v4 = round(v4, buf.readBigUInt64LE(p)); p += 8;
        }
        h = (rotl(v1, 1n) + rotl(v2, 7n) + rotl(v3, 12n) + rotl(v4, 18n)) & MASK;
        h = mergeRound(h, v1);
        h = mergeRound(h, v2);
        h = mergeRound(h, v3);
        h = mergeRound(h, v4);
    } else {
        h = (seed + P5) & MASK;
    }
    h = (h + BigInt(len)) & MASK;
    while (p + 8 <= len) {
        const k = round(0n, buf.readBigUInt64LE(p));
        h ^= k;
        h = (rotl(h, 27n) * P1 + P4) & MASK;
        p += 8;
    }
    if (p + 4 <= len) {
        h ^= (BigInt(buf.readUInt32LE(p)) * P1) & MASK;
        h = (rotl(h, 23n) * P2 + P3) & MASK;
        p += 4;
    }
    while (p < len) {
        h ^= (BigInt(buf[p]) * P5) & MASK;
        h = (rotl(h, 11n) * P1) & MASK;
        p += 1;
    }
    h ^= h >> 33n;
    h = (h * P2) & MASK;
    h ^= h >> 29n;
    h = (h * P3) & MASK;
    h ^= h >> 32n;
    return h;
}

export function xxhash64Hex(data, seed = 0n) {
    const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
    return xxhash64(buf, typeof seed === 'bigint' ? seed : BigInt(seed)).toString(16).padStart(16, '0');
}
