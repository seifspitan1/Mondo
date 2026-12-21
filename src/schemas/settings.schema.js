import { z } from 'zod';
import { safeUrl, firstError } from './common.js';

export { firstError };

function hasMeaningfulPath(parsedUrl) {
  return parsedUrl.pathname
    .split('/')
    .some((segment) => segment.length > 0 && segment !== '.' && segment !== '..');
}

export function isValidDiscordStudioUrl(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 1000) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false;
    if (!/^(?:discord\.gg|(?:www\.)?discord\.com)$/i.test(parsed.hostname)) return false;
    return hasMeaningfulPath(parsed);
  } catch {
    return false;
  }
}

export function isValidXStudioUrl(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 1000) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false;
    if (!/^(?:www\.)?(?:x|twitter)\.com$/i.test(parsed.hostname)) return false;
    return hasMeaningfulPath(parsed);
  } catch {
    return false;
  }
}

export const discordStudioUrlSchema = safeUrl.refine(
  (v) => !v || isValidDiscordStudioUrl(v),
  'Use a full Discord invite or profile link (for example, https://discord.gg/… or https://discord.com/users/…).'
);

export const xStudioUrlSchema = safeUrl.refine(
  (v) => !v || isValidXStudioUrl(v),
  'Use a full X or Twitter profile link (for example, https://x.com/handle).'
);

export const packageSchema = z.object({
  id: z.string().min(1).max(80),
  name: z.string().min(1).max(80),
  subtitle: z.string().max(180),
  price: z.string().min(1).max(100),
  cadence: z.string().max(80),
  features: z.array(z.string().min(1).max(200)).min(1).max(8),
  monthly: z.boolean(),
  highlighted: z.boolean()
});

export const settingsSchema = z.object({
  email: z.union([z.literal(''), z.email('Invalid email')]),
  discordUrl: discordStudioUrlSchema,
  xUrl: xStudioUrlSchema,
  tagline: z.string().min(5).max(250),
  packages: z.array(packageSchema).max(12),
  services: z
    .array(
      z.object({
        title: z.string().min(1).max(100),
        description: z.string().max(180),
        detail: z.string().max(600)
      })
    )
    .min(1)
    .max(6),
  faqs: z
    .array(
      z.object({
        question: z.string().min(1).max(200),
        answer: z.string().min(1).max(1500)
      })
    )
    .max(16)
});
