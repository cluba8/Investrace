import type { NextConfig } from "next";

const apiOrigin=process.env.API_ORIGIN||"http://127.0.0.1:8798";
const allowedDevOrigins=[
  "127.0.0.1",
  "localhost",
  ...String(process.env.ALLOWED_DEV_ORIGINS||"").split(",").map(origin=>origin.trim()).filter(Boolean),
];
const nextConfig:NextConfig={
  distDir:process.env.NEXT_DIST_DIR||".next-production",
  allowedDevOrigins,
  async rewrites(){return [{source:"/api/:path*",destination:`${apiOrigin}/api/:path*`}];},
  async headers(){return [{source:"/:path*",headers:[
    {key:"X-Content-Type-Options",value:"nosniff"},
    {key:"X-Frame-Options",value:"DENY"},
    {key:"Referrer-Policy",value:"same-origin"},
    {key:"Permissions-Policy",value:"camera=(), microphone=(), geolocation=()"},
  ]}];},
};

export default nextConfig;
