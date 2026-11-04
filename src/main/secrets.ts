import { safeStorage } from 'electron';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export type SecretValues = Record<string, string>;

export class SecretStorageUnavailableError extends Error {
  constructor() {
    super('Secure credential storage is unavailable on this Windows session');
    this.name = 'SecretStorageUnavailableError';
  }
}

export class SecretStore {
  private readonly allowedKeys: ReadonlySet<string>;

  constructor(
    private readonly path: string,
    allowedKeys: readonly string[],
  ) {
    if (!allowedKeys.length || allowedKeys.some((key) => !/^[a-z][a-zA-Z0-9]*$/.test(key))) {
      throw new Error('SecretStore requires explicit camelCase secret keys');
    }
    this.allowedKeys = new Set(allowedKeys);
  }

  async load(): Promise<SecretValues> {
    this.assertAvailable();
    let encrypted: Buffer;
    try {
      encrypted = await readFile(this.path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw error;
    }

    let decrypted: string;
    try {
      decrypted = safeStorage.decryptString(encrypted);
    } catch {
      throw new Error('Stored credentials could not be decrypted for this Windows user');
    }

    let value: unknown;
    try {
      value = JSON.parse(decrypted) as unknown;
    } catch {
      throw new Error('Stored credentials are corrupt');
    }
    return this.validate(value);
  }

  async update(patch: Record<string, string | undefined>): Promise<void> {
    this.assertAvailable();
    // Never overwrite an existing encrypted key store when decryption or
    // parsing fails. Doing so could silently destroy the user's other API key.
    const current = await this.load();
    for (const [key, value] of Object.entries(patch)) {
      if (!this.allowedKeys.has(key)) throw new Error(`Unsupported secret key: ${key}`);
      if (value === undefined || value.trim() === '') {
        delete current[key];
      } else {
        if (value.length > 16_384) throw new Error(`Secret ${key} is too long`);
        current[key] = value.trim();
      }
    }
    await this.persist(current);
  }

  async clear(): Promise<void> {
    this.assertAvailable();
    await this.persist({});
  }

  private assertAvailable(): void {
    if (!safeStorage.isEncryptionAvailable()) throw new SecretStorageUnavailableError();
  }

  private validate(value: unknown): SecretValues {
    if (!isRecord(value)) throw new Error('Stored credentials are corrupt');
    const result: SecretValues = {};
    for (const [key, secret] of Object.entries(value)) {
      if (!this.allowedKeys.has(key) || typeof secret !== 'string' || !secret || secret.length > 16_384) {
        throw new Error('Stored credentials are corrupt');
      }
      result[key] = secret;
    }
    return result;
  }

  private async persist(value: SecretValues): Promise<void> {
    const plaintext = JSON.stringify(value);
    const encrypted = safeStorage.encryptString(plaintext);
    await mkdir(dirname(this.path), { recursive: true });
    const tempPath = `${this.path}.tmp`;
    await writeFile(tempPath, encrypted, { mode: 0o600 });
    await rename(tempPath, this.path);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
