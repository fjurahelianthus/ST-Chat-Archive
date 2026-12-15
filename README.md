# ST-Chat-Archive

A TauriTavern extension that archives idle chats once a month. Archived chats can be browsed, searched, restored or exported.

一个 TauriTavern 扩展：每月自动归档一次旧聊天，归档后可以查看、搜索、还原和导出。

## Rules / 规则

Once per calendar month, on first launch (or when the app returns to the foreground), chats whose last message is older than the **1st of last month** are moved to the archive. In January, that means November and earlier; December stays.

每个月第一次打开时，把最后一条消息早于**上个月 1 号**的聊天移进归档。比如 1 月会归档 11 月及更早的，12 月的留着。

Never touched / 不会动的:

- each character's current chat / 角色当前选中的聊天
- pinned chats / 置顶的聊天
- group chats / 群聊
- restored chats, until they have been idle again for as long / 刚还原的聊天，要重新闲置同样久才会再被归档

The first run on a device lists the chats and asks before moving anything.

每台设备第一次运行时会先列出清单，确认后才开始。

## Revert / 回退

The ↺ button next to **Create branch** keeps that message, removes everything after it, and stays in the same chat. Click the notification to undo. The state before the latest revert is kept in the archive as `<chat> - revert`, one per chat. Only messages go back; chat variables do not. Single-character chats only.

“创建分支”旁边的 ↺ 会保留这条消息、去掉后面的全部，并且还在同一个聊天里。点提示可以撤销。最近一次回退前的完整聊天会存进归档，名字是“聊天名 - revert”，每个聊天只留一份。只回退消息，聊天变量不会跟着变。仅支持单人聊天。

## Install / 安装

Install from the extension manager with this repository's URL. The panel is under Extensions → Chat Archive.

在扩展管理的安装界面粘贴本仓库地址。面板在“扩展 → 聊天归档”。

## Storage / 存放位置

One folder per character, next to the original, with file names unchanged. They are ordinary SillyTavern JSONL files and can be moved back by hand.

每个角色一个文件夹，就在原来的旁边，文件名不变。都是普通的 SillyTavern JSONL，也可以自己手动搬回去。

```
data/default-user/chats/
  Alice/           chats in use / 正在用的
  Alice_archive/   archived / 归档的
```

A chat is copied, read back and compared before the original is deleted.

先复制，再读回来逐字比对，一致才删除原文件。

## Notes / 注意

- Written for TauriTavern. Not tested on plain SillyTavern. / 为 TauriTavern 编写，没有在原版 SillyTavern 上测试过。
- TauriTavern removes a chat's Agent workspace (run history) when its file is deleted, and archiving does the same. The messages are kept in full. / TauriTavern 删除聊天文件时会连带清掉它的 Agent 工作区（运行记录），归档也一样。消息本身完整保留。

## Development / 开发

`npm test`
