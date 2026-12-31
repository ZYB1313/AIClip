// Anthropic adapter (official SDK). The model id is a user setting; nothing is hard-coded.
import Anthropic from '@anthropic-ai/sdk';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { dispatcherFor } from './http';
import { parseWith, repairPrompt } from './json';
import { emptyUsage, type AiResult, type JsonRequest, type LlmProvider, type ProviderConfig } from './types';

const mimeOf = (p: string): 'image/png' | 'image/webp' | 'image/jpeg' => (p.endsWith('.png') ? 'image/png' : p.endsWith('.webp') ? 'image/webp' : 'image/jpeg');

export class AnthropicLlm implements LlmProvider {
  readonly mock = false;
  readonly id: string;
  private client: Anthropic;
  private structured = true;
  constructor(cfg: ProviderConfig, apiKey: string, readonly model: string) {
    this.id = cfg.id;
    if (!model) throw new Error(`provider ${cfg.id}: no model configured`);
    const dispatcher = dispatcherFor(cfg.httpProxy);
    this.client = new Anthropic({
      apiKey,
      ...(cfg.baseUrl ? { baseURL: cfg.baseUrl } : {}),
      ...(dispatcher ? { fetchOptions: { dispatcher } as never } : {}),
    });
  }

  async completeJson<T>(req: JsonRequest<T>): Promise<AiResult<T>> {
    const usage = emptyUsage();
    const content: Anthropic.ContentBlockParam[] = [];
    for (const img of req.images ?? []) {
      if (img.label) content.push({ type: 'text', text: img.label });
      content.push({ type: 'image', source: { type: 'base64', media_type: img.mime ?? mimeOf(img.path), data: readFileSync(img.path).toString('base64') } });
      usage.images++;
    }
    content.push({ type: 'text', text: req.prompt });
    const messages: Anthropic.MessageParam[] = [{ role: 'user', content }];
    let schemaJson: Record<string, unknown> | null = null;
    try {
      schemaJson = z.toJSONSchema(req.schema, { target: 'draft-2020-12', io: 'output', unrepresentable: 'any' }) as Record<string, unknown>;
      delete schemaJson.$schema;
    } catch {
      schemaJson = null;
    }

    for (let attempt = 0; attempt < 3; attempt++) {
      let response: Anthropic.Message;
      try {
        response = await this.client.messages.create({
          model: this.model,
          max_tokens: req.maxTokens ?? 16000,
          system: `${req.system}\nReply with a single JSON object only.`,
          messages,
          ...(this.structured && schemaJson ? { output_config: { format: { type: 'json_schema', schema: schemaJson } } } : {}),
        });
      } catch (e) {
        // A schema the structured-output feature rejects: fall back to prompt + validation.
        if (e instanceof Anthropic.BadRequestError && this.structured && schemaJson) {
          this.structured = false;
          continue;
        }
        throw e;
      }
      usage.calls++;
      usage.tokensIn += response.usage.input_tokens;
      usage.tokensOut += response.usage.output_tokens;
      if (response.stop_reason === 'refusal') throw new Error(`${req.task}: the model declined the request (${response.stop_details?.category ?? 'no category'})`);
      if ((response.stop_reason as string) === 'schema_enforcement_failed') continue;
      const text = response.content.filter((b): b is Anthropic.TextBlock => b.type === 'text').map((b) => b.text).join('');
      const parsed = parseWith(req.schema, text);
      if (parsed.ok) return { data: parsed.data, usage, source: { provider: this.id, model: this.model, mock: false } };
      messages.push({ role: 'assistant', content: text }, { role: 'user', content: repairPrompt(parsed.error) });
    }
    throw new Error(`${req.task}: model output failed validation`);
  }
}
