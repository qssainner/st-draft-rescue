// Copyright (C) 2026 ST Draft Rescue contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

// Chromium's SQLite backend uses five-column rowid records. Walk candidate
// table leaves in the base file and each complete WAL transaction in order.
const skey = Uint8Array.of(48, ...Array.from(textKey, c => c.charCodeAt(0) + 1), 0);
const szInt = [0, 1, 2, 3, 4, 6, 8, 8, 0, 0];
class Sq extends Reader {
    v() {
        let n = 0;
        for (let i = 0; i < 8; i++) {
            let b = this.b();
            n = n * 128 + (b & 127);
            if (b < 128) return n
        }
        return n * 256 + this.b()
    }
}

function sqlRecord(page, off, usable, get) {
    const r = new Sq(page, off),
        size = r.v();
    r.v();
    const start = r.i,
        hlen = r.v();
    if (hlen < 6 || hlen > 30 || size <= hlen) return;
    const cols = [];
    while (r.i < start + hlen) cols.push(r.v());
    if (cols.length !== 5 || cols[0] !== 0 || !(cols[1] < 10) || !(cols[2] < 10) || cols[3] !== 12 +
        2 * skey.length || cols[4] < 12 || cols[4] % 2) return;
    r.take(szInt[cols[1]]);
    const comp = cols[2] === 9 ? 1 : cols[2] === 1 ? r.b() : cols[2] === 8 ? 0 : -1;
    if (comp < 0 || !same(r.take(skey.length), skey)) return;
    check(size <= LIMIT, 'SQLite 记录过大');
    const cursor = r.i - start,
        n = (cols[4] - 12) / 2;
    check(n + cursor === size);
    let local = size;
    if (size > usable - 35) {
        const min = Math.floor((usable - 12) * 32 / 255) - 23;
        local = min + (size - min) % (usable - 4);
        if (local > usable - 35) local = min;
    }
    const parts = [r.take(local - cursor)];
    let left = size - local,
        pg = page,
        p = start + local;
    const seen = new Set();
    while (left > 0) {
        let id = view(pg).getUint32(p);
        check(id > 1 && !seen.has(id));
        seen.add(id);
        pg = get(id);
        check(pg && pg.length >= usable);
        let k = Math.min(usable - 4, left);
        parts.push(pg.subarray(4, 4 + k));
        left -= k;
        p = 0;
    }
    let b = join(parts, n);
    if (comp === 2) b = unsnap(b);
    else if (comp === 1) {
        check(b.length > 5 && b[0] === 40 && b[1] === 181 && b[2] === 47 && b[3] === 253);
        const fl = b[4],
            bytes = [(fl & 32) ? 1 : 0, 2, 4, 8][fl >> 6];
        const j = 5 + ((fl & 32) ? 0 : 1) + [0, 1, 2, 4][fl & 3];
        let cap = bytes === 2 ? 256 : 0;
        for (let i = 0; i < bytes; i++) cap += b[j + i] * 256 ** i;
        check(bytes > 0 && cap <= LIMIT, 'Zstd 记录大小未知或超出限制');
        b = self.fzstd.decompress(b);
        check(b.length === cap)
    } else check(comp === 0);
    return b;
}

function* sqlValues(a, wal) {
    check(a.length >= 100 && utf8.decode(a.subarray(0, 15)) === 'SQLite format 3');
    const n = view(a).getUint16(16),
        ps = n === 1 ? 65536 : n,
        usable = ps - a[20];
    check(ps >= 512 && (ps & (ps - 1)) === 0);
    const pages = new Map(),
        get = id => pages.get(id) || a.subarray((id - 1) * ps, id * ps);

    function* leaf(id) {
        const pg = get(id);
        if (id === 1 || pg[0] !== 13 || pg.length !== ps) return;
        const v = view(pg),
            count = v.getUint16(3);
        if (8 + count * 2 > usable) return;
        for (let i = 0; i < count; i++) {
            const p = v.getUint16(8 + i * 2);
            if (p < 8 + count * 2 || p + 6 > usable) continue;
            try {
                const b = sqlRecord(pg, p, usable, get);
                if (b) yield b
            } catch (e) {
                issue('部分 SQLite 页无法还原')
            }
        }
    }
    for (let id = 2; id * ps <= a.length; id++) yield* leaf(id);
    if (!wal || wal.length < 32) return;
    const w = view(wal);
    check(w.getUint32(8) === ps);
    const changed = new Set();
    for (let p = 32; p + 24 + ps <= wal.length; p += 24 + ps) {
        if (w.getUint32(p + 8) !== w.getUint32(16) || w.getUint32(p + 12) !== w.getUint32(20))
            break;
        const id = w.getUint32(p);
        if (!id) break;
        pages.set(id, wal.subarray(p + 24, p + 24 + ps));
        changed.add(id);
        if (w.getUint32(p + 4)) {
            for (const i of changed) yield* leaf(i);
            changed.clear();
        }
    }
}
