// Archive rules and file moves, free of UI so they can be tested in Node.
//
// Archived chats sit next to the originals, one folder per character, under their own names:
//   chats/<character>/<chat>.jsonl  ->  chats/<character>_archive/<chat>.jsonl
// No character card matches the archive folder, so the host never lists what is in it.

const SUFFIX = '_archive';

export const archiveAvatar = avatar => avatar.replace(/\.png$/i, `${SUFFIX}.png`);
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

/** @param {{ read: Function, write: Function, remove: Function, list: Function }} chats  chat file access */
export function createArchive(chats) {
    // Writes under the same name, or a numbered one when a different chat already has it.
    // Returns only after the copy has been read back and matches.
    async function put(avatar, name, records) {
        const text = toJsonl(records);
        let file = name;
        let existing = await chats.read(avatar, file);
        for (let n = 2; existing && toJsonl(existing) !== text; n++) {
            file = `${name} (${n})`;
            existing = await chats.read(avatar, file);
        }
        const created = !existing;
        if (created) {
            await chats.write(avatar, file, records);
            const written = await chats.read(avatar, file);
            if (!written || toJsonl(written) !== text) throw new Error('The copy does not match the original');
        }
        return { file, created };
    }

    async function load(avatar, file) {
        const records = await chats.read(avatar, file);
        if (!records) throw new Error(`Chat could not be read: ${chatId(avatar, file)}`);
        return records;
    }

    async function move(from, file, to) {
        const target = await put(to, file, await load(from, file));
        await chats.remove(from, file);
        return target.file;
    }

    // Returns false when the chat was opened or continued while it was being copied.
    async function add(row, stillProtected) {
        const file = stem(row.file_name);
        const target = archiveAvatar(row.avatar);
        const records = await load(row.avatar, file);
        const copy = await put(target, file, records);
        const current = await chats.read(row.avatar, file);
        if (stillProtected() || !current || toJsonl(current) !== toJsonl(records)) {
            if (copy.created) await chats.remove(target, copy.file);
            return false;
        }
        await chats.remove(row.avatar, file);
        return true;
    }

    async function list(avatars) {
        const entries = [];
        for (const avatar of avatars) {
            for (const row of await chats.list(archiveAvatar(avatar))) {
                entries.push({
                    avatar,
                    file: stem(row.file_name),
                    lastMessageAt: Number(row.last_mes),
                    month: monthKey(Number(row.last_mes)),
                    count: Number(row.message_count),
                    size: row.file_size,
                });
            }
        }
        return entries.sort((a, b) => b.lastMessageAt - a.lastMessageAt);
    }

    return {
        add,
        list,
        adopt: (avatar, file, records) => put(archiveAvatar(avatar), file, records),
        read: entry => load(archiveAvatar(entry.avatar), entry.file),
        remove: entry => chats.remove(archiveAvatar(entry.avatar), entry.file),
        restore: entry => move(archiveAvatar(entry.avatar), entry.file, entry.avatar),
        async renameCharacter(oldAvatar, newAvatar) {
            for (const entry of await list([oldAvatar])) {
                await move(archiveAvatar(oldAvatar), entry.file, archiveAvatar(newAvatar));
            }
        },
    };
}
