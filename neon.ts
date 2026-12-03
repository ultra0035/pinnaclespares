import { defineConfig } from "@neon/config/v1";

export default defineConfig({
  // Neon services for Pinnacle Spares POS: Postgres + Realtime + Object Storage
  preview: {
    realtime: true,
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
