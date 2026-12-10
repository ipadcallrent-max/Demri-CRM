import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Le connecteur Claude (MCP) répond à l'adresse /mcp.
  async rewrites() {
    return [
      { source: "/mcp", destination: "/api/mcp" },
      { source: "/mcp/:jeton", destination: "/api/mcp/:jeton" },
    ];
  },
};

export default nextConfig;
