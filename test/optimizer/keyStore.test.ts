import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createAzureKeyStore } from '../../src/optimizer';

function secrets() {
  const values = new Map<string, string>();
  return {
    values,
    get: async (k: string) => values.get(k),
    store: async (k: string, v: string) => void values.set(k, v),
    delete: async (k: string) => void values.delete(k),
  };
}

describe('AzureKeyStore', () => {
  it('prefers SecretStorage over OPENAI_API_KEY and falls back after clear', async () => {
    const storage = secrets();
    const store = createAzureKeyStore(storage, { OPENAI_API_KEY: 'from-env' });
    assert.equal(await store.get(), 'from-env');
    await store.set('  stored \n');
    assert.equal(await store.get(), 'stored');
    await store.clear();
    assert.equal(await store.get(), 'from-env');
    assert.equal(storage.values.size, 0);
  });

  it('returns undefined with no key, and treats an empty key as clear', async () => {
    const storage = secrets();
    const store = createAzureKeyStore(storage, { OPENAI_API_KEY: '' });
    await store.set('x');
    await store.set('   ');
    assert.equal(storage.values.size, 0);
    assert.equal(await store.get(), undefined);
  });

  it('does not read the old key names', async () => {
    const store = createAzureKeyStore(secrets(), { AZURE_OPENAI_KEY: 'old', OPENAI_KEY: 'old' });
    assert.equal(await store.get(), undefined);
  });
});
