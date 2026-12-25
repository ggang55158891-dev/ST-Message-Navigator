/**
 * AI-01 experiment: ask for message titles inside a summary request that the
 * "코끼리를 생각하지마" extension is sending anyway, so no second AI call is made.
 *
 * Only a request carrying that extension's numbered transcript is changed, and
 * only by appending one instruction. The reply is read from a clone and handed
 * back untouched. Nothing is saved, logged or sent anywhere else.
 */
export const TITLE_TAG = 'stmn_titles';
export const MAX_TITLE_LENGTH = 60;
const GENERATE_PATH = '/api/backends/chat-completions/generate';
const MAX_RESULTS = 20;

const TITLE_INSTRUCTION = `One more block, as an exception to the block list above: after the last block, add <${TITLE_TAG}> and close it with </${TITLE_TAG}>.
In it write one line for every message in the transcript, as "#number | title", using the number from that message's [#number] label.
Each title is a short phrase of at most 25 characters, in the language of the transcript, that says what happens in that message. No quotation marks.
Write every other block exactly as you would have without this one.`;

/** The numbered transcript of a summary request, or null for any other text. */
export function readTranscript(text) {
    if (typeof text !== 'string' || !text.includes('<episode>')) return null;
    const block = text.match(/<transcript messages="#(\d+)-#(\d+)">\n([\s\S]*)\n<\/transcript>/);
    if (!block) return null;
    const from = Number(block[1]);
    const to = Number(block[2]);
    const messages = new Map();
    let previous = -1;
    for (const line of block[3].matchAll(/^\[#(\d+)(?: ★)?\] (.*)$/gm)) {
        const index = Number(line[1]);
        // Labels only rise. A lower one is message text that looks like a label.
        if (index < from || index > to || index <= previous) continue;
        previous = index;
        messages.set(index, line[2].slice(0, 120));
    }
    return messages.size ? { from, to, messages } : null;
}

/** Adds the instruction to a chat-completion body. Returns null when it is not ours to touch. */
export function addTitleRequest(body) {
    if (typeof body !== 'string' || !body.includes('<transcript messages=')) return null;
    const data = JSON.parse(body);
    if (data.stream || !Array.isArray(data.messages)) return null;
    for (let i = data.messages.length - 1; i >= 0; i--) {
        const message = data.messages[i];
        const parts = typeof message?.content === 'string' ? [message]
            : Array.isArray(message?.content) ? message.content : [];
        for (const part of parts) {
            const key = part === message ? 'content' : 'text';
            const transcript = readTranscript(part?.[key]);
            if (!transcript) continue;
            part[key] += `\n\n${TITLE_INSTRUCTION}`;
            return { body: JSON.stringify(data), transcript };
        }
    }
    return null;
}

/** Text of a reply in the shapes SillyTavern's chat-completion backend returns. */
export function replyText(data) {
    const content = Array.isArray(data?.content) ? data.content
        : data?.choices?.[0]?.message?.content ?? data?.choices?.[0]?.text ??
            data?.message?.content ?? data?.text ?? '';
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    return content.map(part => typeof part?.text === 'string' ? part.text : '').join('\n');
}

/** Titles by message number. Lines for messages that were not sent are dropped. */
export function parseTitles(text, messages) {
    const titles = new Map();
    const source = String(text ?? '');
    const start = source.lastIndexOf(`<${TITLE_TAG}>`);
    if (start < 0) return titles;
    let block = source.slice(start + TITLE_TAG.length + 2);
    const end = block.indexOf(`</${TITLE_TAG}>`);
    // A reply cut off by the token limit ends mid-line, so its last line is not trusted.
    block = end >= 0 ? block.slice(0, end) : block.slice(0, Math.max(0, block.lastIndexOf('\n')));
    for (const line of block.split('\n')) {
        const match = line.match(/^\s*(?:[-*]\s*)?\[?#(\d+)\]?\s*[|｜:]\s*(.+?)\s*$/);
        if (!match) continue;
        const index = Number(match[1]);
        const title = match[2].replace(/^["'“”「『]+|["'“”」』]+$/g, '').trim();
        if (!title || !messages.has(index) || titles.has(index)) continue;
        titles.set(index, title.slice(0, MAX_TITLE_LENGTH));
    }
    return titles;
}

export class AiTitleBridge {
    constructor({ target = globalThis, onChange = () => {} } = {}) {
        this.target = target;
        this.onChange = onChange;
        this.enabled = false;
        this.results = [];
        this.original = null;
        this.wrapper = null;
    }

    setEnabled(value) {
        this.enabled = value === true;
        if (this.enabled) this.install();
        else this.uninstall();
    }

    install() {
        if (this.wrapper) return;
        const bridge = this;
        const original = this.target.fetch;
        this.original = original;
        this.wrapper = function (input, init) {
            const request = bridge.enabled ? bridge.prepare(input, init) : null;
            if (!request) return original.apply(this, arguments);
            const reply = original.call(this, input, { ...init, body: request.body });
            reply.then(response => bridge.collect(response, request.transcript), () => {});
            return reply;
        };
        this.target.fetch = this.wrapper;
    }

    uninstall() {
        // If another extension wrapped fetch after us, removing ours would drop
        // theirs too. In that case ours stays and passes everything through.
        if (!this.wrapper || this.target.fetch !== this.wrapper) return;
        this.target.fetch = this.original;
        this.original = null;
        this.wrapper = null;
    }

    prepare(input, init) {
        try {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : '';
            return url.endsWith(GENERATE_PATH) ? addTitleRequest(init?.body) : null;
        } catch {
            return null; // The summary matters more than the titles: send it unchanged.
        }
    }

    collect(response, transcript) {
        let copy;
        try { copy = response.clone(); } catch { return Promise.resolve(); }
        return copy.json().then(data => {
            // A failed request is retried by the summary extension; it is not a title result.
            if (!response.ok || data?.error) return;
            const titles = parseTitles(replyText(data), transcript.messages);
            this.results = [{ ...transcript, titles }, ...this.results].slice(0, MAX_RESULTS);
            this.onChange(this.results);
        }).catch(() => {});
    }

    clear() {
        this.results = [];
        this.onChange(this.results);
    }
}
