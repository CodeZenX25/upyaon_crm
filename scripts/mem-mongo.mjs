// Docker-free MongoDB replica set (in-memory) for local dev and e2e.
// Usage: node scripts/mem-mongo.mjs [port]   (default 27017)
import net from 'node:net';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

process.env.MONGOMS_VERSION ??= '7.0.14'; // 8.x binaries need a newer Windows/VC runtime

const port = Number(process.argv[2] ?? process.env.MEM_MONGO_PORT ?? 27017);

const inUse = await new Promise((resolve) => {
  const s = net.createServer();
  s.once('error', () => resolve(true));
  s.once('listening', () => s.close(() => resolve(false)));
  s.listen(port, '127.0.0.1');
});
if (inUse) {
  console.error(
    `Port ${port} is already in use (another MongoDB running?). Stop it, or pick another port: ` +
      `node scripts/mem-mongo.mjs <port> and update MONGODB_URI.`,
  );
  process.exit(1);
}

const rs = await MongoMemoryReplSet.create({
  replSet: { name: 'rs0', count: 1, storageEngine: 'wiredTiger' },
  instanceOpts: [{ port }],
});
console.log(
  `In-memory MongoDB replica set ready: mongodb://127.0.0.1:${port}/recrm?replicaSet=rs0&directConnection=true`,
);

const stop = async () => {
  await rs.stop();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
setInterval(() => {}, 1 << 30);
