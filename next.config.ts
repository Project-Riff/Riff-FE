import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  async rewrites() {
    // public/에 실제 파일이 있으면 그 파일이 먼저 나가고(빌드 때 있던 파일·개발 모드),
    // 없을 때만 이 경로로 넘어온다. 운영 모드에서 새로 만든 결과물을 서빙하기 위함.
    return [{ source: "/ryff-jobs/:path*", destination: "/api/files/ryff-jobs/:path*" }];
  },
};

export default nextConfig;
