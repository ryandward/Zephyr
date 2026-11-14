/**
 * Encrypts the secrets the database holds. A sealed value is AES-256-GCM under the service's one key,
 * with a fresh nonce each time, and it is bound to a context the caller names: opening it under any
 * other context fails, so a sealed token copied into another owner's row or another column cannot be
 * read back. A value that was altered, or sealed under another key, fails the same way, by throwing.
 *
 * @module
 */
import { createCipheriv, createDecipheriv, randomBytes, type KeyObject } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

export type Sealer = {
  readonly seal: (context: string, plaintext: string) => Uint8Array;
  readonly open: (context: string, sealed: Uint8Array) => string;
};

export const sealerOf = (key: KeyObject): Sealer => ({
  seal: (context, plaintext) => {
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv(ALGORITHM, key, nonce, { authTagLength: TAG_BYTES });
    cipher.setAAD(Buffer.from(context, 'utf8'));
    const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), body]);
  },
  open: (context, sealed) => {
    const bytes = Buffer.from(sealed);
    const decipher = createDecipheriv(ALGORITHM, key, bytes.subarray(0, NONCE_BYTES), {
      authTagLength: TAG_BYTES,
    });
    decipher.setAAD(Buffer.from(context, 'utf8'));
    decipher.setAuthTag(bytes.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES));
    const body = bytes.subarray(NONCE_BYTES + TAG_BYTES);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
  },
});
