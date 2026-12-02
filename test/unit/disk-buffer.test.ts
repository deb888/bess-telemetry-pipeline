import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DiskBuffer } from '../../src/buffering/disk-buffer.js';

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

async function makeBuffer(maxFiles = 100_000): Promise<{ buffer: DiskBuffer<string>; dir: string }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bess-buffer-'));
  directories.push(dir);
  const buffer = new DiskBuffer<string>(dir, maxFiles);
  await buffer.init();
  return { buffer, dir };
}

describe('DiskBuffer', () => {
  it('appends, reads in order and acknowledges files', async () => {
    const { buffer } = await makeBuffer();
    await buffer.append(['a', 'b']);
    await buffer.append(['c']);
    expect(await buffer.pendingCount()).toBe(2);

    const first = await buffer.readBatch(1);
    expect(first).toHaveLength(1);
    expect(first[0]?.items).toEqual(['a', 'b']);
    await buffer.ack(first[0]!.id);
    expect(await buffer.pendingCount()).toBe(1);

    const rest = await buffer.readBatch(10);
    expect(rest.flatMap((entry) => entry.items)).toEqual(['c']);
  });

  it('ignores empty batches', async () => {
    const { buffer } = await makeBuffer();
    await buffer.append([]);
    expect(await buffer.pendingCount()).toBe(0);
  });

  it('drops corrupted segment files on read', async () => {
    const { buffer, dir } = await makeBuffer();
    await fs.writeFile(path.join(dir, '0000000000001-000000-corrupt.json'), '{not json');
    const entries = await buffer.readBatch(10);
    expect(entries).toHaveLength(0);
    expect(await buffer.pendingCount()).toBe(0);
  });

  it('throws when the file limit is reached', async () => {
    const { buffer } = await makeBuffer(1);
    await buffer.append(['a']);
    await expect(buffer.append(['b'])).rejects.toThrow(/full/);
  });
});
