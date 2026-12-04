/**
 * Headers for serving an untrusted file's bytes (task artifacts, repo images).
 * The sandboxing CSP and `nosniff` are what make serving inline SVG safe: opened
 * directly, it can't run script or load anything.
 */
export function inlineFileHeaders(
  contentType: string,
  path: string,
  disposition: "inline" | "attachment",
): Record<string, string> {
  const name = encodeURIComponent(path.slice(path.lastIndexOf("/") + 1));
  return {
    "Content-Type": contentType,
    "Content-Disposition": `${disposition}; filename*=UTF-8''${name}`,
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-cache",
  };
}
