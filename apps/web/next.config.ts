import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  // Browser code reads this (HashPack via WalletConnect); listing it here inlines it into the client bundle.
  env: { WALLETCONNECT_PROJECT_ID: process.env.WALLETCONNECT_PROJECT_ID ?? "" },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
