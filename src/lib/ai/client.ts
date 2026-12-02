import OpenAI from 'openai';
import { getConfig, Config } from '../config';

export type AIProvider = 'openai' | 'ollama' | 'deepseek';

/** Resolve the configured default model for a given AI provider. */
export function resolveDefaultModel(provider: AIProvider, config: Config = getConfig()): string {
    switch (provider) {
        case 'ollama':
            return config.ollamaModel || 'llama3.1';
        case 'deepseek':
            return config.deepseekModel || 'deepseek-chat';
        case 'openai':
        default:
            return config.openaiModel || 'gpt-4o-mini';
    }
}

export function clampMaxTokens(provider: AIProvider, model: string, maxTokens: number): number {
    const safeMin = Math.max(1, maxTokens);
    if (provider === 'deepseek') {
        const limit = model === 'deepseek-reasoner' ? 65536 : 8192;
        return Math.min(safeMin, limit);
    }
    return safeMin;
}

// Get OpenAI client based on configuration (OpenAI, Ollama, or DeepSeek)
function getOpenAI(providerOverride?: AIProvider): OpenAI {
    const config = getConfig();
    const provider = providerOverride || config.aiProvider || 'openai';

    if (provider === 'ollama') {
        // Ollama local instance
        const baseURL = config.ollamaUrl || 'http://localhost:11434/v1';
        return new OpenAI({
            baseURL,
            apiKey: 'ollama', // Required by SDK but unused by Ollama
            dangerouslyAllowBrowser: true // Sometimes needed for local dev
        });
    }

    // DeepSeek (China mainland friendly)
    if (provider === 'deepseek') {
        const apiKey = (config.deepseekApiKey || process.env.DEEPSEEK_API_KEY || '').trim();
        if (!apiKey || apiKey === 'sk-...' || apiKey.includes('your-')) {
            throw new Error('DeepSeek API key not configured. Set it in Settings or DEEPSEEK_API_KEY env var.');
        }
        return new OpenAI({
            baseURL: 'https://api.deepseek.com',
            apiKey
        });
    }

    // Default: OpenAI Cloud
    const apiKey = (config.openAIApiKey || process.env.OPENAI_API_KEY || '').trim();
    if (!apiKey || apiKey === 'sk-...' || apiKey.includes('your-')) {
        throw new Error('OpenAI API key not configured');
    }
    return new OpenAI({ apiKey });
}

// Helper for chat completions
export async function chat(
    messages: OpenAI.Chat.ChatCompletionMessageParam[],
    options?: {
        model?: string;
        temperature?: number;
        maxTokens?: number;
        provider?: AIProvider;
    }
) {
    const config = getConfig();
    const effectiveProvider: AIProvider = options?.provider || config.aiProvider || 'openai';
    const openai = getOpenAI(effectiveProvider);

    const model = options?.model || resolveDefaultModel(effectiveProvider, config);

    // OPTIMIZATION: Different token limits for different providers
    // Ollama local models need more tokens for comprehensive responses
    const rawMaxTokens = options?.maxTokens || (effectiveProvider === 'ollama' ? 4000 : 1000);
    const maxTokens = clampMaxTokens(effectiveProvider, model, rawMaxTokens);

    // Debug logging for Ollama
    if (effectiveProvider === 'ollama') {
        console.log('[Ollama] Using model:', model);
        console.log('[Ollama] Context size:', JSON.stringify(messages).length, 'chars');
        console.log('[Ollama] Max tokens:', maxTokens);
    }

    // Add timeout to prevent hanging requests (especially for Ollama)
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 60000); // 60 second timeout

    try {
        const response = await openai.chat.completions.create({
            model,
            messages,
            temperature: options?.temperature ?? 0.7,
            max_tokens: maxTokens,
        }, { signal: controller.signal });

        clearTimeout(timeout);
        return response.choices[0]?.message?.content || '';
    } catch (error: any) {
        clearTimeout(timeout);

        // Better error messages for common Ollama issues
        if (error.name === 'AbortError') {
            throw new Error('AI request timed out after 60 seconds. Local model may be slow or unresponsive. Try a smaller model or reduce context size.');
        }
        if (effectiveProvider === 'ollama' && (error.message?.includes('connect') || error.message?.includes('ECONNREFUSED'))) {
            const url = config.ollamaUrl || 'http://localhost:11434/v1';
            throw new Error(`Cannot connect to Ollama at ${url}. Please ensure Ollama is running.`);
        }
        if (error.message?.includes('model') && error.message?.includes('not found')) {
            throw new Error(`Model "${model}" not found. Please pull it with: ollama pull ${model}`);
        }

        console.error('[AI Client] Error:', error);
        throw error;
    }
}

// Stream chat for real-time responses
export async function* streamChat(
    messages: OpenAI.Chat.ChatCompletionMessageParam[],
    options?: {
        model?: string;
        temperature?: number;
        provider?: AIProvider;
    }
) {
    const config = getConfig();
    const effectiveProvider: AIProvider = options?.provider || config.aiProvider || 'openai';
    const openai = getOpenAI(effectiveProvider);

    const model = options?.model || resolveDefaultModel(effectiveProvider, config);

    // Unified configuration for both Cloud and Local AI
    // User requested identical configuration for both
    const maxTokens = clampMaxTokens(effectiveProvider, model, 4000);

    // Debug logging
    console.log(`[AI Stream] Provider: ${effectiveProvider}, Model: ${model}, MaxTokens: ${maxTokens}`);

    // Add timeout controller (60s)
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 60000);

    try {
        const stream = await openai.chat.completions.create({
            model,
            messages,
            temperature: options?.temperature ?? 0.7,
            max_tokens: maxTokens,
            stream: true,
        }, { signal: controller.signal });

        clearTimeout(timeoutId);

        for await (const chunk of stream) {
            const content = chunk.choices[0]?.delta?.content;
            if (content) {
                yield content;
            }
        }
    } catch (error: any) {
        clearTimeout(timeoutId);
        console.error('[AI Stream] Error:', error);

        if (error.name === 'AbortError') {
            yield 'Error: AI request timed out (60s). Please try again or check your model configuration.';
        } else if (error.message?.includes('connect') || error.message?.includes('ECONNREFUSED')) {
            yield 'Error: Cannot connect to AI service. If using Ollama, ensure it is running.';
        } else {
            yield `Error: ${error.message || 'Stream failed'}`;
        }
    }
}

export default getOpenAI;
