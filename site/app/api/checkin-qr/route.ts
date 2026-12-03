import QRCode from "qrcode";

// QR image for an attendee's personal check-in pass. The token is a random 24-hex value that the
// attendee already holds (it is in this request), so the route needs no login: it only encodes the
// staff scan page URL. Scanning it without chair/secretariat access records nothing.
export async function GET(request: Request) {
  const url = new URL(request.url);
  const token = (url.searchParams.get("t") ?? "").toLowerCase();
  if (!/^[0-9a-f]{24}$/.test(token)) {
    return new Response("Invalid code", { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  const origin = process.env.VERCEL_ENV === "production" ? "https://co-rnbd.org" : url.origin;
  const text = `${origin}/checkin-scan.html?t=${token}`;
  const download = url.searchParams.get("download") === "1";
  const png = url.searchParams.get("format") === "png";
  const headers: Record<string, string> = {
    "Cache-Control": "private, max-age=86400",
    "X-Robots-Tag": "noindex",
  };
  if (download) headers["Content-Disposition"] = `attachment; filename="co-rnbd-checkin-qr.${png ? "png" : "svg"}"`;
  if (png) {
    const buffer = await QRCode.toBuffer(text, { type: "png", errorCorrectionLevel: "M", margin: 3, width: 720 });
    return new Response(new Uint8Array(buffer), { headers: { ...headers, "Content-Type": "image/png" } });
  }
  const svg = await QRCode.toString(text, { type: "svg", errorCorrectionLevel: "M", margin: 2 });
  return new Response(svg, { headers: { ...headers, "Content-Type": "image/svg+xml; charset=utf-8" } });
}
