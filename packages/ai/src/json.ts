import type { ZodType } from 'zod';

/** Pull the first JSON object/array out of a model reply (tolerates ```json fences and prose). */
export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = (fenced ? fenced[1] : text).trim();
  try {
    return JSON.parse(body);
  } catch {
    const start = body.search(/[[{]/);
    const end = Math.max(body.lastIndexOf('}'), body.lastIndexOf(']'));
    if (start >= 0 && end > start) return JSON.parse(body.slice(start, end + 1));
    throw new Error('reply contained no JSON');
  }
}

export type ParseOutcome<T> = { ok: true; data: T } | { ok: false; error: string };

export function parseWith<T>(schema: ZodType<T>, text: string): ParseOutcome<T> {
  let raw: unknown;
  try {
    raw = extractJson(text);
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
  const r = schema.safeParse(raw);
  if (r.success) return { ok: true, data: r.data };
  return { ok: false, error: r.error.issues.slice(0, 8).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ') };
}

export const repairPrompt = (error: string) =>
  `Your previous reply did not match the required JSON schema: ${error}\nReply again with only the corrected JSON object.`;
