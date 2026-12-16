// Copyright (C) 2026 ST Draft Rescue contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';
const $ = id => document.getElementById(id);
const node = (tag, str, cl = '') => {
    const v = document.createElement(tag);
    v.textContent = str;
    v.className = cl;
    return v
};
const url = URL.createObjectURL(new Blob([$('worker').textContent], {
    type: 'text/javascript'
}));
let reader, files = [],
    rows = [],
    allRows = [],
    shown = 0,
    current = null;
const say = t => $('status').textContent = t;

function action(label, fn, cl = '') {
    const b = node('button', label, cl);
    b.onclick = fn;
    return b
}

function more() {
    const prev = shown;
    shown = Math.min(shown + 24, rows.length);
    for (const r of rows.slice(prev, shown)) {
        const root = node('article', '', 'entry'),
            line = node('div', '', 'row'),
            name = node('div', '', 'name');
        name.append(node('strong', r.name || '未命名聊天'), node('div', r.label, 'label'));
        const date = r.when ? new Date(r.when).toLocaleString('zh-CN', {
            hour12: false
        }) : '时间未知';
        const badges = node('div', '', 'badges');
        badges.append(node('span', date), node('span', r.status), node('span', r.kind));
        name.append(badges);
        const count = node('div', '', 'count');
        count.append(node('div', '第 ' + (r.count - 1) + ' 层'), node('div', r.count + ' 条消息',
            'minor'));
        const preview = node('div', '', 'excerpt');
        preview.hidden = true;
        const run = (type, btn) => {
            if (current) return;
            current = {
                r,
                preview,
                btn,
                label: btn.textContent
            };
            btn.disabled = true;
            btn.textContent = '读取中…';
            reader.postMessage({
                type,
                id: r.id
            })
        };
        const pre = action('看末尾', () => {
            if (!preview.hidden) {
                preview.hidden = true;
                pre.textContent = '看末尾'
            } else if (preview.firstChild) {
                preview.hidden = false;
                pre.textContent = '收起'
            } else run('preview', pre)
        });
        const save = action('另存 JSONL', () => run('save', save), 'primary');
        line.append(name, count, pre, save);
        root.append(line, preview);
        $('list').append(root);
    }
    $('next').hidden = shown === rows.length;
}

function render() {
    const query = $('narrow').value.trim().toLowerCase();
    rows = query ? allRows.filter(r => (r.name + ' ' + r.label).toLowerCase().includes(query)) :
        allRows.slice();
    $('found').textContent = query ? '匹配 ' + rows.length + ' / ' + allRows.length + ' 个版本' :
        '可查看的版本 · ' + rows.length;
    rows.sort((a, b) => $('order').value === 'time' ? b.when - a.when : b.count - a.count || b
        .when - a.when);
    $('list').replaceChildren();
    shown = 0;
    more()
}

function finish() {
    if (current) {
        current.btn.textContent = current.label;
        current.btn.disabled = false;
        current = null
    }
    $('progress').hidden = true;
    $('again').disabled = false
}

function receive({
    data: d
}) {
    if (d.type === 'progress') {
        $('progress').hidden = false;
        if (d.size) {
            $('progress').max = d.size;
            $('progress').value = d.p;
            const mib = x => (x / 1048576).toFixed(1);
            say(d.phase === '导出' ? '正在单独读取选中的版本…' : '扫描第 ' + (d.k + 1) + ' / ' + d.n + ' 个文件 · ' +
                mib(d.p) + ' / ' + mib(d.size) + ' MiB，已找到 ' + d.found + ' 个版本');
            return
        }
        $('progress').max = d.n;
        $('progress').value = d.k;
        say('正在读取第 ' + (d.k + 1) + ' / ' + d.n + ' 个文件，已找到 ' + d.found + ' 个版本');
        return
    }
    const job = current;
    finish();
    if (d.type === 'done') {
        allRows = d.rows;
        const n = allRows.length,
            s = d.stats;
        say(n ? '找到 ' + n + ' 个匹配版本。请核对角色、楼层和末尾消息。' : s.records ? '已读到草稿，但没有匹配上关键词。请留空重新扫描。' : d
            .issues.length ? '未找到可用版本，部分文件没有读完。请查看读取诊断。' : '此次未识别到完整草稿。请展开读取诊断。');
        $('diag').hidden = false;
        $('diag').open = !n || d.issues.length > 0;
        $('report').textContent = ['候选文件 ' + s.all + ' 个 · 识别到 ' + s.blobs + ' 个序列化文件 · 草稿外部引用 ' + s
            .links + ' 条',
            '大文件完成解析 ' + s.finished + ' / ' + s.large + ' 个 · 读到草稿 ' + s.records + ' 份（含重复）',
            ...s.notes, s.unrecognized ? '另有 ' + s.unrecognized + ' 个小文件未能识别。' : ''
        ].filter(Boolean).join('\n');
        $('notice').textContent = d.issues.slice(0, 5).map(([t, k]) => t + (k > 1 ? '（' + k +
            ' 处）' : '')).join('\n');
        $('results').hidden = !n;
        render();
    } else if (d.type === 'error') {
        $('notice').textContent = d.message;
        say('读取未完成。')
    } else if (job && job.r.id === d.id) {
        if (d.type === 'preview') {
            const el = job.preview;
            el.hidden = false;
            job.btn.textContent = '收起';
            for (const m of d.last) el.append(node('strong', '#' + m.floor + '  ' + m.name), node(
                'p', m.mes));
            el.append(node('small', '来源：' + d.path))
        } else if (d.type === 'save') {
            const r = job.r;
            const name = (r.name || '聊天草稿').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 44);
            const a = node('a', '');
            a.href = URL.createObjectURL(d.blob);
            a.download = name + '-第' + (r.count - 1) + '层-' + r.when + '-' + d.id + '.jsonl';
            document.body.append(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(a.href), 60000);
            job.btn.textContent = '再次另存';
            say('已请求下载 ' + a.download + '，请在下载目录核对。')
        }
    }
}

function clear() {
    if (reader) reader.terminate();
    finish();
    rows = [];
    allRows = [];
    shown = 0;
    $('diag').hidden = true;
    $('report').textContent = '';
    $('narrow').value = '';
    $('results').hidden = true;
    $('list').replaceChildren();
    say('');
    $('notice').textContent = '';
}

function scan() {
    clear();
    if (!files.length) return;
    $('tools').hidden = false;
    $('tools').style.display = 'flex';
    $('again').disabled = true;
    $('progress').hidden = false;
    $('progress').removeAttribute('value');
    say('正在识别文件…');
    reader = new Worker(url);
    reader.onmessage = receive;
    reader.onerror = () => {
        finish();
        say('读取中断。请在较新的桌面 Chrome 中直接打开本地 HTML，再选一份较小的站点副本。')
    };
    reader.postMessage({
        type: 'scan',
        files,
        paths: files.map(f => f.webkitRelativePath || f.name),
        filter: $('term').value
    });
}
$('choose').onclick = () => $('folder').click();
$('folder').onchange = e => {
    if (e.target.files.length) {
        files = Array.from(e.target.files);
        e.target.value = '';
        scan()
    }
};
$('again').onclick = scan;
$('term').onkeydown = e => {
    if (e.key === 'Enter' && files.length) scan()
};
$('clear').onclick = () => {
    clear();
    files = [];
    $('term').value = '';
    $('tools').style.display = 'none'
};
$('order').onchange = render;
$('next').onclick = more;
$('narrow').oninput = render;
