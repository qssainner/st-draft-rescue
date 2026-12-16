#!/bin/bash
# Copyright (C) 2026 ST Draft Rescue contributors
# SPDX-License-Identifier: AGPL-3.0-or-later
# ST Draft Rescue · see LICENSE and NOTICE.md
# 只把指定网站在 Chrome 里的 IndexedDB 文件夹复制到「下载」的新目录。
set -u
umask 077
shopt -s nullglob nocasematch
root="$HOME/Library/Application Support/Google/Chrome"
stop() { printf '\n%s\n' "$1"; exit 1; }
printf '%s\n' 'ST Draft Rescue · 复制本机 Chrome 中指定站点的草稿数据' \
  '不用开启 Chrome。不会联网或修改原目录。' \
  '例如原网址为 http://192.0.2.10:8000/，只需输入 192.0.2.10。' \
  '如果用的是域名，请输入完整域名。不要输入密码、路径或查询参数。'
read -r -p '原 ST 地址的 IP 或域名：' addr || exit 1
addr="${addr#*://}"
addr="${addr%%/*}"
addr="${addr%%:*}"
[[ "$addr" =~ ^[A-Za-z0-9][A-Za-z0-9.-]*$ ]] || stop '未识别。请输入 IPv4 地址或英文域名。'
[[ -d "$root" ]] || stop '没有找到 Google Chrome 数据目录。请确认是在当时的 Mac 用户下运行。'
[[ -d "$HOME/Downloads" ]] || stop '没有找到下载目录。请用访达手动复制。'
out=''
good=0
bad=0
for profile in "$root/Default" "$root"/Profile\ *; do
    idb="$profile/IndexedDB"
    [[ -d "$idb" && ! -L "$profile" && ! -L "$idb" ]] || continue
    for folder in "$idb"/*; do
        [[ -d "$folder" && ! -L "$folder" ]] || continue
        base="${folder##*/}"
        case "$base" in
            http_"${addr}"_*|https_"${addr}"_*) ;;
            *) continue ;;
        esac
        suffix="${base##*_}"
        [[ "$suffix" =~ ^[0-9]+(\.indexeddb\.(blob|leveldb|sqlite))?$ ]] || continue
        if [[ -z "$out" ]]; then
            out=$(/usr/bin/mktemp -d "$HOME/Downloads/Gugu-copy-XXXXXX") || stop '无法在下载目录中新建文件夹。'
        fi
        target="$out/${profile##*/}"
        /bin/mkdir -p "$target" || stop '无法新建副本目录。'
        printf '正在复制：%s / %s\n' "${profile##*/}" "$base"
        if /usr/bin/ditto "$folder" "$target/$base"; then
            good=$((good + 1))
        else
            bad=$((bad + 1))
        fi
    done
done
[[ -n "$out" ]] || stop '没找到匹配项。请核对当时实际使用的是 IP 还是域名、Mac 用户和浏览器。也可以手动查看各配置的 IndexedDB 目录。未找到不代表聊天一定丢失。'
printf '\n复制成功 %d 个目录，失败 %d 个。位置：%s\n' "$good" "$bad" "$out"
printf '%s\n' '请保留这份副本，把整个 Gugu-copy 文件夹带到性能较好的电脑，用 ST-Draft-Rescue.html 选择它。' \
  '若有复制失败，请保留已有文件，检查剩余磁盘空间，再另存一份。不要合并副本。'
/usr/bin/open -R "$out"
exit "$((bad > 0))"
