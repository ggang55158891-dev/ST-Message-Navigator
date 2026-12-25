import test from 'node:test';
import assert from 'node:assert/strict';
import { AiTitleBridge, addTitleRequest, parseTitles, readTranscript, replyText } from '../ai-title-bridge.js';

const URL_PATH = '/api/backends/chat-completions/generate';
const prompt = `<current_ledger>
(empty)
</current_ledger>

<transcript messages="#10-#13">
[#10] 유저: 문을 열었다.
[#3] 이라고 적힌 쪽지가 있었다.

[#12 ★] 린: "늦었네."

[#13] 유저: 미안해.
</transcript>

- [ ] The reply starts with <episode> and ends with </hooks>`;
const body = (content = prompt, extra = {}) => JSON.stringify({
    model: 'm', messages: [{ role: 'system', content: 'rules' }, { role: 'user', content }], ...extra,
});
const reply = text => new Response(JSON.stringify({ choices: [{ message: { content: text } }] }));
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

test('reads numbered messages and ignores label look-alikes in message text', () => {
    const found = readTranscript(prompt);
    assert.deepEqual([...found.messages.keys()], [10, 12, 13]);
    assert.equal(found.messages.get(12), '린: "늦었네."');
    assert.equal(readTranscript(prompt.replace('<episode>', '')), null);
});

test('appends the request after the summary checklist and keeps everything else', () => {
    const result = addTitleRequest(body());
    const before = JSON.parse(body());
    const after = JSON.parse(result.body);
    assert.ok(after.messages[1].content.startsWith(prompt));
    assert.match(after.messages[1].content, /<stmn_titles>/);
    after.messages[1].content = prompt;
    assert.deepEqual(after, before);
});

test('finds the transcript when a prefill follows or content is in parts', () => {
    const prefilled = JSON.parse(body());
    prefilled.messages.push({ role: 'assistant', content: '<episode>' });
    const after = JSON.parse(addTitleRequest(JSON.stringify(prefilled)).body);
    assert.equal(after.messages[2].content, '<episode>');
    assert.match(after.messages[1].content, /<stmn_titles>/);
    assert.ok(addTitleRequest(body([{ type: 'text', text: prompt }])));
});

test('leaves chat replies, streams and other jobs alone', () => {
    assert.equal(addTitleRequest(body('안녕')), null);
    assert.equal(addTitleRequest(body(prompt, { stream: true })), null);
    assert.equal(addTitleRequest(body(prompt.replace('<episode>', '<answer>'))), null);
    assert.equal(addTitleRequest(undefined), null);
});

test('parses titles, dropping unknown numbers, repeats and a cut-off last line', () => {
    const { messages } = readTranscript(prompt);
    assert.deepEqual([...parseTitles(`<episode>x</episode>
<stmn_titles>
#10 | 문을 여는 유저
- [#12] | "늦었다는 린"
#12 | 두 번째 제목
#99 | 없는 메시지
</stmn_titles>`, messages)], [[10, '문을 여는 유저'], [12, '늦었다는 린']]);
    assert.deepEqual([...parseTitles('<stmn_titles>\n#10 | 문을 여는 유저\n#12 | 늦', messages).keys()], [10]);
    assert.equal(parseTitles('<episode>x</episode>', messages).size, 0);
});

test('reads the reply shapes SillyTavern returns', () => {
    assert.equal(replyText({ choices: [{ message: { content: 'a' } }] }), 'a');
    assert.equal(replyText({ content: [{ type: 'thinking' }, { type: 'text', text: 'b' }] }), '\nb');
    assert.equal(replyText({ message: { content: [{ text: 'c' }] } }), 'c');
    assert.equal(replyText(null), '');
});

test('one call goes out, the reply comes back untouched, and titles are collected', async () => {
    const calls = [];
    const text = '<episode>요약</episode>\n<stmn_titles>\n#10 | 문\n#12 | 린\n#13 | 사과\n</stmn_titles>';
    const target = { fetch: async (url, init) => { calls.push(init); return reply(text); } };
    const original = target.fetch;
    const bridge = new AiTitleBridge({ target });
    bridge.setEnabled(true);
    const signal = new AbortController().signal;
    const response = await target.fetch(URL_PATH, { method: 'POST', body: body(), signal });
    assert.equal((await response.json()).choices[0].message.content, text);
    await settle();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].signal, signal);
    assert.deepEqual([...bridge.results[0].titles.values()], ['문', '린', '사과']);
    bridge.setEnabled(false);
    assert.equal(target.fetch, original);
});

test('unrelated and unreadable requests pass through exactly as given', async () => {
    const seen = [];
    const target = { fetch: async (...args) => { seen.push(args); return reply('x'); } };
    const bridge = new AiTitleBridge({ target });
    bridge.setEnabled(true);
    const broken = { method: 'POST', body: '{<transcript messages=' };
    const other = { method: 'POST', body: body() };
    await target.fetch(URL_PATH, broken);
    await target.fetch('/api/chats/save', other);
    assert.equal(seen[0][1], broken);
    assert.equal(seen[1][1], other);
    await settle();
    assert.equal(bridge.results.length, 0);
});

test('failed summaries still fail for the caller and add no result', async () => {
    const target = { fetch: async () => { throw new Error('offline'); } };
    const bridge = new AiTitleBridge({ target });
    bridge.setEnabled(true);
    await assert.rejects(target.fetch(URL_PATH, { body: body() }), /offline/);
    bridge.setEnabled(false);
    target.fetch = async () => new Response('{"error":{"message":"429"}}', { status: 429 });
    bridge.setEnabled(true);
    assert.equal((await target.fetch(URL_PATH, { body: body() })).status, 429);
    await settle();
    assert.equal(bridge.results.length, 0);
});

test('switching off keeps a wrapper that another extension added later', async () => {
    const target = { fetch: async () => reply('x') };
    const bridge = new AiTitleBridge({ target });
    bridge.setEnabled(true);
    const ours = target.fetch;
    const theirs = (...args) => ours(...args);
    target.fetch = theirs;
    bridge.setEnabled(false);
    assert.equal(target.fetch, theirs);
    await target.fetch(URL_PATH, { body: body() });
    await settle();
    assert.equal(bridge.results.length, 0);
});
