// Trust kernel: sensitive-data redaction, memory policy, and consent before anything durable is stored.
import { settings } from './settings.js';

// Same patterns as trainer/schemas.py.
const SENSITIVE = [
  [/\b(?:gsk_|sk-or-|sk-ant-|csk-|AIza|ghp_|xox[bp]-)[A-Za-z0-9_-]{12,}/g, '[KEY]'],
  [/\b(?:password|passcode|pwd|otp|pin)\b\s*(?:is|:|=)?\s*\S+/gi, '[SECRET]'],
  [/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[EMAIL]'],
  [/(?<!\d)(?:\+?91[\s-]?)?[6-9]\d{9}(?!\d)/g, '[PHONE]'],
  [/(?<!\d)\d{4}[\s-]?\d{4}[\s-]?\d{4}(?:[\s-]?\d{4})?(?!\d)/g, '[NUMBER]'],
];
export function redact(text) {
  let s = String(text);
  for (const [re, rep] of SENSITIVE) s = s.replace(re, rep);
  return s;
}
export const hasSensitive = (text) => SENSITIVE.some(([re]) => { re.lastIndex = 0; const hit = re.test(String(text)); re.lastIndex = 0; return hit; });

// Topics that are never stored as facts unless the user explicitly says "remember".
const NEVER_INFER = /\b(?:health|medical|medicine|diagnos|depress|anxiety|therapy|religio|caste|politic|sexual|pregnan|salary|debt|loan|bank|aadhaar|pan card|passport number|address)\b/i;
export const mayInfer = (text) => !NEVER_INFER.test(text) && !hasSensitive(text);

// off: nothing persists beyond this tab. progress (default): learning evidence and approved facts; chat forgotten
// when the tab closes. full: chat history kept for `retentionDays`, then deleted automatically.
export const memoryMode = () => settings.get().memoryMode || 'progress';
export const keepsMessages = () => memoryMode() === 'full';
export const keepsEvidence = () => memoryMode() !== 'off';
export const retentionMs = () => Math.max(1, Number(settings.get().retentionDays) || 30) * 864e5;
