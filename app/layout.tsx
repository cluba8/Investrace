import type { Metadata, Viewport } from "next";
import { AppShell } from "./app-shell";
import { Providers } from "./providers";
import "./globals.css";
import { publicPath } from "../src/lib/base-path";

// This local-first app is upgraded in place. Serving a year-cached static shell
// can leave an open browser pointing at JavaScript chunks from the prior build.
export const dynamic = "force-dynamic";

export const metadata:Metadata={
  metadataBase:new URL(process.env.APP_ORIGIN||"http://127.0.0.1:4174"),
  title:"投轨",
  description:"记录判断、执行与复盘的个人投资工作台",
  openGraph:{
    title:"投轨",
    description:"记录判断、执行与复盘的个人投资工作台",
    type:"website",
    images:[{url:publicPath("/investrace-overview.png"),width:1440,height:620,alt:"投轨总览页面"}],
  },
  manifest:publicPath("/manifest.webmanifest"),
  icons:{
    icon:[
      {url:publicPath("/favicon.ico?v=2"),type:"image/x-icon",sizes:"32x32"},
      {url:publicPath("/icon.svg"),type:"image/svg+xml"},
      {url:publicPath("/icon-32.png"),type:"image/png",sizes:"32x32"},
      {url:publicPath("/icon-192.png"),type:"image/png",sizes:"192x192"},
    ],
    shortcut:publicPath("/favicon.ico?v=2"),
    apple:[{url:publicPath("/apple-touch-icon.png"),type:"image/png",sizes:"180x180"}],
  }
};
export const viewport:Viewport={
  width:"device-width",
  initialScale:1,
  viewportFit:"cover",
  themeColor:"#17191c",
};

export default function RootLayout({children}:{children:React.ReactNode}) {
  return <html lang="zh-CN" suppressHydrationWarning><body><Providers><AppShell>{children}</AppShell></Providers></body></html>;
}
