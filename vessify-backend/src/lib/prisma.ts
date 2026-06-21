import { PrismaClient } from '@prisma/client';

/**
 * Prisma client singleton. Shared across the app to keep a single connection pool.
 * In production we instantiate once; in development we store on the global
 * object to survive hot reloads.
 */
let prisma: PrismaClient;

if (process.env.NODE_ENV === 'production') {
  prisma = new PrismaClient();
} else {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const globalAny = global as any;
  if (!globalAny.__prisma) {
    globalAny.__prisma = new PrismaClient();
  }
  prisma = globalAny.__prisma;
}

export default prisma;
