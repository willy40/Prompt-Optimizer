import type { ChatControllerDeps } from '../../src/panel/controller';

/** Controller tests that do not touch files. */
export const noFiles: ChatControllerDeps['files'] = {
  root: () => undefined,
  list: async () => [],
  openFiles: () => [],
  isFile: async () => false,
  pick: async () => undefined,
  show: async () => {},
  notify: () => {},
};
