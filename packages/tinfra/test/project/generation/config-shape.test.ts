import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { checkProjects, introspectProject } from 'tinfra/project';

it.each([
  { shape: 'host and session on the project itself', members: 'host: noop, session: noop' },
  { shape: 'a runtime without its operations', members: 'runtime: {}' },
])('refuses a config with $shape before using it', async ({ members }) => {
  const root = await mkdtemp(join(tmpdir(), 'tinfra-config-shape-'));
  try {
    await writeFile(join(root, 'package.json'), '{"type":"module"}');
    await writeFile(
      join(root, 'tinfra.config.ts'),
      `const noop = () => ({});
      export default {
        use: noop, bind: noop, with: noop, start: noop,
        sources: noop, generators: noop, webBinding: noop,
        ${members},
      };`,
    );
    await expect(checkProjects({ cwd: root })).rejects.toThrow('Legacy config was removed');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('fails with what the config threw, also when its `cause` is a getter that throws', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tinfra-config-getter-'));
  try {
    await writeFile(join(root, 'package.json'), '{"type":"module"}');
    await writeFile(
      join(root, 'tinfra.config.ts'),
      `const error = new Error('boom');
      Object.defineProperty(error, 'cause', { get() { throw new Error('a getter ran'); } });
      throw error;`,
    );
    // `introspect` also tries the second loader, which asks what the first failure was.
    await expect(introspectProject({ cwd: root, name: 'db', check: true })).rejects.toMatchObject({
      cause: { message: 'boom' },
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
