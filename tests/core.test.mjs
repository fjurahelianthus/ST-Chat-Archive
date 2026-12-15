import test from 'node:test';
import assert from 'node:assert/strict';
import { createArchive, cutoff, selectChats, toJsonl } from '../core.js';

const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h).getTime();
const A = 'a.png';

function fixture() {
    const files = new Map();
    const kv = new Map();
    const blobs = new Map();
    const id = o => `${o.table}/${o.key}`;
    const store = {
        setBlob: async o => void blobs.set(id(o), o.data),
        getBlob: async o => blobs.get(id(o)),
        deleteBlob: async o => void blobs.delete(id(o)),
        setJson: async o => void kv.set(id(o), structuredClone(o.value)),
        getJson: async o => kv.get(id(o)),
        tryGetJson: async o => kv.has(id(o)) ? { found: true, value: kv.get(id(o)) } : { found: false },
        deleteJson: async o => void kv.delete(id(o)),
        listKeys: async o => [...kv.keys()].filter(k => k.startsWith(`${o.table}/`)).map(k => k.slice(o.table.length + 1)),
    };
    const chats = {
        read: async (a, f) => structuredClone(files.get(`${a}/${f}`) ?? null),
        write: async (a, f, c) => void files.set(`${a}/${f}`, structuredClone(c)),
        remove: async (a, f) => void files.delete(`${a}/${f}`),
    };
    return { files, kv, blobs, store, chats, archive: createArchive(store, chats) };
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

test('archive then restore returns identical contents', async () => {
    const f = fixture();
    const original = chat('第一行\n第二行   "x"');
    f.files.set(`${A}/old`, original);
    const entry = await f.archive.add(row, 'A', free);
    assert.equal(entry.month, '2026-10');
    assert.equal(f.files.size, 0);
    assert.equal((await f.archive.list()).length, 1);
    assert.equal(await f.archive.restore(entry), 'old');
    assert.deepEqual(f.files.get(`${A}/old`), original);
    assert.equal((await f.archive.list()).length, 0);
    assert.equal(f.blobs.size, 0);
    assert.ok((await f.archive.getRestored())[`${A}/old`]);
});

test('a corrupt copy leaves the original in place', async () => {
    const f = fixture();
    f.files.set(`${A}/old`, chat('x'));
    f.store.getBlob = async () => new Blob(['broken']);
    await assert.rejects(f.archive.add(row, 'A', free));
    assert.equal(f.files.size, 1);
});

test('a chat opened or changed during the copy is not deleted', async () => {
    const f = fixture();
    f.files.set(`${A}/old`, chat('x'));
    assert.equal(await f.archive.add(row, 'A', () => true), null);
    const set = f.store.setJson;
    f.store.setJson = async o => { f.files.set(`${A}/old`, chat('changed')); return set(o); };
    assert.equal(await f.archive.add(row, 'A', free), null);
    assert.equal(f.files.size, 1);
    assert.equal(f.blobs.size, 0);
});

test('an interrupted run repeats without duplicates', async () => {
    const f = fixture();
    f.files.set(`${A}/old`, chat('x'));
    const remove = f.chats.remove;
    f.chats.remove = async () => { throw new Error('crash'); };
    await assert.rejects(f.archive.add(row, 'A', free));
    f.chats.remove = remove;
    await f.archive.add(row, 'A', free);
    assert.equal((await f.archive.list()).length, 1);
    assert.equal(f.files.size, 0);
});

test('restore never overwrites a different chat', async () => {
    const f = fixture();
    f.files.set(`${A}/old`, chat('x'));
    const entry = await f.archive.add(row, 'A', free);
    f.files.set(`${A}/old`, chat('new one'));
    assert.equal(await f.archive.restore(entry), 'old (2)');
    assert.equal(toJsonl(f.files.get(`${A}/old`)), toJsonl(chat('new one')));
});
