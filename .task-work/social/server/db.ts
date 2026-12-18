import { Pool, neonConfig } from '@neondatabase/serverless';
import { drizzle } from 'drizzle-orm/neon-serverless';
import ws from "ws";
import * as schema from "@shared/schema";

neonConfig.webSocketConstructor = ws;

if (!process.env.DATABASE_URL) {
  throw new Error(
    "DATABASE_URL must be set. Did you forget to provision a database?",
  );
}

const connectionString = process.env.DATABASE_URL;

export const pool = new Pool({ 
  connectionString,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
});

// Handle pool errors
pool.on('error', (err) => {
  console.error('Database pool error:', err);
});

// Keepalive: prevent Neon serverless auto-suspend during active hours.
// Fires a lightweight SELECT 1 every 90 seconds to keep connections warm,
// eliminating the 2-3 second cold-start latency users would otherwise experience.
// 90s is well within Neon's 5-minute idle timeout, giving a comfortable margin.
setInterval(() => {
  pool.query('SELECT 1').catch((e: Error) => console.warn('DB keepalive ping failed:', e.message));
}, 90 * 1000).unref();

export const db = drizzle({ client: pool, schema });

// Export specific tables for easy access
export const {
  users,
  adminUsers,
  approvalRequests,
  eventSubmissions,
  adminActivityLogs,
  events,
  communities,
} = schema;
