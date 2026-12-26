import type { AzureKeyStore } from '../types';

/** The part of `vscode.SecretStorage` that the key store needs. */
export interface SecretStorageLike {
  get(k: string): PromiseLike<string | undefined>;
  store(k: string, v: string): PromiseLike<void>;
  delete(k: string): PromiseLike<void>;
}

const SECRET_NAME = 'promptOptimizer.azureApiKey';

export function createAzureKeyStore(secrets: SecretStorageLike, env: NodeJS.ProcessEnv = process.env): AzureKeyStore {
  const clear = async (): Promise<void> => {
    await secrets.delete(SECRET_NAME);
  };
  return {
    async get() {
      const stored = (await secrets.get(SECRET_NAME))?.trim();
      return stored || env.AZURE_OPENAI_KEY?.trim() || undefined;
    },
    async set(key) {
      const value = key.trim();
      if (value === '') await clear();
      else await secrets.store(SECRET_NAME, value);
    },
    clear,
  };
}
