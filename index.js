// Chat Archive: once a month, moves chats idle since before last month into an archive.
// Also adds a revert button to messages, with the previous state kept in the archive.

import { archiveAvatar, chatId, createArchive, isProtected, monthKey, selectChats, stem, toJsonl } from './core.js';

const LOG = '[chat-archive]';
const LOCAL_KEY = 'st_chat_archive';
const SHARED_KEY = 'chat_archive';
const PAGE = 100;

const ZH = {
    'Chat Archive': '聊天归档',
    'Archive automatically once a month': '每月自动归档一次',
    'Chats whose last message is older than the start of last month are moved to the archive. Each character\'s current chat, pinned chats and group chats stay where they are.':
        '最后一条消息早于上个月 1 号的聊天会移进归档。角色当前选中的聊天、置顶的聊天和群聊不动。',
    'Archive now': '立即归档',
    'Open archive': '打开归档',
    'Delete empty chats': '清理空聊天',
    'Nothing to archive.': '没有需要归档的聊天。',
    'No empty chats.': '没有空聊天。',
    'These ${0} chats will be archived:': '这 ${0} 个聊天会被归档：',
    'These will be archived now, and later ones automatically each month.': '现在会归档这些，以后每个月自动处理。',
    'These ${0} empty chats will be permanently deleted:': '这 ${0} 个空聊天会被永久删除：',
    'Archive': '归档',
    'Delete': '删除',
    'Cancel': '取消',
    'Close': '关闭',
    'Archived ${0} chats.': '已归档 ${0} 个聊天。',
    'Deleted ${0} empty chats.': '已删除 ${0} 个空聊天。',
    '${0} chats failed and were left in place. See the console.': '有 ${0} 个聊天处理失败，原文件没有动，详情见控制台。',
    'Filter by character or chat name': '按角色或聊天名筛选',
    'Search messages': '搜索正文',
    'The archive is empty.': '归档是空的。',
    'No matches.': '没有找到。',
    '${0} messages': '${0} 条消息',
    'View': '查看',
    'Restore': '还原',
    'Export': '导出',
    'Restored as "${0}".': '已还原为“${0}”。',
    'This character no longer exists. Export the chat instead.': '这个角色已经不在了，可以改用导出。',
    'Permanently delete this archived chat?': '永久删除这个归档的聊天？',
    'Revert to here': '回到这里',
    'Reverted, ${0} messages removed. Click here to undo.': '已回到这里，去掉了 ${0} 条消息。点这里撤销。',
    'Swapped with the previous state. Click here to swap back.': '已换回前一个状态。点这里再换回来。',
    'Wait for the reply to finish first.': '先等回复生成完。',
    'Chats are being archived. Try again when that is done.': '正在归档，等结束了再试。',
    'Revert only works in single-character chats.': '只能在单人聊天里回退。',
    'Show earlier messages': '显示更早的消息',
    'Something went wrong: ${0}': '出错了：${0}',
};

function tr(text, ...args) {
    let language = '';
    try {
        language = localStorage.getItem('language') ?? '';
    } catch {
        // storage unavailable
    }
    const zh = (language || navigator.language || 'en').toLowerCase().startsWith('zh');
    return (zh && ZH[text] || text).replace(/\$\{(\d)\}/g, (_, i) => String(args[i]));
}

const ctx = () => SillyTavern.getContext();

// ---------- per-device state ----------

// auto: null until the first run has been confirmed on this device
const local = { auto: null, lastRun: '' };
try {
    Object.assign(local, JSON.parse(localStorage.getItem(LOCAL_KEY) ?? '{}'));
} catch {
    // defaults
}

function saveLocal() {
    try {
        localStorage.setItem(LOCAL_KEY, JSON.stringify(local));
    } catch (error) {
        console.warn(LOG, 'failed to persist settings', error);
    }
}

// ---------- state saved with the host's settings ----------

// restored: when chats were put back, so they are not archived again at once
// avatars:  characters that have an archive, so it can still be opened after the card is deleted
function getShared() {
    const all = ctx().extensionSettings;
    all[SHARED_KEY] = { restored: {}, avatars: [], ...all[SHARED_KEY] };
    return all[SHARED_KEY];
}

function rememberAvatar(avatar) {
    const { avatars } = getShared();
    if (avatars.includes(avatar)) return;
    avatars.push(avatar);
    ctx().saveSettingsDebounced();
}

// ---------- chat files ----------

async function post(url, body) {
    const response = await fetch(url, {
        method: 'POST',
        headers: ctx().getRequestHeaders(),
        body: JSON.stringify(body),
        cache: 'no-cache',
    });
    if (!response.ok) throw new Error(`${url}: ${response.status} ${await response.text()}`);
    return response.json();
}

const chatFiles = {
    async read(avatar, file) {
        const data = await post('/api/chats/get', { avatar_url: avatar, file_name: file, allow_not_found: true });
        return Array.isArray(data) && data.length ? data : null;
    },
    write: (avatar, file, chat) => post('/api/chats/save', { avatar_url: avatar, file_name: file, chat, force: true }),
    // Posted directly, without the CHAT_DELETED event: vector indexes and the like stay valid for a restore.
    remove: (avatar, file) => post('/api/chats/delete', { avatar_url: avatar, chatfile: `${file}.jsonl` }),
    list: avatar => post('/api/chats/search', { avatar_url: avatar, query: '' }),
};

const archive = createArchive(chatFiles, () => ctx().uuidv4());

function getGuard() {
    const { characters, characterId, groupId, accountStorage, getCurrentChatId } = ctx();
    const open = !groupId && characters[characterId]
        ? chatId(characters[characterId].avatar, getCurrentChatId())
        : null;
    const pinned = new Set();
    try {
        for (const chat of Object.values(JSON.parse(accountStorage?.getItem('pinnedChats') || '{}'))) {
            if (chat?.avatar) pinned.add(chatId(chat.avatar, chat.file_name));
        }
    } catch (error) {
        console.warn(LOG, 'could not read pinned chats', error);
    }
    return { characters, open, pinned };
}

async function scan() {
    const rows = await post('/api/chats/recent', {});
    return selectChats(rows, getGuard(), { restored: getShared().restored });
}

const characterOf = avatar => ctx().characters.find(character => character.avatar === avatar);
const nameOf = avatar => characterOf(avatar)?.name ?? avatar.replace(/\.png$/i, '');

// ---------- actions ----------

let busy = false;

async function exclusive(action) {
    if (busy) return;
    busy = true;
    try {
        await action();
    } catch (error) {
        console.error(LOG, error);
        toastr.error(tr('Something went wrong: ${0}', error.message), tr('Chat Archive'));
    } finally {
        busy = false;
    }
}

async function confirmRows(rows, title, okButton, note) {
    const { callGenericPopup, POPUP_TYPE, POPUP_RESULT } = ctx();
    const box = el('div', 'chat_archive_popup');
    box.append(el('h3', '', tr(title, rows.length)));
    const ul = el('ul', 'chat_archive_names');
    for (const row of rows) ul.append(el('li', '', `${nameOf(row.avatar)} · ${stem(row.file_name)}`));
    box.append(ul);
    if (note) box.append(el('p', '', tr(note)));
    const result = await callGenericPopup(box, POPUP_TYPE.CONFIRM, '', {
        okButton: tr(okButton), cancelButton: tr('Cancel'), allowVerticalScrolling: true,
    });
    return result === POPUP_RESULT.AFFIRMATIVE;
}

// One at a time: a phone should not hold several long chats in memory.
async function processRows(rows, work, doneText) {
    let done = 0;
    let failed = 0;
    for (const row of rows) {
        const locked = () => isProtected(row, getGuard());
        if (locked()) continue;
        try {
            if (await work(row, locked) !== false) done++;
        } catch (error) {
            failed++;
            console.error(LOG, chatId(row.avatar, row.file_name), error);
        }
    }
    if (done) toastr.success(tr(doneText, done), tr('Chat Archive'));
    if (failed) toastr.warning(tr('${0} chats failed and were left in place. See the console.', failed), tr('Chat Archive'));
    return failed;
}

const archiveRows = rows => processRows(rows, async (row, locked) => {
    if (characterOf(archiveAvatar(row.avatar))) {
        throw new Error(`A character already uses the folder ${archiveAvatar(row.avatar)}`);
    }
    rememberAvatar(row.avatar);
    return archive.add(row, locked);
}, 'Archived ${0} chats.');

async function runMonthly() {
    const month = monthKey(new Date());
    if (local.auto === false || local.lastRun === month) return;
    await exclusive(async () => {
        const { archive: rows } = await scan();
        if (rows.length && local.auto === null) {
            local.auto = await confirmRows(rows, 'These ${0} chats will be archived:', 'Archive',
                'These will be archived now, and later ones automatically each month.');
            saveLocal();
            syncToggle();
            if (!local.auto) return;
        }
        if (await archiveRows(rows) === 0) {
            local.lastRun = month;
            saveLocal();
        }
    });
}

const runNow = () => exclusive(async () => {
    const { archive: rows } = await scan();
    if (!rows.length) return void toastr.info(tr('Nothing to archive.'), tr('Chat Archive'));
    if (await confirmRows(rows, 'These ${0} chats will be archived:', 'Archive')) await archiveRows(rows);
});

const cleanEmpty = () => exclusive(async () => {
    const { empty } = await scan();
    if (!empty.length) return void toastr.info(tr('No empty chats.'), tr('Chat Archive'));
    if (!await confirmRows(empty, 'These ${0} empty chats will be permanently deleted:', 'Delete')) return;
    await processRows(empty, async row => {
        const file = stem(row.file_name);
        const records = await chatFiles.read(row.avatar, file);
        if (records?.length > 1) return false; // gained messages since the scan
        await chatFiles.remove(row.avatar, file);
    }, 'Deleted ${0} empty chats.');
});

// ---------- revert ----------

const openChat = () => {
    const { characters, characterId, groupId, getCurrentChatId } = ctx();
    const avatar = characters[characterId]?.avatar;
    const file = getCurrentChatId();
    return !groupId && avatar && file ? { avatar, file: stem(file) } : null;
};

// change(apply) works from the saved chat and passes apply() what it should become.
async function replaceOpenChat(target, change) {
    const same = () => {
        const now = openChat();
        return now && chatId(now.avatar, now.file) === chatId(target.avatar, target.file);
    };
    if (!same()) return false;
    await ctx().saveChat();
    rememberAvatar(target.avatar);
    return change(async records => {
        if (!same() || document.body.dataset.generating) return false;
        await chatFiles.write(target.avatar, target.file, records);
        if (same()) await ctx().reloadCurrentChat();
        return true;
    });
}

function canRevert() {
    const title = tr('Chat Archive');
    if (busy) toastr.info(tr('Chats are being archived. Try again when that is done.'), title);
    else if (document.body.dataset.generating) toastr.info(tr('Wait for the reply to finish first.'), title);
    else return true;
    return false;
}

const undoToast = (text, target) => toastr.success(text, tr('Chat Archive'), {
    timeOut: 15000,
    extendedTimeOut: 5000,
    onclick: () => canRevert() && exclusive(async () => {
        if (await replaceOpenChat(target, apply => archive.undoRevert(target.avatar, target.file, apply))) {
            undoToast(tr('Swapped with the previous state. Click here to swap back.'), target);
        }
    }),
});

function revertTo(messageId) {
    const target = openChat();
    if (!target) return void toastr.info(tr('Revert only works in single-character chats.'), tr('Chat Archive'));
    if (!canRevert()) return;
    const removed = ctx().chat.length - messageId - 1;
    if (!(removed > 0)) return;
    return exclusive(async () => {
        if (!await replaceOpenChat(target, apply => archive.revert(target.avatar, target.file, messageId + 1, apply))) return;
        undoToast(tr('Reverted, ${0} messages removed. Click here to undo.', removed), target);
        const { eventSource, eventTypes, chat } = ctx();
        await eventSource.emit(eventTypes.MESSAGE_DELETED, chat.length);
    });
}

function addRevertButton() {
    const create = () => {
        const node = el('div', 'mes_button chat_archive_revert fa-solid fa-rotate-left');
        node.title = tr('Revert to here');
        return node;
    };
    // The template covers messages rendered from now on; the rest are already on the page.
    for (const branch of document.querySelectorAll('#message_template .mes_create_branch, #chat .mes_create_branch')) {
        branch.after(create());
    }
    document.addEventListener('click', event => {
        const node = event.target instanceof Element && event.target.closest('.chat_archive_revert');
        if (node) void revertTo(Number(node.closest('.mes')?.getAttribute('mesid')));
    });
}

// ---------- archive browser ----------

function el(tag, className = '', text = '') {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
}

function button(text, onClick) {
    const node = el('button', 'menu_button', tr(text));
    node.type = 'button';
    node.addEventListener('click', onClick);
    return node;
}

async function viewEntry(entry) {
    const messages = (await archive.read(entry)).slice(1);
    const box = el('div', 'chat_archive_popup');
    box.append(el('h3', '', `${nameOf(entry.avatar)} · ${entry.file}`));
    const body = el('div', 'chat_archive_messages');
    let start = messages.length;
    const more = button('Show earlier messages', () => showMore());
    function showMore() {
        const end = start;
        start = Math.max(0, end - PAGE);
        more.after(...messages.slice(start, end).map(message => {
            const item = el('div', 'chat_archive_message');
            item.append(el('b', '', message.name ?? ''), el('div', '', message.mes ?? ''));
            return item;
        }));
        more.hidden = start === 0;
    }
    body.append(more);
    showMore();
    box.append(body);
    const { callGenericPopup, POPUP_TYPE } = ctx();
    await callGenericPopup(box, POPUP_TYPE.TEXT, '', { wide: true, large: true, okButton: tr('Close'), allowVerticalScrolling: true });
}

async function openArchive() {
    // A character whose own card uses an archive folder's name would show its live chats here.
    const avatars = [...new Set([...ctx().characters.map(character => character.avatar), ...getShared().avatars])]
        .filter(avatar => !characterOf(archiveAvatar(avatar)));
    let entries = await archive.list(avatars);
    let hits = null; // entries matched by a full-text search
    const box = el('div', 'chat_archive_popup');
    const bar = el('div', 'chat_archive_bar');
    const input = el('input', 'text_pole');
    input.type = 'search';
    input.placeholder = tr('Filter by character or chat name');
    const listBox = el('div', 'chat_archive_list');

    const drop = entry => {
        entries = entries.filter(other => other !== entry);
        render();
    };

    const restoreEntry = entry => exclusive(async () => {
        if (!characterOf(entry.avatar)) {
            return void toastr.warning(tr('This character no longer exists. Export the chat instead.'), tr('Chat Archive'));
        }
        const file = await archive.restore(entry);
        getShared().restored[chatId(entry.avatar, file)] = Date.now();
        ctx().saveSettingsDebounced();
        drop(entry);
        toastr.success(tr('Restored as "${0}".', file), tr('Chat Archive'));
    });

    const exportEntry = entry => exclusive(async () => {
        const { download } = await import('/scripts/utils.js');
        await download(toJsonl(await archive.read(entry)), `${entry.file}.jsonl`, 'application/jsonl');
    });

    const deleteEntry = entry => exclusive(async () => {
        const { callGenericPopup, POPUP_TYPE, POPUP_RESULT } = ctx();
        const question = el('div');
        question.append(el('h3', '', tr('Permanently delete this archived chat?')), el('p', '', `${nameOf(entry.avatar)} · ${entry.file}`));
        const result = await callGenericPopup(question, POPUP_TYPE.CONFIRM, '', { okButton: tr('Delete'), cancelButton: tr('Cancel') });
        if (result !== POPUP_RESULT.AFFIRMATIVE) return;
        await archive.remove(entry);
        drop(entry);
    });

    function render() {
        const query = input.value.trim().toLowerCase();
        const shown = entries.filter(entry => hits
            ? hits.has(entry)
            : `${nameOf(entry.avatar)} ${entry.file}`.toLowerCase().includes(query));
        listBox.replaceChildren();
        if (!shown.length) {
            listBox.append(el('p', '', tr(entries.length ? 'No matches.' : 'The archive is empty.')));
        }
        let month = '';
        for (const entry of shown) {
            if (entry.month !== month) listBox.append(el('h4', '', month = entry.month));
            const item = el('div', 'chat_archive_entry');
            const info = el('div', 'chat_archive_info');
            info.append(
                el('b', '', nameOf(entry.avatar)),
                el('div', '', entry.file),
                el('small', '', `${new Date(entry.lastMessageAt).toLocaleDateString()} · ${tr('${0} messages', entry.count)} · ${entry.size}`),
            );
            const actions = el('div', 'chat_archive_actions');
            actions.append(
                button('View', () => exclusive(() => viewEntry(entry))),
                button('Restore', () => restoreEntry(entry)),
                button('Export', () => exportEntry(entry)),
                button('Delete', () => deleteEntry(entry)),
            );
            item.append(info, actions);
            listBox.append(item);
        }
    }

    const searchText = () => exclusive(async () => {
        const query = input.value.trim().toLowerCase();
        if (!query) return;
        const found = new Set();
        for (const entry of entries) {
            const messages = (await archive.read(entry)).slice(1);
            if (messages.some(message => String(message.mes ?? '').toLowerCase().includes(query))) found.add(entry);
        }
        hits = found;
        render();
    });

    input.addEventListener('input', () => {
        hits = null;
        render();
    });
    bar.append(input, button('Search messages', searchText));
    box.append(el('h3', '', tr('Chat Archive')), bar, listBox);
    render();
    const { callGenericPopup, POPUP_TYPE } = ctx();
    await callGenericPopup(box, POPUP_TYPE.TEXT, '', { wide: true, large: true, okButton: tr('Close'), allowVerticalScrolling: true });
}

// ---------- settings panel ----------

let toggle = null;

function syncToggle() {
    if (toggle) toggle.checked = local.auto !== false;
}

function addPanel() {
    const drawer = el('div', 'inline-drawer chat_archive_settings');
    const header = el('div', 'inline-drawer-toggle inline-drawer-header');
    header.append(el('b', '', tr('Chat Archive')), el('div', 'inline-drawer-icon fa-solid fa-circle-chevron-down down'));
    const content = el('div', 'inline-drawer-content');
    const label = el('label', 'checkbox_label');
    toggle = el('input');
    toggle.type = 'checkbox';
    toggle.addEventListener('change', () => {
        // Turning it on goes back to asking, so nothing moves without one confirmation.
        local.auto = toggle.checked ? null : false;
        saveLocal();
        void runMonthly();
    });
    syncToggle();
    label.append(toggle, el('span', '', tr('Archive automatically once a month')));
    const actions = el('div', 'chat_archive_actions');
    actions.append(
        button('Archive now', runNow),
        button('Open archive', () => openArchive().catch(error => {
            console.error(LOG, error);
            toastr.error(tr('Something went wrong: ${0}', error.message), tr('Chat Archive'));
        })),
        button('Delete empty chats', cleanEmpty),
    );
    content.append(label, el('small', '', tr('Chats whose last message is older than the start of last month are moved to the archive. Each character\'s current chat, pinned chats and group chats stay where they are.')), actions);
    drawer.append(header, content);
    document.getElementById('extensions_settings2')?.append(drawer);
}

// 0.1.0 kept archives in TauriTavern's extension store. Bring them over.
async function moveOldArchive() {
    const store = window.__TAURITAVERN__?.api?.extension?.store;
    if (!store) return;
    const index = { namespace: 'st-chat-archive', table: 'index' };
    for (const key of await store.listKeys(index)) {
        const entry = await store.getJson({ ...index, key });
        const blob = { namespace: index.namespace, table: entry.month, key: `${entry.key}.jsonl` };
        const records = (await (await store.getBlob(blob)).text()).split('\n').map(line => JSON.parse(line));
        rememberAvatar(entry.avatar);
        await archive.adopt(entry.avatar, entry.file, records);
        await store.deleteJson({ ...index, key });
        await store.deleteBlob(blob);
    }
}

async function start() {
    await (window.__TAURITAVERN__?.ready ?? window.__TAURITAVERN_MAIN_READY__);
    addPanel();
    addRevertButton();
    await exclusive(moveOldArchive);

    const { eventSource, eventTypes } = ctx();
    eventSource.on(eventTypes.CHARACTER_RENAMED, (oldAvatar, newAvatar) => {
        if (!getShared().avatars.includes(oldAvatar)) return;
        rememberAvatar(newAvatar);
        archive.renameCharacter(oldAvatar, newAvatar)
            .catch(error => console.error(LOG, 'could not follow the character rename', error));
    });
    // The app can stay open across a month boundary, so also check when it comes back to the front.
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) void runMonthly();
    });
    await runMonthly();
}

const { eventSource, eventTypes } = ctx();
// APP_READY replays for late listeners, so this also works after startup.
eventSource.on(eventTypes.APP_READY, () => start().catch(error => console.error(LOG, error)));
