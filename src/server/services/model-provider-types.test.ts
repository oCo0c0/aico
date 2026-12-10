import {describe, expect, it} from 'vitest';
import {inferProtocol} from './model-provider-types.js';

describe('inferProtocol（旧记录协议推断）', () => {
    it('kind=claude → anthropic', () => {
        expect(inferProtocol('claude')).toBe('anthropic');
    });
    it('kind=pi → pi-native', () => {
        expect(inferProtocol('pi')).toBe('pi-native');
    });
    it('kind=custom（历史全部为 Anthropic 兼容）→ anthropic', () => {
        expect(inferProtocol('custom')).toBe('anthropic');
    });
    it('kind=codex → undefined（引擎自有账号体系，无通用协议）', () => {
        expect(inferProtocol('codex')).toBeUndefined();
    });
});
