import type { MetadataRoute } from "next";
import { publicPath } from "../src/lib/base-path";

export default function manifest():MetadataRoute.Manifest {
  return {
    name:"投轨",
    short_name:"投轨",
    description:"记录判断、执行与复盘的个人投资工作台",
    start_url:publicPath("/"),
    display:"standalone",
    background_color:"#17191c",
    theme_color:"#17191c",
    icons:[
      {src:publicPath("/icon-192.png"),sizes:"192x192",type:"image/png"},
      {src:publicPath("/icon-512.png"),sizes:"512x512",type:"image/png"},
      {src:publicPath("/icon-512.png"),sizes:"512x512",type:"image/png",purpose:"maskable"},
    ],
  };
}
