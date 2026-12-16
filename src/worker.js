// Copyright (C) 2026 ST Draft Rescue contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

let stats, files, refs, duplicates, lookup, issues, rows, filter;
const paths = new WeakMap();
const fullpath = f => paths.get(f) || f.webkitRelativePath || f.name;
const msg = (type, obj = {}) => postMessage({
    type,
    ...obj
});

function issue(k) {
    issues.set(k, (issues.get(k) || 0) + 1)
}
const guess = f => {
    const path = fullpath(f),
        n = f.name;
    if (/^\d+\.log$/i.test(n)) return 'log';
    if (/^\d+\.(?:ldb|sst)$/i.test(n)) return 'table';
    if (/\.indexeddb\.blob\//i.test(path) && /^[a-f\d]+$/i.test(n)) return 'blob';
    if (/^[a-z2-7]{52}$/i.test(n) || /\.sqlite$/i.test(n)) return 'sqlite';
    if (/\.jsonl$/i.test(n)) return 'jsonl';
    return '';
};
async function bytes(f) {
    check(f.size <= LIMIT, '单个文件超过 256 MiB，已跳过');
    return new Uint8Array(await f.arrayBuffer())
}

function jsonl(a, file) {
    const lines = utf8.decode(a).replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => l.trim());
    check(lines.length > 1);
    const h = JSON.parse(lines[0]);
    check(h && typeof h === 'object' && ('chat_metadata' in h || 'user_name' in h ||
        'character_name' in h));
    const chatData = lines.slice(1).map(l => JSON.parse(l));
    const label = file.name.replace(/\.jsonl$/i, '');
    const ownerLabel = chatData.find(m => m && !m.is_user && !m.is_system && m.name)?.name || label;
    return {
        import: [{
            ownerLabel,
            label,
            chatData,
            chatMetadata: h.chat_metadata,
            header: h,
            updatedAt: file.lastModified,
            draftStatus: 'jsonl'
        }]
    };
}
async function* each(i, only = -1) {
    const f = files[i],
        kind = guess(f);
    if (!kind || !f.size) return;
    if (kind === 'jsonl') {
        yield [0, jsonl(await bytes(f), f)];
        return
    }
    const a = await bytes(f);
    const wal = kind === 'sqlite' && lookup.get(fullpath(f) + '-wal');
    let j = 0;
    for (const b of kind === 'sqlite' ? sqlValues(a, wal ? await bytes(wal) : null) : levels(a,
            kind)) {
        let n = j++;
        if (only >= 0 && only !== n) continue;
        try {
            yield [n, unwrap(b)]
        } catch (e) {
            issue(e.message || '有记录无法识别')
        }
        if (only >= 0) return;
    }
}
const capText = (s, n = 140) => typeof s === 'string' ? s.slice(0, n) : '';
const typeName = {
    log: '写入日志',
    table: '数据表',
    blob: '大文件',
    sqlite: 'SQLite',
    jsonl: '聊天文件'
};

function indexRecord(r, key, ix, fi, version, loc = null) {
    if (!loc && (!r || !Array.isArray(r.chatData) || r.chatData.length === 0)) return false;
    const c = loc ? loc.tail : r.chatData;
    const count = loc ? loc.n : c.length;
    if (!loc && !c.some(m => m && typeof m.mes === 'string')) return false;
    let label = capText(r.label || r.draftKey || key, 240),
        name = capText(r.ownerLabel || r.characterAvatar || label.split(' · ')[0]);
    if (filter && !loc?.hit && ![name, label, key, r.characterAvatar].some(s => String(s || '')
            .toLowerCase().includes(filter)) &&
        !c.some(m => typeof m?.mes === 'string' && m.mes.toLowerCase().includes(filter)))
    return true;
    const when = Number(r.updatedAt) || 0,
        status = r.draftStatus === 'archived' ? '已归档' : (r.draftStatus === 'jsonl' ? 'JSONL' :
            '未同步');
    const identity = JSON.stringify([key, name, label, when, count, r.chatHash, status, capText(c[c
        .length - 1]?.mes)]);
    if (duplicates.has(identity)) return true;
    duplicates.add(identity);
    const id = refs.push({
        fi,
        version,
        key,
        ix,
        loc
    }) - 1;
    rows.push({
        id,
        name,
        label,
        when,
        status,
        count,
        kind: typeName[guess(files[fi])]
    });
    return true;
}

function meter(k, n, phase) {
    let last = -Infinity;
    return (p, size) => {
        if (performance.now() - last < 140 && p !== size) return;
        last = performance.now();
        msg('progress', {
            k,
            n,
            phase,
            p,
            size,
            found: rows.length
        });
    };
}
async function scanBlob(i, k, n) {
    const f = files[i],
        mb = (f.size / PAGE).toFixed(1),
        big = f.size > LIMIT;
    const hdr = new Uint8Array(await f.slice(0, 8).arrayBuffer());
    if (big) stats.large++;
    if (hdr[0] !== 255 || hdr[1] < 9 || hdr[1] > 40) {
        if (big) stats.notes.push(mb + ' MiB · 非 Chrome 序列化记录');
        return
    }
    stats.blobs++;
    const compressed = hdr[1] === 17 && hdr[2] === 2;
    const mode = compressed ? 'Snappy 压缩' : '未压缩';
    let dec;
    try {
        if (typeof FileReaderSync === 'undefined') throw Error(
            '浏览器不支持分段读取，请用桌面 Chrome 直接打开此 HTML');
        dec = new DraftReader(f, compressed, meter(k, n, '扫描'));
        const expanded = dec.r.size;
        const report = big || expanded > LIMIT;
        if (expanded > LIMIT && !big) stats.large++;
        dec.scan((s, key, ix) => {
            s.compressed = compressed;
            if (indexRecord(s.meta, key, ix, i, 0, s)) stats.records++;
        });
        if (report || dec.yields) {
            stats.notes.push(mb + ' MiB · ' + mode + (compressed ? ' → ' + (expanded / PAGE)
                    .toFixed(1) + ' MiB' : '') + ' · ' +
                (dec.yields ? '读到 ' + dec.yields + ' 份草稿' : dec.foundKey ? '有聊天键，未识别到完整快照' :
                    '没有发现咕咕草稿结构'));
        }
        if (report) stats.finished++;
    } catch (e) {
        if (big || dec?.foundKey || dec?.r.size > LIMIT) {
            const why = e.name === 'NotReadableError' ? '文件不可读' : capText(e.message || '未知错误',
                110);
            stats.notes.push(mb + ' MiB · ' + mode + ' · 中断于 ' + ((dec?.r.i || 0) / PAGE)
                .toFixed(1) + ' MiB · 已读取 ' + (dec?.yields || 0) + ' 份 · ' + why);
            issue('有文件未能完整解析，详情见下方诊断');
        } else stats.unrecognized++;
    }
}
async function scan(data) {
    files = data.files;
    files.forEach((f, i) => paths.set(f, data.paths[i]));
    lookup = new Map(files.map(f => [fullpath(f), f]));
    filter = data.filter.trim().toLowerCase();
    stats = {
        links: 0,
        blobs: 0,
        records: 0,
        all: 0,
        large: 0,
        finished: 0,
        unrecognized: 0,
        notes: []
    };
    issues = new Map();
    duplicates = new Set();
    rows = [];
    refs = [];
    const ids = files.map((f, i) => i).filter(i => guess(files[i]));
    stats.all = ids.length;
    for (let k = 0; k < ids.length; k++) {
        let i = ids[k],
            f = files[i],
            kind = guess(f);
        if (k % 8 === 0 || f.size > 1048576) msg('progress', {
            k,
            n: ids.length,
            found: rows.length
        });
        try {
            if (kind === 'blob') {
                await scanBlob(i, k, ids.length);
                continue
            }
            for await (const [v, db] of each(i)) {
                if (!db || typeof db !== 'object') continue;
                for (const key of Object.keys(db)) {
                    if (!Array.isArray(db[key]) || !(kind === 'jsonl' || /^(character|group):/
                            .test(key))) continue;
                    for (let ix = 0; ix < db[key].length; ix++) {
                        if (indexRecord(db[key][ix], key, ix, i, v)) stats.records++;
                    }
                }
            }
        } catch (e) {
            const problem = kind === 'jsonl' ? '不完整或非 ST 格式的 JSONL' : (e.name ===
                'NotReadableError' ? '文件不可读，请确认是副本' : e.message);
            issue(capText(problem, 80) || '文件读取失败');
        }
    }
    if (stats.links && !stats.blobs) issue(
    '发现外部记录引用，但没有读到匹配的大文件。请检查同址的 .indexeddb.blob 是否一并复制');
    msg('done', {
        rows,
        stats,
        issues: [...issues]
    });
}
async function select(data) {
    const {
        id,
        type
    } = data, ref = refs[id];
    check(ref, '请重新选择版本');
    const {
        fi,
        version,
        key,
        ix,
        loc
    } = ref;
    if (loc) {
        if (type === 'preview') {
            msg('preview', {
                id,
                path: fullpath(files[fi]),
                last: loc.tail
            });
            return
        }
        const dec = new DraftReader(files[fi], loc.compressed, meter(0, 1, '导出'));
        const r = dec.selected(loc);
        check(r?.draftKey === key && r.chatData?.length === rows[id].count && r.updatedAt ===
            loc.meta.updatedAt, '文件有变化，请重新扫描');
        return output(r, fi, id)
    }
    for await (const [, db] of each(fi, version)) {
        const r = db?.[key]?.[ix],
            c = r?.chatData;
        check(Array.isArray(c) && c.length === rows[id].count, '副本已更改，请重新查找');
        if (type === 'preview') {
            const from = Math.max(0, c.length - 3);
            msg('preview', {
                id,
                path: fullpath(files[fi]),
                last: c.slice(from).map((m, j) => ({
                    floor: from + j,
                    name: capText(m?.name, 52),
                    mes: capText(m?.mes, 480) + (m?.mes?.length > 480 ?
                        '…' : '')
                }))
            });
        } else if (type === 'save') output(r, fi, id);
        return
    }
    throw Error('无法再次读取该记录，请确认副本未被移动。')
}

function output(r, fi, id) {
    const c = r.chatData;
    check(!c.includes(undefined) && c.every(m => m && typeof m === 'object' && typeof m.mes ===
        'string'), '这份记录有残缺，请换一个版本');
    // SillyTavern reads the first line as a header, not a message.
    const h = guess(files[fi]) === 'jsonl' ? r.header : {
        chat_metadata: r.chatMetadata ?? {},
        user_name: 'unused',
        character_name: 'unused',
    };
    const chunks = [JSON.stringify(h)];
    for (const m of c) chunks.push('\n', JSON.stringify(m));
    const blob = new Blob(chunks, {
        type: 'application/x-ndjson'
    });
    msg('save', {
        id,
        blob
    });
}
self.onmessage = async ({
    data
}) => {
    try {
        if (data.type === 'scan') await scan(data);
        else await select(data)
    } catch (e) {
        msg('error', {
            message: capText(e.message || '无法完成读取', 180)
        })
    }
};
