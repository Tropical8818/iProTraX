import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Config } from '../config';

const { createMock, getConfigMock } = vi.hoisted(() => ({
    createMock: vi.fn(),
    getConfigMock: vi.fn(),
}));

vi.mock('openai', () => {
    return {
        default: vi.fn().mockImplementation(() => ({
            chat: {
                completions: {
                    create: createMock,
                },
            },
        })),
    };
});

vi.mock('../config', () => ({
    getConfig: getConfigMock,
}));

import { resolveDefaultModel, clampMaxTokens, chat } from './client';

describe('ai client', () => {
    const baseConfig: Config = {
        products: [],
        activeProductId: 'default',
        aiProvider: 'ollama',
        openaiModel: 'gpt-4o-mini',
        ollamaUrl: 'http://localhost:11434/v1',
        ollamaModel: 'gemma4:latest',
        deepseekModel: 'deepseek-chat',
        deepseekApiKey: 'sk-valid-test-key',
        openAIApiKey: 'sk-...',
    };

    beforeEach(() => {
        vi.clearAllMocks();
        getConfigMock.mockReturnValue(baseConfig);
        delete process.env.OPENAI_API_KEY;
        delete process.env.DEEPSEEK_API_KEY;
    });

    describe('resolveDefaultModel', () => {
        it('resolves model per provider', () => {
            expect(resolveDefaultModel('openai', baseConfig)).toBe('gpt-4o-mini');
            expect(resolveDefaultModel('ollama', baseConfig)).toBe('gemma4:latest');
            expect(resolveDefaultModel('deepseek', baseConfig)).toBe('deepseek-chat');
        });
    });

    describe('clampMaxTokens', () => {
        it('clamps deepseek-chat to 8192 and deepseek-reasoner to 65536', () => {
            expect(clampMaxTokens('deepseek', 'deepseek-chat', 40000)).toBe(8192);
            expect(clampMaxTokens('deepseek', 'deepseek-reasoner', 80000)).toBe(65536);
            expect(clampMaxTokens('deepseek', 'deepseek-chat', 0)).toBe(1);
            expect(clampMaxTokens('openai', 'gpt-4o-mini', 40000)).toBe(40000);
        });
    });

    describe('chat', () => {
        it('rejects placeholder sk-... OpenAI API key', async () => {
            await expect(
                chat([{ role: 'user', content: 'hi' }], { provider: 'openai' })
            ).rejects.toThrow('OpenAI API key not configured');
            expect(createMock).not.toHaveBeenCalled();
        });

        it('clamps max_tokens and forwards AbortSignal when overriding provider to deepseek', async () => {
            createMock.mockResolvedValueOnce({
                choices: [{ message: { content: 'ok' } }],
            });

            const res = await chat([{ role: 'user', content: 'hi' }], {
                provider: 'deepseek',
                model: 'deepseek-chat',
                maxTokens: 40000,
            });

            expect(res).toBe('ok');
            expect(createMock).toHaveBeenCalledWith(
                expect.objectContaining({
                    model: 'deepseek-chat',
                    max_tokens: 8192,
                }),
                expect.objectContaining({
                    signal: expect.any(AbortSignal),
                })
            );
        });
    });
});
