import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  async rewrites() {
    const apiUrl = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4200";
    // Detrás de nginx, /api/* lo resuelve nginx directamente. El rewrite solo
    // aplica en desarrollo local, donde channels/api corre en otro puerto.
    if (apiUrl.startsWith("/")) return [];
    return [
      {
        source: "/api/:path*",
        destination: `${apiUrl}/:path*`,
      },
    ];
  },
};

export default nextConfig;
