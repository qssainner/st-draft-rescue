// Copyright (C) 2026 ST Draft Rescue contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

// File-backed input for the IndexedDB blob store. Workers support synchronous
// reads, so the V8 walker can skip a large string without creating it.
const PAGE = 1024 * 1024,
    HIST = 65536;
class Cursor extends Reader {
    constructor(size) {
        super(new Uint8Array());
        this.size = size;
        this.start = 0;
        this.end = 0;
    }
    checkPos(n) {
        check(n >= 0 && this.i + n <= this.size, '文件不完整，已保留此前读到的完整记录')
    }
    ready() {
        if (this.i >= this.end) {
            this.checkPos(1);
            do {
                this.fill()
            } while (this.i >= this.end)
        }
    }
    current() {
        if (this.i >= this.end) this.ready();
        return this.a[this.i - this.start]
    }
    b() {
        const n = this.current();
        this.i++;
        return n
    }
    skip(n) {
        this.checkPos(n);
        this.i += n
    }
    copy(out, p, n) {
        this.checkPos(n);
        while (n > 0) {
            this.ready();
            const k = Math.min(n, this.end - this.i),
                s = this.i - this.start;
            out.set(this.a.subarray(s, s + k), p);
            p += k;
            this.i += k;
            n -= k;
        }
    }
    take(n) {
        this.checkPos(n);
        if (!n) return new Uint8Array();
        this.ready();
        if (this.i + n <= this.end) {
            const j = this.i - this.start;
            this.i += n;
            return this.a.subarray(j, j + n)
        }
        check(n <= 128 * PAGE, '选中版本里有一个字段超过 128 MiB，已停止展开；其他版本仍可查看。');
        const out = new Uint8Array(n);
        this.copy(out, 0, n);
        return out;
    }
    double() {
        return view(this.take(8)).getFloat64(0, true)
    }
}
class Disk extends Cursor {
    constructor(file, progress) {
        super(file.size);
        this.file = file;
        this.notify = progress;
        this.io = new FileReaderSync()
    }
    fill() {
        this.start = this.i;
        this.a = new Uint8Array(this.io.readAsArrayBuffer(this.file.slice(this.i, this.i +
            PAGE)));
        this.end = this.i + this.a.length;
        check(this.end > this.i, '无法读取文件下一段');
        if (this.notify) this.notify(this.end, this.size);
    }
}
// Chrome writes raw Snappy with block-local backreferences <= 65,535 bytes.
// Keep one page, the end of the previous page and any unfinished command.
class Snapped extends Cursor {
    constructor(src) {
        src.i = 3;
        super(src.v());
        this.src = src;
        this.window = new Uint8Array(HIST + PAGE);
        this.left = 0;
        this.off = 0;
        check(this.size > 0 && this.size <= 4294967295, 'Snappy 长度标记异常')
    }
    fill() {
        const a = this.window,
            r = this.src;
        if (this.end) a.copyWithin(0, PAGE, PAGE + HIST);
        this.start = this.end;
        this.end = Math.min(this.start + PAGE, this.size);
        const to = HIST + this.end - this.start;
        let i = HIST;
        while (i < to) {
            if (!this.left) {
                let b = r.b(),
                    t = b & 3,
                    len = b >> 2,
                    off = 0;
                if (!t) {
                    if (len >= 60) {
                        let k = len - 59;
                        len = 0;
                        for (let j = 0; j < k; j++) len += r.b() * 256 ** j
                    }
                    len++;
                } else {
                    if (t === 1) {
                        len = 4 + ((b >> 2) & 7);
                        off = ((b & 224) << 3) + r.b()
                    } else {
                        len++;
                        off = r.b() + 256 * r.b();
                        if (t === 3) off += 65536 * r.b() + 16777216 * r.b()
                    }
                    check(off > 0 && off <= this.start + i - HIST, '压缩数据中的回溯位置无效');
                    check(off <= HIST, '这份压缩记录使用了超长回溯距离');
                }
                this.left = len;
                this.off = off;
            }
            const n = Math.min(to - i, this.left),
                off = this.off;
            if (!off) {
                r.copy(a, i, n);
                i += n
            } else if (off >= n) {
                a.copyWithin(i, i - off, i - off + n);
                i += n
            } else {
                for (let e = i + n; i < e; i++) a[i] = a[i - off]
            }
            this.left -= n;
        }
        if (this.end === this.size) check(this.left === 0, 'Snappy 长度与实际数据不符');
        this.a = a.subarray(HIST, to);
    }
}
const metaKeys = new Set(['draftKey', 'ownerLabel', 'label', 'characterAvatar', 'messageCount',
    'updatedAt', 'chatHash', 'draftStatus', 'lastPreview'
]);
class DraftReader extends V8 {
    constructor(file, compressed, progress) {
        super(new Uint8Array());
        const input = new Disk(file, progress);
        this.r = compressed ? new Snapped(input) : input;
        this.objects = 0;
    }
    b() {
        return this.r.b()
    }
    take(n) {
        return this.r.take(n)
    }
    double() {
        return this.r.double()
    }
    peek() {
        while (this.r.current() === 0) this.r.skip(1);
        return this.r.current()
    }
    header() {
        check(this.b() === 255);
        let v = this.v();
        if (v >= 16) {
            if (v >= 21 && this.r.current() === 254) this.r.skip(13);
            check(this.b() === 255, '未识别到 V8 文件头');
            v = this.v()
        }
        this.version = v;
    }
    string(tag, mode) {
        const r = this.r,
            n = this.v(),
            two = tag === 99;
        if (!mode) {
            r.skip(n);
            return
        }
        const size = two ? 2 : 1;
        if (two) check(n % 2 === 0);
        const max = mode === 'mes' ? 480 : 8192;
        if (tag === 83 && mode === 'mes' && filter && !this.snap.hit) {
            const dec = new TextDecoder('utf-8', {
                fatal: true,
                ignoreBOM: true
            });
            let s = '',
                carry = '',
                left = n;
            while (left) {
                const k = Math.min(left, 65536);
                left -= k;
                const t = dec.decode(r.take(k), {
                    stream: left > 0
                });
                if (s.length <= max) s += t.slice(0, max + 1 - s.length);
                const buf = carry + t.toLowerCase();
                if (buf.includes(filter)) {
                    this.snap.hit = true;
                    r.skip(left);
                    break
                }
                carry = buf.slice(-filter.length);
            }
            return s.length > max ? s.slice(0, max) + '…' : s;
        }
        if (mode === 'mes' && filter && !this.snap.hit) {
            let s = '',
                left = n,
                carry = '';
            while (left) {
                const k = Math.min(left, 65536),
                    t = units(r.take(k), two);
                left -= k;
                if (s.length <= max) s += t.slice(0, max + 1 - s.length);
                const buf = carry + t.toLowerCase();
                if (buf.includes(filter)) {
                    this.snap.hit = true;
                    r.skip(left);
                    break
                }
                carry = buf.slice(-filter.length);
            }
            return s.length > max ? s.slice(0, max) + '…' : s;
        }
        const k = Math.min(n, (max + 1) * size);
        let s;
        if (tag === 83) s = new TextDecoder('utf-8', {
            ignoreBOM: true
        }).decode(r.take(k), {
            stream: k < n
        });
        else s = units(r.take(k), two);
        r.skip(n - k);
        return s.length > max || k < n ? s.slice(0, max) + '…' : s;
    }
    // Only remember the counts, metadata and three short tail excerpts.
    // Object numbers are global to the V8 value, even for skipped subtrees.
    walk(mode = '', depth = 0, label = '', index = 0) {
        check(depth < 450, '嵌套过深');
        const r = this.r,
            t = this.peek(),
            begin = r.i,
            base = this.objects;
        this.b();
        if (t === 34 || t === 83 || t === 99) return this.string(t, mode);
        if (t === 73) {
            let n = this.v();
            return (n >>> 1) ^ -(n & 1)
        }
        if (t === 85) return this.v();
        if (t === 78) return r.double();
        if (t === 48 || t === 45 || t === 95 || t === 84 || t === 70) return;
        if (t === 94) {
            this.v();
            return
        }
        if (t === 63) {
            this.v();
            return this.walk(mode, depth + 1, label, index)
        }
        if (t === 90 || t === 122) {
            if (t === 122) this.objects++;
            r.skip(Math.floor(this.v() / 2));
            return
        }
        this.objects++;
        if (t === 68 || t === 110) return r.double();
        if (t === 120 || t === 121) return;
        if (t === 115) return this.walk(mode, depth + 1, label, index);
        if (t === 82) {
            this.walk('', depth + 1);
            this.v();
            return
        }
        if (t === 59 || t === 39) {
            const end = t === 59 ? 58 : 44;
            let count = 0;
            while (this.peek() !== end) {
                this.walk('', depth + 1);
                count++
            }
            this.b();
            check(this.v() === count);
            return
        }
        if (t === 66 || t === 67 || t === 126) {
            const n = this.v();
            if (t === 126) this.v();
            r.skip(n);
            if (r.i < r.size && r.current() === 86) {
                this.b();
                this.v();
                this.v();
                this.v();
                if (this.version >= 14) this.v();
                this.objects++
            }
            return
        }
        if (t !== 111 && t !== 97 && t !== 65) throw Error('暂不支持的 V8 类型 ' + t + '（偏移 ' + begin +
            '）');
        const array = t !== 111,
            dense = t === 65,
            end = !array ? 123 : dense ? 36 : 64;
        const len = array ? this.v() : 0;
        check(len < 100000000);
        let obj;
        if (mode === 'record' && !array) {
            this.snap = obj = {
                meta: Object.create(null),
                hit: false,
                tail: [],
                n: 0,
                seen: 0,
                begin,
                base
            };
        }
        if (mode === 'message' && !array) obj = {
            name: '',
            mes: '',
            floor: index
        };
        if (mode === 'chats' && array) this.snap.n = len;
        const child = k => {
            let sub = '',
                keep = '',
                nextLabel = label;
            if (mode === 'root' && typeof k === 'string' && /^(character|group):/.test(k)) {
                sub = 'list';
                nextLabel = k;
                this.foundKey = true;
            } else if (mode === 'list' && array) {
                sub = 'record'
            } else if (mode === 'record' && obj) {
                if (k === 'chatData') sub = 'chats';
                else if (metaKeys.has(k)) {
                    sub = 'value';
                    keep = k
                }
            } else if (mode === 'chats' && array && Number.isInteger(+k) && +k < len) {
                if (+k >= len - 3 || (filter && !this.snap.hit)) sub = 'message';
            } else if (mode === 'message' && obj && (k === 'mes' || k === 'name')) {
                sub = k === 'mes' ? 'mes' : 'value';
                keep = k;
            }
            const val = this.walk(sub, depth + 1, nextLabel, k);
            if (keep && mode === 'record') obj.meta[keep] = val;
            if (keep && mode === 'message') obj[keep] = typeof val === 'string' ? val : '';
            if (mode === 'chats' && array && +k < len) {
                this.snap.seen++;
                if (+k >= len - 3 && val) this.snap.tail.push(val);
            }
        };
        if (dense)
            for (let j = 0; j < len; j++) child(j);
        let props = 0;
        while (this.peek() !== end) {
            const k = this.walk(mode ? 'key' : '', depth + 1);
            child(k);
            props++;
        }
        this.b();
        check(this.v() === props, 'V8 属性计数不一致');
        if (array) check(this.v() === len, 'V8 数组长度不一致');
        if (mode === 'record' && obj) {
            const s = obj;
            if (s.n && s.seen && s.meta.draftKey === label) {
                s.end = r.i;
                s.version = this.version;
                this.emit(s, label, index);
                this.yields++;
            }
            this.snap = null;
        }
        return obj
    }
    scan(emit) {
        this.emit = emit;
        this.yields = 0;
        this.foundKey = false;
        this.header();
        if (this.peek() !== 111) return;
        this.walk('root');
    }
    selected(loc) {
        this.r.skip(loc.begin);
        this.refs = [];
        this.refBase = loc.base;
        this.version = loc.version;
        const obj = this.read(0);
        check(this.r.i === loc.end, '该记录的长度与索引不一致');
        return obj;
    }
}
