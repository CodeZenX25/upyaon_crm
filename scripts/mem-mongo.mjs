// Docker-free MongoDB replica set (in-memory) for local dev and e2e.
// Usage: node scripts/mem-mongo.mjs [port]   (default 27017)
import { MongoMemoryReplSet } from 'mongodb-memory-server';

process.env.MONGOMS_VERSION ??= '7.0.14'; // 8.x binaries need a newer Windows/VC runtime

const port = Number(process.argv[2] ?? process.env.MEM_MONGO_PORT ?? 27017);
const rs = await MongoMemoryReplSet.create({
  replSet: { count: 1, storageEngine: 'wiredTiger' },
  instanceOpts: [{ port }],
});
console.log(`In-memory MongoDB replica set ready: ${rs.getUri()}`);

const stop = async () => {
  await rs.stop();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
setInterval(() => {}, 1 << 30);
