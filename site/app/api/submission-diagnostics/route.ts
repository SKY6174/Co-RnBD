// Only these low-cardinality codes may enter application logs. Never log the request.
const reasons = new Map([
  ["validation", ["title", "abstract", "selection", "author", "keywords", "contact", "profile", "missing_file"]],
  ["attachment", ["hwpx", "pdf", "size", "format", "read", "checker"]],
  ["draft", ["request"]],
  ["authors", ["request"]],
  ["upload", ["request"]],
  ["file_record", ["request"]],
  ["submit", ["request"]],
]);

export async function POST(request: Request) {
  const site = request.headers.get("sec-fetch-site");
  const origin = request.headers.get("origin");
  if ((site && site !== "same-origin") || !origin || !URL.canParse(origin)
      || new URL(origin).host !== request.headers.get("host")) {
    return new Response(null, { status: 403 });
  }
  const length = Number(request.headers.get("content-length"));
  if (!Number.isInteger(length) || length < 1 || length > 128
      || request.headers.get("content-type")?.split(";")[0] !== "application/json") {
    return new Response(null, { status: 400 });
  }
  const data = await request.json().catch(() => null);
  if (!data || Object.keys(data).length !== 2 || !reasons.get(data.stage)?.includes(data.reason)) {
    return new Response(null, { status: 400 });
  }
  console.info("submission_failure", data.stage, data.reason);
  return new Response(null, { status: 204 });
}
