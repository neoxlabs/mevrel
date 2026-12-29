
import * as crypto from 'node:crypto';

const AEAD_VERSION = 'v1';
const AEAD_INFO = `neox-aead-${AEAD_VERSION}`;
const KEY_LEN = 32; /* AES-256 */
const NONCE_LEN = 12; /* GCM 标准 12B nonce */
const TAG_LEN = 16; /* GCM tag */

export const AEAD_CONTENT_TYPE = `application/x-neox-aead-${AEAD_VERSION}`;
export const AEAD_HEADER = 'X-Aead-Version';

let _cachedKey: Buffer | null = null;

function deriveAeadKey(rootSecret: string): Buffer {
  if (_cachedKey) return _cachedKey;
  _cachedKey = Buffer.from(
    crypto.hkdfSync('sha256', rootSecret, Buffer.alloc(0), AEAD_INFO, KEY_LEN),
  );
  return _cachedKey;
}

/**
 * 加密 JSON body 成 envelope.
 * @param rootSecret NEOX_HMAC_ROOT_SECRET (跟 HMAC 同源, 客户端 env / native module 提供)
 * @param plaintext JSON 字符串或可序列化对象
 * @returns base64(nonce || ciphertext || tag) — 直接作为 HTTP body 发
 */
export function encryptBody(rootSecret: string, plaintext: string | object): string {
  const json = typeof plaintext === 'string' ? plaintext : JSON.stringify(plaintext);
  const key = deriveAeadKey(rootSecret);
  const nonce = crypto.randomBytes(NONCE_LEN);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
  const enc = Buffer.concat([cipher.update(json, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([nonce, enc, tag]).toString('base64');
}

/**
 * 解密 envelope 回 JSON 字符串. 失败 (key 不对 / 被改 / 短) 抛 Error.
 * 服务端用; 客户端通常不需要 (除非 v2 反向加密响应).
 */
export function decryptBody(rootSecret: string, envelopeB64: string): string {
  const buf = Buffer.from(envelopeB64, 'base64');
  if (buf.length < NONCE_LEN + TAG_LEN) {
    throw new Error('aead envelope too short');
  }
  const nonce = buf.subarray(0, NONCE_LEN);
  const tag = buf.subarray(buf.length - TAG_LEN);
  const ciphertext = buf.subarray(NONCE_LEN, buf.length - TAG_LEN);
  const key = deriveAeadKey(rootSecret);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plain.toString('utf8');
}

/** 是否启用 — 等服务端支持后 export NEOX_BODY_AEAD=1 打开. */
export function isAeadEnabled(): boolean {
  return process.env.NEOX_BODY_AEAD === '1';
}

/** 测试用 — 清掉 key cache, 让 rootSecret 变更后重新派生. */
export function _resetAeadKeyCache(): void {
  _cachedKey = null;
}
