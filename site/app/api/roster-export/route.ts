import { createClient } from "@supabase/supabase-js";

// These fixed names are the only text interpolated into the workbook XML.
// No row, search term or personal detail is submitted to this endpoint.
const staffReports = new Set(["등록자 명단", "접수·판정 통계", "심사위원 활동", "좌장 현황", "세션 참석 현황", "회원가입 현황", "위원회 현황"]);
const reviewReports = new Set(["심사 현황", "접수 원고", "심사위원 풀", "발표 편성"]);
const monitorReports = new Set(["참가·투고 종합 모니터링", "참가신청", "논문 투고"]);

function sheetNames(report: string) {
  if (report === "발표 편성") return ["발표 유형별 목표", "세션별 편성", "분야별 접수·채택", "채택 원고"];
  if (report === "참가·투고 종합 모니터링") return ["전체 집계", "참가신청", "논문 투고"];
  return [report];
}

const MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const SHEET = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const styles = `<styleSheet xmlns="${SHEET}">
  <numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd hh:mm"/></numFmts>
  <fonts count="2"><font><sz val="11"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/></font></fonts>
  <fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF155841"/><bgColor indexed="64"/></patternFill></fill></fills>
  <borders count="1"><border/></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="4">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
  </cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

function workbookFiles(sheets: string[]) {
  const paths = sheets.map((_, i) => `worksheets/sheet${i + 1}.xml`);
  const relationships = (items: string[][]) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map(([type, path], i) =>
    `<Relationship Id="rId${i + 1}" Type="${REL}/${type}" Target="${path}"/>`).join('')}</Relationships>`;
  return {
    '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="${MIME}.main+xml"/>
      <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
      ${paths.map((path) => `<Override PartName="/xl/${path}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}
    </Types>`,
    '_rels/.rels': relationships([['officeDocument', 'xl/workbook.xml']]),
    'xl/workbook.xml': `<workbook xmlns="${SHEET}" xmlns:r="${REL}"><sheets>${sheets.map((sheet, i) =>
      `<sheet name="${sheet}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': relationships([...paths.map((path) => ['worksheet', path]), ['styles', 'styles.xml']]),
    'xl/styles.xml': styles,
  };
}

const headers = { "Cache-Control": "private, no-store" };
const deny = (status: number) => new Response(null, { status, headers });

export async function POST(request: Request) {
  const token = request.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
  if (!token) return deny(401);
  if (!request.headers.get("content-type")?.startsWith("application/json") ||
      Number(request.headers.get("content-length")) > 512) return deny(400);
  const { year, report } = await request.json().catch(() => null) ?? {};
  if (!Number.isInteger(year) || !(staffReports.has(report) || reviewReports.has(report) || monitorReports.has(report))) {
    return deny(400);
  }
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return deny(503);
  try {
    const client = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { headers: { Authorization: `Bearer ${token}` } },
    });
    const { data: { user }, error: authError } = await client.auth.getUser(token);
    if (authError || !user) return deny(401);
    const { data: access, error } = await client.rpc("portal_access");
    if (error || !access || access.user_id !== user.id || access.edition?.year !== year) return deny(403);

    // Same gate as registration processing, intersected with the existing workspace.
    const { role, staff_role, desk_role } = access;
    if (role !== "super_admin" && staff_role !== "secretariat") return deny(403);
    if (staffReports.has(report) && !staff_role) return deny(403);
    if (monitorReports.has(report) && role !== "super_admin" && role !== "admin") return deny(403);
    if (reviewReports.has(report)) {
      const manager = ["chair", "co_chair", "program_chair"].includes(desk_role);
      const adminView = role === "admin" && !desk_role;
      if (!manager && !adminView && (desk_role !== "associate_editor" || report === "심사위원 풀")) return deny(403);
    }
    const sheets = sheetNames(report);
    return Response.json({
      userId: user.id, role, staffRole: staff_role, deskRole: desk_role, year, sheets, files: workbookFiles(sheets),
    }, { headers });
  } catch {
    return deny(503);
  }
}
