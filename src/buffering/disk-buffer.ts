import fs from 'node:fs/promises';
import path from 'node:path';

export interface BufferedEntry<T> {
  id: string;
  items: T[];
}

export class DiskBuffer<T> {
  private counter = 0;

  constructor(
    private readonly directory: string,
    private readonly maxFiles = 100_000,
  ) {}

  async init(): Promise<void> {
    await fs.mkdir(this.directory, { recursive: true });
  }

  async append(items: T[]): Promise<void> {
    if (items.length === 0) return;
    await this.init();
    const files = await fs.readdir(this.directory);
    if (files.filter((f) => f.endsWith('.json')).length >= this.maxFiles) {
      throw new Error(`Disk buffer is full (${this.maxFiles} files)`);
    }
    const id = `${String(Date.now()).padStart(13, '0')}-${String(this.counter++).padStart(6, '0')}-${Math.random().toString(36).slice(2, 8)}`;
    const finalPath = path.join(this.directory, `${id}.json`);
    const tempPath = path.join(this.directory, `${id}.tmp`);
    await fs.writeFile(tempPath, JSON.stringify(items), 'utf8');
    await fs.rename(tempPath, finalPath);
  }

  async readBatch(limit: number): Promise<BufferedEntry<T>[]> {
    await this.init();
    const files = (await fs.readdir(this.directory))
      .filter((f) => f.endsWith('.json'))
      .sort();
    const entries: BufferedEntry<T>[] = [];
    for (const file of files) {
      if (entries.length >= limit) break;
      const id = file.slice(0, -5);
      const content = await fs.readFile(path.join(this.directory, file), 'utf8');
      try {
        const parsed = JSON.parse(content) as T[];
        entries.push({ id, items: parsed });
      } catch {
        await fs.unlink(path.join(this.directory, file));
      }
    }
    return entries;
  }

  async ack(id: string): Promise<void> {
    await fs.unlink(path.join(this.directory, `${id}.json`)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
  }

  async pendingCount(): Promise<number> {
    return (await fs.readdir(this.directory)).filter((f) => f.endsWith('.json')).length;
  }
}
