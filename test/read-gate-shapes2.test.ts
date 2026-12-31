// Token shapes the net missed (security review S12): each one is withheld, and a plain sentence next to the same prefix is not.
import { describe, expect, it } from 'vitest';
import { gateText } from '../src/lib/read-gate.ts';

const hex = (n: number): string => 'a1b2c3d4e5f60718'.repeat(Math.ceil(n / 16)).slice(0, n);
const alnum = (n: number): string => 'Ab3Xy9Qz7K'.repeat(Math.ceil(n / 10)).slice(0, n);

const SECRETS: [string, string][] = [
  ['Hugging Face', `see hf_${alnum(34)} ok`],
  ['Stripe sk_test', `key sk_test_${alnum(24)}`],
  ['Stripe rk_test', `key rk_test_${alnum(24)}`],
  ['SendGrid', `SG.${alnum(22)}.${alnum(43)}`],
  ['Shopify shpat', `shpat_${hex(32)}`],
  ['Shopify shpca', `shpca_${hex(32)}`],
  ['Shopify shppa', `shppa_${hex(32)}`],
  ['Google OAuth', `ya29.${alnum(40)}`],
  ['DigitalOcean', `dop_v1_${hex(64)}`],
  ['Azure AccountKey', `DefaultEndpointsProtocol=https;AccountName=x;AccountKey=${alnum(60)}+/==`],
  ['Discord webhook', `https://discord.com/api/webhooks/123456789012345678/${alnum(60)}`],
  ['Discord app webhook', `https://discordapp.com/api/webhooks/123456789012345678/${alnum(60)}`],
  ['Authorization Token', 'Authorization: Token abcdef123456'],
  ['Authorization ApiKey', 'Authorization: ApiKey abcdef123456'],
  ['Authorization Digest', 'Authorization: Digest username="u", realm="r"'],
];

describe('the secret net: shapes added for S12', () => {
  it.each(SECRETS)('%s is withheld', (_name, text) => {
    expect(gateText(`some notes\n${text}\nmore`).finding).not.toBeNull();
  });
  it('ordinary text with similar words is not withheld', () => {
    for (const t of ['the hf_ prefix is for Hugging Face', 'use sk_test_ keys in tests', 'SG.x is short', 'ya29. alone', 'Authorization: Bearer-less header notes', 'a discord webhook url looks like discord.com/api/webhooks/ID/TOKEN']) {
      expect(gateText(t).finding, t).toBeNull();
    }
  });
});
