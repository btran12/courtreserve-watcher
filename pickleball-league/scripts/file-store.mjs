// Tiny JSON-file store for local development and tests. Same interface as DynamoStore.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

const clone = (v) => JSON.parse(JSON.stringify(v));

export class FileStore {
  constructor(filePath) {
    if (!filePath) throw new Error('FileStore requires a file path.');
    this.kind = 'file';
    this.filePath = filePath;
    this.cache = null;
    this.queue = Promise.resolve();
  }

  async load() {
    if (this.cache) return this.cache;
    try {
      const raw = await readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      this.cache = new Map((Array.isArray(parsed) ? parsed : []).map((item) => [item.sk, item]));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      this.cache = new Map();
    }
    return this.cache;
  }

  async persist() {
    await mkdir(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify([...this.cache.values()], null, 2), 'utf8');
    await rename(tmp, this.filePath);
  }

  enqueue(fn) {
    const run = this.queue.then(fn, fn);
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }

  async list() {
    await this.queue;
    const cache = await this.load();
    return clone([...cache.values()]);
  }

  async put(item) {
    if (!item || !item.sk) throw new Error('FileStore.put requires an item with an sk.');
    return this.enqueue(async () => {
      const cache = await this.load();
      cache.set(item.sk, clone(item));
      await this.persist();
    });
  }

  async delete(sk) {
    if (!sk) throw new Error('FileStore.delete requires an sk.');
    return this.enqueue(async () => {
      const cache = await this.load();
      cache.delete(sk);
      await this.persist();
    });
  }

  async batch(puts = [], deleteSks = []) {
    if (!puts.length && !deleteSks.length) return;
    return this.enqueue(async () => {
      const cache = await this.load();
      for (const sk of deleteSks) cache.delete(sk);
      for (const item of puts) cache.set(item.sk, clone(item));
      await this.persist();
    });
  }
}
