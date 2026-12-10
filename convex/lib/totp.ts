"use node";

import { createHmac, timingSafeEqual } from "node:crypto";

export const totpAlphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function decodeSecret(secret: string) {
  if (!/^[A-Z2-7]{32,104}$/.test(secret)) return null;
  const bytes: number[] = [];
  let value = 0;
  let bits = 0;
  for (const letter of secret) {
    value = (value << 5) | totpAlphabet.indexOf(letter);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push(value >>> bits & 255);
      value &= (1 << bits) - 1;
    }
  }
  return value === 0 ? Buffer.from(bytes) : null;
}

export function matchingTotpStep(secret: string, code: string, now: number): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const key = decodeSecret(secret);
  if (!key) return null;
  const current = Math.floor(now / 30_000);
  const received = Buffer.from(code);
  for (const step of [current, current - 1, current + 1]) {
    if (step < 0) continue;
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(step));
    const digest = createHmac("sha1", key).update(counter).digest();
    const offset = digest[digest.length - 1] & 15;
    const value = (digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
    if (timingSafeEqual(received, Buffer.from(String(value).padStart(6, "0")))) return step;
  }
  return null;
}
