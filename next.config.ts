import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // PGlite is a dev-only embedded Postgres; keep it out of the server bundle.
  serverExternalPackages: ["@electric-sql/pglite", "pg"],
};

export default nextConfig;
