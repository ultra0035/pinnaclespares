import { defineConfig } from "@neon/config/v1";

const allowedOrigins = [
  "http://localhost:3000",
  "http://localhost:5173",
  ...(process.env.APP_URL ? [process.env.APP_URL.replace(/\/+$/, "")] : []),
];

export default defineConfig({
  // Neon services for Pinnacle Spares POS: Postgres + Realtime + Object Storage
  preview: {
    realtime: { allowedOrigins },
  },
  buckets: {
    // Private bucket for GRV supplier invoices & motorcycle part photos (presigned on read)
    uploads: { access: "private" },
  },
  // Branch policy: per-branch tuning
  branch: (branch) => {
    if (branch.isDefault) {
      return {};
    }
    if (!branch.exists) {
      return { ttl: "7d" };
    }
    return {};
  },
});
