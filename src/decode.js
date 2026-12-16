// Copyright (C) 2026 ST Draft Rescue contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';
const LIMIT = 256 * 1024 * 1024;
const check = (ok, why = "格式不符或文件不完整") => {
    if (!ok) throw Error(why);
};

function view(a) {
    return new DataView(a.buffer, a.byteOffset, a.byteLength)
}

function join(parts, n) {
    const b = new Uint8Array(n);
    let p = 0;
    for (const piece of parts) {
        b.set(piece, p);
        p += piece.length
    }
    check(p === n);
    return b;
}
class Reader {
    constructor(a, off = 0) {
        this.a = a;
        this.i = off;
        this.dv = view(a)
    }
    take(n) {
        let i = this.i;
        check(n >= 0 && n <= this.a.length - i);
        this.i += n;
        return this.a.subarray(i, i + n)
    }
    b() {
        const v = this.a[this.i++];
        check(v !== undefined);
        return v
    }
    v() {
        let n = 0,
            m = 1;
        for (let k = 0; k < 8; k++) {
            const b = this.b();
            n += (b & 127) * m;
            if (b < 128) {
                check(Number.isSafeInteger(n));
                return n
            }
            m *= 128;
        }
        throw Error('不支持的变长整数');
    }
    field() {
        return this.take(this.v())
    }
    double() {
        let n = this.dv.getFloat64(this.i, true);
        this.i += 8;
        return n
    }
}
// Raw Snappy is used by LevelDB blocks and by Chrome's FF 11 02 value envelope.
function unsnap(a) {
    let r = new Reader(a),
        n = r.v();
    check(n <= LIMIT, '解压后超过 256 MiB');
    const out = new Uint8Array(n);
    let i = 0;
    while (i < n) {
        let b = r.b(),
            t = b & 3,
            len = b >> 2;
        if (!t) {
            if (len >= 60) {
                let k = len - 59;
                len = 0;
                for (let j = 0; j < k; j++) len += r.b() * 256 ** j
            }
            len++;
            check(len <= n - i);
            out.set(r.take(len), i);
            i += len;
            continue;
        }
        let off;
        if (t === 1) {
            len = 4 + ((b >> 2) & 7);
            off = ((b & 224) << 3) + r.b()
        } else {
            len++;
            off = r.b() + 256 * r.b();
            if (t === 3) off += 65536 * r.b() + 16777216 * r.b()
        }
        check(off > 0 && off <= i && len <= n - i);
        for (let j = 0; j < len; j++, i++) out[i] = out[i - off];
    }
    check(r.i === a.length);
    return out
}
const utf8 = new TextDecoder('utf-8', {
    ignoreBOM: true,
    fatal: true
});

function units(a, two) {
    // Preserve every Latin-1 code unit (web TextDecoder('latin1') uses Windows-1252).
    if (two) check(!(a.length % 2));
    const chunks = [],
        u = new Uint16Array(8192);
    for (let i = 0; i < a.length;) {
        let n = 0;
        while (n < u.length && i < a.length) u[n++] = two ? a[i++] + 256 * a[i++] : a[i++];
        chunks.push(String.fromCharCode.apply(null, u.subarray(0, n)));
    }
    return chunks.join('');
}
class V8 extends Reader {
    parse() {
        this.refs = [];
        check(this.b() === 255);
        let v = this.v();
        if (v >= 16) {
            if (v >= 21 && this.a[this.i] === 254) this.take(13);
            check(this.b() === 255);
            v = this.v()
        }
        this.version = v;
        const out = this.read(0);
        return out;
    }
    reg(x) {
        check(this.refs.length < 3000000, '对象过多');
        this.refs.push(x);
        return x
    }
    peek() {
        while (this.a[this.i] === 0) this.i++;
        return this.a[this.i]
    }
    props(o, end, d) {
        let n = 0;
        while (this.peek() !== end) {
            const key = this.read(d + 1);
            check(typeof key === 'string' || typeof key === 'number');
            if (Array.isArray(o)) check(key !== 'length' && (!/^\d+$/.test(key) || Number(key) <
                o.length));
            const val = this.read(d + 1);
            if (Array.isArray(o) && typeof key === 'string' && !/^\d+$/.test(key)) {
                Object.defineProperty(o, key, {
                    value: val,
                    enumerable: true,
                    writable: true,
                    configurable: true
                })
            } else o[key] = val;
            n++
        }
        this.b();
        check(this.v() === n);
        return o
    }
    read(d) {
        check(d < 400, '嵌套过深');
        this.peek();
        const code = this.b(),
            tag = String.fromCharCode(code);
        switch (tag) {
            case '?':
                this.v();
                return this.read(d + 1);
            case '-':
            case '_':
                return undefined;
            case '0':
                return null;
            case 'T':
                return true;
            case 'F':
                return false;
            case 'I': {
                const n = this.v();
                return (n >>> 1) ^ -(n & 1)
            }
            case 'U':
                return this.v();
            case 'N':
                return this.double();
            case 'S':
                return utf8.decode(this.field());
            case '"':
                return units(this.field(), false);
            case 'c':
                return units(this.field(), true);
            case '^': {
                const id = this.v() - (this.refBase || 0);
                check(id >= 0 && id < this.refs.length, '该快照引用了其他记录');
                return this.refs[id]
            }
            case 'o':
                return this.props(this.reg(Object.create(null)), 123, d);
            case 'a':
            case 'A': {
                const n = this.v();
                check(n <= 3000000);
                const a = this.reg(new Array(n));
                if (tag === 'A')
                    for (let j = 0; j < n; j++) a[j] = this.read(d + 1);
                this.props(a, tag === 'a' ? 64 : 36, d);
                check(this.v() === n);
                return a;
            }
            case 'D':
                return this.reg(new Date(this.double()));
            case 'n':
                return this.reg(this.double());
            case 'x':
            case 'y':
                return this.reg(tag === 'y');
            case 's':
                return this.reg(this.read(d + 1));
            case 'R': {
                this.read(d + 1);
                this.v();
                return this.reg({})
            }
            case ';':
            case "'": {
                let end = tag === ';' ? 58 : 44,
                    n = 0;
                const obj = this.reg({});
                while (this.peek() !== end) {
                    this.read(d + 1);
                    n++
                }
                this.b();
                check(this.v() === n);
                return obj;
            }
            default:
                throw Error('暂不支持的 V8 数据类型 ' + code);
        }
    }
}

function unwrap(a) {
    if (a[0] === 255 && a[1] === 17 && a[2] === 2) a = unsnap(a.subarray(3));
    return new V8(a).parse();
}
