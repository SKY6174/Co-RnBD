import { readFile } from "node:fs/promises";
import { join } from "node:path";

// Serve the locked browser build as one static module. No Auth or project
// configuration is embedded. Keep the versioned URL in sync with the package.
export const dynamic = "force-static";

export async function GET() {
  const root = join(process.cwd(), "node_modules/@supabase/supabase-js");
  const [manifest, license, bundle] = await Promise.all([
    readFile(join(root, "package.json"), "utf8"),
    readFile(join(root, "LICENSE"), "utf8"),
    readFile(join(root, "dist/umd/supabase.js"), "utf8"),
  ]);
  if (JSON.parse(manifest).version !== "2.57.0") {
    throw new Error("Update the Supabase browser module URL before upgrading.");
  }

  // Select the UMD CommonJS branch in module scope without a global variable.
  const source = [
    `/*! ${license} */`,
    "const module = { exports: {} }, exports = module.exports;",
    bundle,
    "export const { createClient } = module.exports;",
  ].join("\n");
  return new Response(source, {
    headers: {
      "Content-Type": "text/javascript; charset=utf-8",
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}
