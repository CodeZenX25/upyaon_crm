import { MongoMemoryReplSet } from 'mongodb-memory-server';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    mongoUri: string;
  }
}

/** One in-memory replica set (transactions work) shared by every test file. */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  process.env.MONGOMS_VERSION ??= '7.0.14';
  const rs = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  project.provide('mongoUri', rs.getUri());
  return async () => {
    await rs.stop();
  };
}
