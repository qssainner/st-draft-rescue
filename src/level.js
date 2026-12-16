// Copyright (C) 2026 ST Draft Rescue contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

const textKey = 'draft-records';
const lkey = Uint8Array.of(1, textKey.length, ...Array.from(textKey, c => [0, c.charCodeAt(0)])
    .flat());
const same = (a, b) => a.length === b.length && b.every((v, i) => v === a[i]);

function isTarget(k, tail = 0) {
    let n = k.length - tail;
    if (n < 4 + lkey.length || k[n - lkey.length - 1] !== 1) return false;
    return same(k.subarray(n - lkey.length, n), lkey);
}

function* batch(a) {
    const r = new Reader(a, 12);
    const n = r.dv.getUint32(8, true);
    for (let i = 0; i < n; i++) {
        const t = r.b();
        check(t === 0 || t === 1);
        const k = r.field();
        if (t === 1) {
            const v = r.field();
            if (isTarget(k)) yield v;
        }
    }
}

function* logValues(a) {
    const dv = view(a);
    let parts = [],
        size = 0,
        partial = false;
    for (let offset = 0; offset < a.length; offset += 32768) {
        const end = Math.min(a.length, offset + 32768);
        for (let p = offset; p + 7 <= end;) {
            let len = dv.getUint16(p + 4, true),
                tag = a[p + 6];
            p += 7;
            if (!tag && !len) break;
            if (p + len > end || tag < 1 || tag > 4) {
                issue('日志存在不完整的片段');
                partial = false;
                break
            }
            let part = a.subarray(p, p + len);
            p += len;
            if (tag === 1 || tag === 2) {
                size = 0;
                parts = [];
                partial = true
            }
            if (!partial) continue;
            parts.push(part);
            size += part.length;
            if (tag === 1 || tag === 4) {
                try {
                    yield* batch(parts.length === 1 ? parts[0] : join(parts, size))
                } catch {
                    issue('日志中有无法读取的批次')
                }
                partial = false;
                parts = [];
                size = 0;
            }
        }
    }
    if (partial) issue('日志末尾不完整');
}

function unpackBlock(a, ptr) {
    const r = new Reader(ptr),
        off = r.v(),
        n = r.v(),
        type = a[off + n];
    check(off + n + 5 <= a.length);
    const b = a.subarray(off, off + n);
    if (type === 0) return b;
    if (type === 1) return unsnap(b);
    throw Error('未知的 LevelDB 压缩方式');
}

function* entries(a) {
    const r = new Reader(a),
        n = r.dv.getUint32(a.length - 4, true),
        end = a.length - 4 - 4 * n;
    check(end >= 0);
    let prev = new Uint8Array();
    while (r.i < end) {
        const shared = r.v(),
            extra = r.v(),
            len = r.v();
        check(shared <= prev.length && extra + shared <= LIMIT);
        const key = shared ? join([prev.subarray(0, shared), r.take(extra)], shared + extra) : r
            .take(extra);
        const val = r.take(len);
        check(r.i <= end);
        prev = key;
        yield [key, val];
    }
}

function* tableValues(a) {
    check(a.length >= 48 && same(a.subarray(-8), [87, 251, 128, 139, 36, 117, 71, 219]),
        '表尾错误或副本不完整');
    const r = new Reader(a, a.length - 48);
    r.v();
    r.v();
    const idx = unpackBlock(a, a.subarray(r.i));
    for (const [, ptr] of entries(idx)) {
        try {
            for (const [key, v] of entries(unpackBlock(a, ptr))) {
                if (isTarget(key, 8) && key[key.length - 8] === 1) yield v;
            }
        } catch {
            issue('有表数据块无法读取')
        }
    }
}

function* levels(a, kind) {
    for (const v of (kind === 'log' ? logValues(a) : tableValues(a))) {
        if (!v.length) continue;
        const r = new Reader(v);
        try {
            r.v()
        } catch {
            issue('有草稿记录的版本号不完整');
            continue
        }
        const b = v.subarray(r.i);
        if (b[0] === 255 && b[1] === 17 && b[2] === 1) {
            stats.links++;
            continue;
        }
        if (b[0] === 255) yield b;
        else issue('有草稿记录的格式无法识别');
    }
}
