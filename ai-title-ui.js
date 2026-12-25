/** AI-01 experiment panel. Results stay in memory; no title is written to a chat. */
import { AiTitleBridge } from './ai-title-bridge.js';

export function installAiTitleSettings(container) {
    const create = (tag, text = '', className = '') => {
        const node = document.createElement(tag);
        if (text) node.textContent = text;
        if (className) node.className = className;
        return node;
    };
    const details = create('details', '', 'stmn-ai-titles');
    details.id = 'stmn-ai-titles';
    details.append(create('summary', 'AI 메시지 제목 (실험)'));
    const body = create('div', '', 'stmn-ai-titles-body');
    const label = create('label', '', 'stmn-diagnostics-toggle');
    const toggle = create('input');
    toggle.type = 'checkbox';
    toggle.id = 'stmn-ai-titles-enabled';
    label.append(toggle, document.createTextNode(' 요약할 때 메시지 제목도 함께 받기'));
    const status = create('p', '', 'stmn-ai-titles-status');
    status.setAttribute('role', 'status');
    const list = create('div', '', 'stmn-ai-titles-results');
    const clear = create('button', '결과 지우기');
    clear.type = 'button';

    const render = results => {
        clear.hidden = !results.length;
        status.textContent = results.length ? ''
            : toggle.checked ? '켜졌습니다. 코끼리에서 압축을 실행하면 받은 제목이 여기에 나타납니다.'
                : '꺼져 있습니다.';
        list.replaceChildren(...results.map(result => {
            const section = create('section');
            section.append(create('strong', '#' + result.from + '~#' + result.to + ' · 메시지 ' +
                result.messages.size + '개 중 제목 ' + result.titles.size + '개'));
            const rows = create('ol');
            for (const [index, excerpt] of result.messages) {
                const row = create('li');
                row.append(create('b', '#' + index + ' ' + (result.titles.get(index) || '(제목을 받지 못함)')),
                    create('small', excerpt));
                rows.append(row);
            }
            section.append(rows);
            return section;
        }));
    };
    const bridge = new AiTitleBridge({ onChange: render });
    toggle.addEventListener('change', () => {
        bridge.setEnabled(toggle.checked);
        render(bridge.results);
    });
    clear.addEventListener('click', () => bridge.clear());
    body.append(
        create('p', "'코끼리를 생각하지마'가 요약을 요청할 때 제목 요청을 함께 보냅니다. AI 호출 횟수는 늘지 않습니다."),
        create('p', '실험 단계라 받은 제목을 보여주기만 하고 채팅에 저장하지 않습니다. 새로고침하면 꺼지고 결과도 사라집니다.'),
        label, status, list, clear);
    details.append(body);
    container.append(details);
    render(bridge.results);
    return bridge;
}
