import QRCode from "qrcode";

// SVG QR code for a venue check-in point. The code is a random 24-hex token that is printed at
// the venue anyway, so this route needs no login; it only encodes the fixed check-in page URL.
export async function GET(request: Request) {
  const url = new URL(request.url);
  const code = (url.searchParams.get("c") ?? "").toLowerCase();
  if (!/^[0-9a-f]{24}$/.test(code)) {
    return new Response("Invalid code", { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  const origin = process.env.VERCEL_ENV === "production" ? "https://co-rnbd.org" : url.origin;
  const svg = await QRCode.toString(`${origin}/checkin.html?c=${code}`, {
    type: "svg",
    errorCorrectionLevel: "M",
    margin: 2,
  });
  const download = url.searchParams.get("download") === "1";
  return new Response(svg, {
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": "private, max-age=3600",
      ...(download ? { "Content-Disposition": `attachment; filename="checkin-${code.slice(0, 6)}.svg"` } : {}),
    },
  });
}
