import test from 'node:test';
import assert from 'node:assert/strict';
import { createArchive, cutoff, selectChats } from '../core.js';

const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h).getTime();
const A = 'a.png';

const AR = 'a_archive.png';

function fixture() {
    const files = new Map();
    const chats = {
        read: async (a, f) => structuredClone(files.get(`${a}/${f}`) ?? null),
        write: async (a, f, c) => void files.set(`${a}/${f}`, structuredClone(c)),
        remove: async (a, f) => void files.delete(`${a}/${f}`),
        list: async a => [...files].filter(([k]) => k.startsWith(`${a}/`)).map(([k, c]) => ({
            file_name: k.slice(a.length + 1), last_mes: at(2026, 10, 20), message_count: c.length - 1, file_size: '1 KB',
        })),
    };
    return { files, chats, archive: createArchive(chats) };
}
const chat = text => [{ chat_metadata: { integrity: 'x' }, user_name: 'unused' }, { name: 'A', mes: text }];
const row = { avatar: A, file_name: 'old.jsonl', last_mes: at(2026, 10, 20), chat_items: 1, mes: 'hi' };
const free = () => false;

test('cutoff is the first of last month, across the year boundary', () => {
    assert.equal(cutoff(new Date(2027, 0, 1)), new Date(2026, 11, 1).getTime());
    assert.equal(cutoff(new Date(2026, 11, 31, 23)), new Date(2026, 10, 1).getTime());
    assert.equal(cutoff(new Date(2026, 2, 31)), new Date(2026, 1, 1).getTime());
});

test('selects only idle, unprotected character chats', () => {
    const r = (file_name, last_mes, extra) => ({ avatar: A, file_name, last_mes, chat_items: 3, ...extra });
    const rows = [
        r('oct.jsonl', at(2026, 10, 31)), r('ancient.jsonl', at(2025, 1, 1)),
        r('nov.jsonl', new Date(2026, 10, 1).getTime()), r('dec.jsonl', at(2026, 12, 1)),
        r('current.jsonl', at(2026, 1, 1)), r('open.jsonl', at(2026, 1, 1)), r('pin.jsonl', at(2026, 1, 1)),
        r('back.jsonl', at(2026, 1, 1)), r('nodate.jsonl', 0), r('empty.jsonl', at(2026, 1, 1), { chat_items: 0 }),
        r('group.jsonl', at(2026, 1, 1), { avatar: undefined, group: '1' }),
        r('orphan.jsonl', at(2026, 1, 1), { avatar: 'gone.png' }),
    ];
    const guard = { characters: [{ avatar: A, chat: 'current' }], open: `${A}/open`, pinned: new Set([`${A}/pin`]) };
    const result = selectChats(rows, guard, { now: new Date(2026, 11, 14), restored: { [`${A}/back`]: at(2026, 12, 1) } });
    assert.deepEqual(result.archive.map(x => x.file_name), ['oct.jsonl', 'ancient.jsonl']);
    assert.deepEqual(result.empty.map(x => x.file_name), ['empty.jsonl']);
});

test('archive then restore keeps name and contents', async () => {
    const { files, archive } = fixture();
    const original = chat('第一行\n第二行 \u2028 "x"');
    files.set(`${A}/小雪 - 舊聊天`, original);
    assert.equal(await archive.add({ ...row, file_name: '小雪 - 舊聊天.jsonl' }, free), true);
    assert.deepEqual([...files], [[`${AR}/小雪 - 舊聊天`, original]]);
    const [entry] = await archive.list([A, 'other.png']);
    assert.equal(entry.avatar, A);
    assert.equal(entry.month, '2026-10');
    assert.equal(await archive.restore(entry), '小雪 - 舊聊天');
    assert.deepEqual([...files], [[`${A}/小雪 - 舊聊天`, original]]);
});

test('a bad or failed copy leaves the original in place', async () => {
    const { files, chats, archive } = fixture();
    files.set(`${A}/old`, chat('x'));
    chats.write = async (a, f) => void files.set(`${a}/${f}`, chat('broken'));
    await assert.rejects(archive.add(row, free));
    chats.write = async () => { throw new Error('disk full'); };
    files.delete(`${AR}/old`);
    await assert.rejects(archive.add(row, free));
    assert.deepEqual(files.get(`${A}/old`), chat('x'));
});

test('a chat opened or changed during the copy is not deleted', async () => {
    const { files, chats, archive } = fixture();
    files.set(`${A}/old`, chat('x'));
    assert.equal(await archive.add(row, () => true), false);
    const write = chats.write;
    chats.write = async (...args) => { await write(...args); files.set(`${A}/old`, chat('changed')); };
    assert.equal(await archive.add(row, free), false);
    assert.deepEqual([...files], [[`${A}/old`, chat('changed')]]);
});

test('an interrupted run repeats without duplicates', async () => {
    const { files, chats, archive } = fixture();
    files.set(`${A}/old`, chat('x'));
    const remove = chats.remove;
    chats.remove = async () => { throw new Error('crash'); };
    await assert.rejects(archive.add(row, free));
    chats.remove = remove;
    await archive.add(row, free);
    assert.deepEqual([...files.keys()], [`${AR}/old`]);
});

test('same names never overwrite each other, in either direction', async () => {
    const { files, archive } = fixture();
    files.set(`${AR}/old`, chat('first'));
    files.set(`${A}/old`, chat('second'));
    await archive.add(row, free);
    assert.deepEqual(files.get(`${AR}/old`), chat('first'));
    assert.deepEqual(files.get(`${AR}/old (2)`), chat('second'));
    files.set(`${A}/old`, chat('third'));
    assert.equal(await archive.restore({ avatar: A, file: 'old' }), 'old (2)');
    assert.deepEqual(files.get(`${A}/old`), chat('third'));
});

test('the archive follows a character rename', async () => {
    const { files, archive } = fixture();
    files.set(`${AR}/old`, chat('x'));
    await archive.renameCharacter(A, 'b.png');
    assert.deepEqual([...files.keys()], ['b_archive.png/old']);
});
