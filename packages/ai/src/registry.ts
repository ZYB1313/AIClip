import { AnthropicLlm } from './anthropic';
import { MockLlm, MockStt } from './mock';
import { OpenAiCompatibleLlm, OpenAiCompatibleStt } from './openai';
import type { LlmProvider, ProviderConfig, SttProvider, TaskRoute } from './types';

export interface AiSettings {
  providers: ProviderConfig[];
  /** task → provider id; missing or "mock" means the labelled mock provider */
  routes: Partial<Record<TaskRoute, string>>;
}

export const DEFAULT_AI_SETTINGS: AiSettings = {
  providers: [{ id: 'mock', kind: 'mock', label: '模拟服务（开发用）', models: { llm: 'rules-v1', vlm: 'rules-v1', stt: 'placeholder' } }],
  routes: { stt: 'mock', 'llm.plan': 'mock', 'llm.bulk': 'mock', vlm: 'mock' },
};

export type SecretLookup = (providerId: string) => Promise<string | null>;

export class AiGateway {
  constructor(private settings: AiSettings, private secret: SecretLookup) {}

  config(route: TaskRoute): ProviderConfig | undefined {
    const id = this.settings.routes[route] ?? 'mock';
    return this.settings.providers.find((p) => p.id === id);
  }

  async stt(): Promise<SttProvider> {
    const cfg = this.config('stt');
    if (!cfg || cfg.kind === 'mock') return new MockStt();
    if (cfg.kind !== 'openai-compatible') throw new Error(`provider ${cfg.id} (${cfg.kind}) has no speech-to-text endpoint`);
    return new OpenAiCompatibleStt(cfg, await this.key(cfg), cfg.models.stt ?? '');
  }

  async llm(route: Exclude<TaskRoute, 'stt'>): Promise<LlmProvider> {
    const cfg = this.config(route);
    if (!cfg || cfg.kind === 'mock') return new MockLlm(route === 'vlm' ? 'vision-rules-v1' : 'rules-v1');
    const model = (route === 'vlm' ? cfg.models.vlm : cfg.models.llm) ?? '';
    const key = await this.key(cfg);
    return cfg.kind === 'anthropic' ? new AnthropicLlm(cfg, key, model) : new OpenAiCompatibleLlm(cfg, key, model);
  }

  private async key(cfg: ProviderConfig): Promise<string> {
    const k = await this.secret(cfg.id);
    if (!k) throw new Error(`no API key stored for provider "${cfg.label}" — add it in 设置 → AI 服务`);
    return k;
  }
}
