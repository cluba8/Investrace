import type { NextConfig } from "next";

const apiOrigin=process.env.API_ORIGIN||"http://127.0.0.1:8798";
const requestedBasePath=String(process.env.INVESTRACE_BASE_PATH||"").trim();
const normalizedBasePath=requestedBasePath.replace(/^\/+|\/+$/g,"");
const basePath=normalizedBasePath?`/${normalizedBasePath}`:"";
const allowedDevOrigins=[
  "127.0.0.1",
  "localhost",
  ...String(process.env.ALLOWED_DEV_ORIGINS||"").split(",").map(origin=>origin.trim()).filter(Boolean),
];
const nextConfig:NextConfig={
  distDir:process.env.NEXT_DIST_DIR||".next-production",
  basePath,
  env:{NEXT_PUBLIC_INVESTRACE_BASE_PATH:basePath},
  allowedDevOrigins,
  async rewrites(){return [
    {source:"/api/:path*",destination:`${apiOrigin}/api/:path*`},
    {source:"/healthz",destination:`${apiOrigin}/healthz`,basePath:false},
  ];},
  async headers(){return [{source:"/:path*",headers:[
    {key:"X-Content-Type-Options",value:"nosniff"},
    {key:"X-Frame-Options",value:"DENY"},
    {key:"Referrer-Policy",value:"same-origin"},
    {key:"Permissions-Policy",value:"camera=(), microphone=(), geolocation=()"},
  ]}];},
};

export default nextConfig;
