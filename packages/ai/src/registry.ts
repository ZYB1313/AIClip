import { AnthropicLlm } from './anthropic';
import { MockEmbed, MockLlm, MockStt, MockTts } from './mock';
import { GlmAsrStt, OpenAiCompatibleEmbed, OpenAiCompatibleLlm, OpenAiCompatibleStt, OpenAiCompatibleTts } from './openai';
import { sttDialectOf, type EmbedProvider, type LlmProvider, type ProviderConfig, type SttProvider, type TaskRoute, type TtsProvider } from './types';

export interface AiSettings {
  providers: ProviderConfig[];
  /** task → provider id; missing or "mock" means the labelled mock provider */
  routes: Partial<Record<TaskRoute, string>>;
}

export const DEFAULT_AI_SETTINGS: AiSettings = {
  providers: [{ id: 'mock', kind: 'mock', label: '模拟服务（开发用）', models: { llm: 'rules-v1', vlm: 'rules-v1', stt: 'placeholder' } }],
  routes: { stt: 'mock', tts: 'mock', 'llm.plan': 'mock', 'llm.bulk': 'mock', vlm: 'mock', embed: 'mock' },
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
    const key = await this.key(cfg);
    return sttDialectOf(cfg) === 'glm' ? new GlmAsrStt(cfg, key, cfg.models.stt ?? '') : new OpenAiCompatibleStt(cfg, key, cfg.models.stt ?? '');
  }

  async tts(): Promise<TtsProvider> {
    const cfg = this.config('tts');
    if (!cfg || cfg.kind === 'mock') return new MockTts();
    if (cfg.kind !== 'openai-compatible') throw new Error(`provider ${cfg.id} (${cfg.kind}) has no text-to-speech endpoint`);
    return new OpenAiCompatibleTts(cfg, await this.key(cfg), cfg.models.tts ?? '', cfg.ttsVoice ?? '');
  }

  async embed(): Promise<EmbedProvider> {
    const cfg = this.config('embed');
    if (!cfg || cfg.kind === 'mock') return new MockEmbed();
    if (cfg.kind !== 'openai-compatible') throw new Error(`provider ${cfg.id} (${cfg.kind}) has no embeddings endpoint`);
    return new OpenAiCompatibleEmbed(cfg, await this.key(cfg), cfg.models.embed ?? '');
  }

  async llm(route: Exclude<TaskRoute, 'stt' | 'tts' | 'embed'>): Promise<LlmProvider> {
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
