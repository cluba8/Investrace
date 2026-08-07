import { redirect } from "next/navigation";
import { publicPath } from "../../src/lib/base-path";
export default function Page(){redirect(publicPath("/actions#monitoring"))}
