export function normalizeBasePath(value: string | undefined) {
  const normalized = String(value || "").trim().replace(/^\/+|\/+$/g, "");
  return normalized ? `/${normalized}` : "";
}

export const BASE_PATH = normalizeBasePath(process.env.NEXT_PUBLIC_INVESTRACE_BASE_PATH);

export function pathWithBase(basePath: string, path: string) {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  if (!basePath || normalized === basePath || normalized.startsWith(`${basePath}/`)) return normalized;
  return `${basePath}${normalized}`;
}

export function publicPath(path: string) { return pathWithBase(BASE_PATH, path); }
