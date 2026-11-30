import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  experimental: {
    serverActions: {
      // Spreadsheet uploads (LOTS + SALES + ENRICHMENT rows) for the Google Sheet import
      bodySizeLimit: "20mb",
    },
  },
};

export default nextConfig;
