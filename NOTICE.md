# 项目与第三方声明

**ST Draft Rescue · 酒馆草稿救援**

Copyright (C) 2026 ST Draft Rescue contributors

SPDX-License-Identifier: AGPL-3.0-or-later

本程序按自由软件基金会发布的 GNU Affero General Public License 第 3 版或任何后续版本提供，可依其条款使用、修改及再分发。不提供任何担保，包括适销性或特定用途适用性的默示担保。详见 [LICENSE](LICENSE)。

## 兼容性来源

**咕咕助手 - 聊天草稿守护**，作者清绝（qingjue）。[Gitee](https://gitee.com/canaan723/gugu-chat-draft-guard) · [GitHub](https://github.com/qingjue723/gugu-chat-draft-guard) · [作者介绍与使用声明](https://blog.qjyg.de/post/tavern/gugu-chat-draft-guard/)

本工具参考的是原插件 0.1.0 的[本地存储结构](https://github.com/qingjue723/gugu-chat-draft-guard/blob/34e441a0dcbd52b7647155a80057a00dc62438bf/storage/draft-store.js)与[聊天快照格式](https://github.com/qingjue723/gugu-chat-draft-guard/blob/34e441a0dcbd52b7647155a80057a00dc62438bf/core/chat-context.js)。2026-12-17 整理的这个独立实现增加了离线副本扫描、分段读取大型 Blob、版本核对和逐份导出。未打包或修改原插件，不要求安装插件才能读取已有副本。

原插件[仓库](https://github.com/qingjue723/gugu-chat-draft-guard/tree/34e441a0dcbd52b7647155a80057a00dc62438bf#许可协议)标明 AGPL-3.0-or-later；作者另在项目介绍中针对原插件及其修改版说明了非商业使用意愿。本说明不代替上游授权，也未对本工具的 AGPL 增加使用限制。项目名称仅用于说明兼容性，本工具未经原项目官方背书。

## 随附的第三方组件

- [fzstd](https://github.com/101arrowz/fzstd)，0.1.1，Copyright (c) 2020 Arjun Barrett，[MIT](vendor/fzstd/LICENSE)。
- `vendor/fzstd/index.js` 来自 [npm 发布包](https://registry.npmjs.org/fzstd/-/fzstd-0.1.1.tgz) 中未压缩的 `package/lib/index.js`，用于解压部分 SQLite 记录。构建时以独立函数包装，源文件保持原样。
- 该文件的 SHA-256：`0405645033c87f066af0f5d549016660f422a60a7a1abd0fc116f2dc66dee95d`。
