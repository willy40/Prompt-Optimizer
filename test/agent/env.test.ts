import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildAgentEnv } from '../../src/agent';

test('removes secrets and parent session variables case-insensitively', () => {
  const env = {
    anthropic_api_key: 'a',
    Claude_Code_OAuth_Token1: 'b',
    AZURE_OPENAI_KEY: 'c',
    OPENAI_KEY: 'c2',
    azure_openai_endpoint: 'd',
    OPENAI_API_KEY: 'e',
    openai_endpoint: 'f',
    CLAUDECODE: '1',
    CLAUDE_PID: '2',
    CLAUDE_CODE_SESSION_ID: '3',
    CLAUDE_CODE_CHILD_SESSION: '4',
    CLAUDE_CODE_ENTRYPOINT: '5',
    claude_code_messaging_token: '6',
  };
  assert.deepEqual(buildAgentEnv(env), {});
});

test('keeps user configuration and does not change the input', () => {
  const env = {
    Path: 'p',
    CLAUDE_CONFIG_DIR: 'c',
    CLAUDE_CODE_OAUTH_TOKEN: 't',
    CLAUDE_CODE_GIT_BASH_PATH: 'g',
    CLAUDE_CODE_SUBAGENT_MODEL: 'm',
  };
  const input = { ...env, ANTHROPIC_API_KEY: 'a' };
  assert.deepEqual(buildAgentEnv(input), env);
  assert.equal(input.ANTHROPIC_API_KEY, 'a');
});
