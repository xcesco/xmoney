/**
 * The five semantic tones shared by the generic UI components (badges,
 * amounts, deltas). `neutral` is the default; `auto` lets a component
 * derive the tone from the value's sign.
 */
export type XmTone = 'neutral' | 'positive' | 'negative' | 'info' | 'warning';

/** Maps a tone to the design-token colour that carries it. */
export const TONE_TOKENS: Readonly<Record<XmTone, string>> = {
  neutral: 'text-muted',
  positive: 'positive',
  negative: 'negative',
  info: 'primary',
  warning: 'warning',
};

/** Sign-based tone for an arbitrary number (0 → neutral). */
export function toneFromSign(value: number | null): XmTone {
  if (value === null) return 'neutral';
  return value > 0 ? 'positive' : value < 0 ? 'negative' : 'neutral';
}