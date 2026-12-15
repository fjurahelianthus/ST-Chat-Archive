// Archive rules and storage, free of UI so they can be tested in Node.
//
// Archived chats live in TauriTavern's extension store:
//   blobs/<YYYY-MM>/<key>.jsonl   the chat, month = month of its last message
//   kv/index/<key>.json           who it belongs to and what it was called
//   kv/state/restored.json        when chats were put back, so they are not re-archived at once

export const NAMESPACE = 'st-chat-archive';

export const stem = name => String(name ?? '').replace(/\.jsonl$/i, '');
export const chatId = (avatar, file) => `${avatar}/${stem(file)}`;

export function monthKey(date) {
    const d = new Date(date);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

// First day of the previous month, local time. Anything older gets archived.
export function cutoff(now = new Date()) {
    return new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime();
}

export const toJsonl = records => records.map(record => JSON.stringify(record)).join('\n');

// cyrb53 (public domain). Only used for file names; contents are always compared in full.
function hash(text, seed = 0) {
    let a = 0xdeadbeef ^ seed;
    let b = 0x41c6ce57 ^ seed;
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        a = Math.imul(a ^ c, 2654435761);
        b = Math.imul(b ^ c, 1597334677);
    }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
    return (4294967296 * (2097151 & b) + (a >>> 0)).toString(16).padStart(14, '0');
}

// Same chat with the same contents always maps to the same key, so an interrupted run can repeat.
export function archiveKey(avatar, file, text) {
    const source = `${chatId(avatar, file)}\n${text}`;
    return hash(source) + hash(source, 1);
}

// The chat each character currently points at, plus the open one, must never be touched.
export function isProtected(row, { characters, open, pinned }) {
    const id = chatId(row.avatar, row.file_name);
    const owner = characters.find(character => character.avatar === row.avatar);
    if (!owner?.chat) return true;
    return stem(owner.chat) === stem(row.file_name) || open === id || pinned.has(id);
}

export function selectChats(rows, guard, { now = new Date(), restored = {} } = {}) {
    const limit = cutoff(now);
    const archive = [];
    const empty = [];
    for (const row of rows) {
        if (row.group || !row.avatar || isProtected(row, guard)) continue;
        const last = Number(row.last_mes);
        if (!(last > 0) || last >= limit) continue;
        if (Number(restored[chatId(row.avatar, row.file_name)] ?? 0) >= limit) continue;
        (Number(row.chat_items) > 0 ? archive : empty).push(row);
    }
    return { archive, empty };
}

/**
 * @param {object} store  TauriTavern's api.extension.store
 * @param {{ read: Function, write: Function, remove: Function }} chats  chat file access
 */
export function createArchive(store, chats) {
    const ns = { namespace: NAMESPACE };
    const index = key => ({ ...ns, table: 'index', key });
    const blob = entry => ({ ...ns, table: entry.month, key: `${entry.key}.jsonl` });
    const RESTORED = { ...ns, table: 'state', key: 'restored' };

    async function readText(entry) {
        return (await store.getBlob(blob(entry))).text();
    }

    async function getRestored() {
        const result = await store.tryGetJson(RESTORED);
        return result.found ? result.value : {};
    }

    // Copy, read the copy back, and only then delete the original.
    async function add(row, name, stillProtected) {
        const file = stem(row.file_name);
        const records = await chats.read(row.avatar, file);
        if (!records?.length) throw new Error('Chat could not be read');
        const text = toJsonl(records);
        const entry = {
            key: archiveKey(row.avatar, file, text),
            month: monthKey(Number(row.last_mes)),
            avatar: row.avatar,
            name,
            file,
            lastMessageAt: Number(row.last_mes),
            count: records.length - 1,
            size: new Blob([text]).size,
            preview: String(row.mes ?? '').slice(0, 200),
            archivedAt: Date.now(),
        };
        await store.setBlob({ ...blob(entry), data: new Blob([text]) });
        if (await readText(entry) !== text) throw new Error('The archived copy does not match the original');
        await store.setJson({ ...index(entry.key), value: entry });

        // The chat may have been opened or continued while it was being copied.
        const current = await chats.read(row.avatar, file);
        if (stillProtected() || !current || toJsonl(current) !== text) {
            await remove(entry);
            return null;
        }
        await chats.remove(row.avatar, file);
        return entry;
    }

    async function list() {
        const keys = await store.listKeys({ ...ns, table: 'index' });
        const entries = [];
        for (let i = 0; i < keys.length; i += 20) {
            entries.push(...await Promise.all(keys.slice(i, i + 20).map(key => store.getJson(index(key)))));
        }
        return entries.sort((a, b) => b.lastMessageAt - a.lastMessageAt);
    }

    async function remove(entry) {
        await store.deleteJson(index(entry.key));
        await store.deleteBlob(blob(entry));
    }

    // Puts the chat back under its old name, or a numbered one when that name is taken.
    async function restore(entry) {
        const text = await readText(entry);
        const records = text.split('\n').map(line => JSON.parse(line));
        let file = entry.file;
        let existing = await chats.read(entry.avatar, file);
        for (let n = 2; existing?.length && toJsonl(existing) !== text; n++) {
            file = `${entry.file} (${n})`;
            existing = await chats.read(entry.avatar, file);
        }
        if (!existing?.length) {
            await chats.write(entry.avatar, file, records);
            const written = await chats.read(entry.avatar, file);
            if (!written || toJsonl(written) !== text) throw new Error('The restored chat does not match the archive');
        }
        await store.setJson({ ...RESTORED, value: { ...await getRestored(), [chatId(entry.avatar, file)]: Date.now() } });
        await remove(entry);
        return file;
    }

    async function renameCharacter(oldAvatar, newAvatar, newName) {
        for (const entry of await list()) {
            if (entry.avatar !== oldAvatar) continue;
            await store.setJson({ ...index(entry.key), value: { ...entry, avatar: newAvatar, name: newName ?? entry.name } });
        }
    }

    return { add, list, remove, restore, readText, getRestored, renameCharacter };
}
