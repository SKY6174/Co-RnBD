import { readFileSync } from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import { siteHeader } from "@/lib/site-nav";

export const PAGE_IDS = [
  "index",
  "cfp",
  "program",
  "edition",
  "archive",
  "submission",
  "registration",
  "mypage",
  "document-admin",
  "document",
  "operations",
  "chair",
  "session-chair",
  "monitor",
  "staff",
  "privacy",
  "terms",
  "cmt-reference",
  "verify",
  "checkin",
  "checkin-admin",
  "registration-desk",
] as const;

export type PageId = (typeof PAGE_IDS)[number];

const PAGE_SCRIPTS: Partial<Record<PageId, string>> = {
  program: "program.js",
  edition: "edition.js",
  archive: "archive.js",
  submission: "submission.js",
  registration: "registration.js",
  mypage: "mypage.js",
  "document-admin": "document-admin.js",
  document: "document.js",
  operations: "operations.js",
  chair: "chair.js",
  "session-chair": "session-chair.js",
  monitor: "monitor.js",
  staff: "staff.js",
  verify: "verify.js",
  checkin: "checkin.js",
  "checkin-admin": "checkin-admin.js",
  "registration-desk": "registration-desk.js",
};

const PAGE_METADATA: Record<PageId, Metadata> = {
  index: {
    title: "TVET Co-R&BD Conference 2026 | 제1회 전문대학 산학공동 R&BD 컨퍼런스",
    description: "제1회 전문대학 산학공동 R&BD 컨퍼런스. 2027년 1월 20–21일 울산과학대학교 동부캠퍼스에서 개최합니다. 주요 일정, 논문·현장사례 모집, 학술 프로그램과 참가 안내를 확인하세요.",
  },
  cfp: {
    title: "논문·현장사례 모집 | TVET Co-R&BD Conference 2026",
    description: "TVET Co-R&BD Conference 2026 논문·현장사례 모집공고 초안. 전문기술석사 연구와 산학공동기술개발과제의 만남.",
  },
  program: {
    title: "프로그램·연사 | TVET Co-R&BD Conference",
    description: "TVET Co-R&BD Conference 연도별 확정 프로그램과 연사 안내",
  },
  edition: {
    title: "학회 안내 | TVET Co-R&BD Conference",
    description: "TVET Co-R&BD Conference 연도별 행사 안내와 공개 기록",
  },
  archive: {
    title: "지난 학회 | TVET Co-R&BD Conference",
    description: "TVET Co-R&BD Conference 연도별 지난 학회 기록",
  },
  submission: {
    title: "논문 투고·심사 | TVET Co-R&BD Conference",
    description: "TVET Co-R&BD Conference 논문·현장사례 투고 및 심사",
  },
  registration: {
    title: "참가 신청 | TVET Co-R&BD Conference",
    description: "TVET Co-R&BD Conference 일반 참가 신청",
  },
  mypage: { title: "마이페이지 | TVET Co-R&BD", robots: { index: false, follow: false } },
  "document-admin": { title: "증빙 발급 관리 | TVET Co-R&BD", robots: { index: false, follow: false } },
  document: { title: "증빙 확인 | TVET Co-R&BD", robots: { index: false, follow: false } },
  verify: { title: "발급문서 진위 확인 | TVET Co-R&BD Conference", description: "TVET Co-R&BD Conference가 발급한 참가확인증 등 문서의 진위와 유효 상태를 문서확인번호로 확인합니다.", robots: { index: false, follow: false } },
  checkin: { title: "현장 체크인 | TVET Co-R&BD", robots: { index: false, follow: false } },
  "checkin-admin": { title: "현장 QR 관리 | TVET Co-R&BD", robots: { index: false, follow: false } },
  "registration-desk": { title: "참가 등록 확인 | TVET Co-R&BD", robots: { index: false, follow: false } },
  chair: {
    title: "원고 심사 관리 | TVET Co-R&BD Conference",
    robots: { index: false, follow: false },
  },
  operations: {
    title: "학회 운영 관리 | TVET Co-R&BD Conference",
    robots: { index: false, follow: false },
  },
  "session-chair": {
    title: "세션 좌장 업무 | TVET Co-R&BD Conference",
    robots: { index: false, follow: false },
  },
  monitor: {
    title: "참가·투고 현황 | TVET Co-R&BD Conference",
    robots: { index: false, follow: false },
  },
  staff: {
    title: "운영 현황 | TVET Co-R&BD Conference",
    robots: { index: false, follow: false },
  },
  privacy: {
    title: "개인정보처리방침 | TVET Co-R&BD Conference 2026",
    description: "TVET Co-R&BD Conference 2026 투고·심사 서비스의 개인정보처리방침",
  },
  terms: {
    title: "서비스 이용약관 | TVET Co-R&BD Conference 2026",
    description: "TVET Co-R&BD Conference 2026 투고·심사 서비스의 이용약관",
  },
  "cmt-reference": {
    title: "CMT 참고·감사 안내 | TVET Co-R&BD Conference 2026",
    description: "TVET Co-R&BD Conference 2026 논문 투고·심사 시스템의 CMT 참고 자료와 운영 주체 안내",
  },
};

export function isPageId(value: string): value is PageId {
  return PAGE_IDS.some((pageId) => pageId === value);
}

function readContent(pageId: PageId): string {
  return readFileSync(path.join(process.cwd(), "content", pageId + ".html"), "utf8");
}

// The program page reuses the homepage schedule so the 2026 outline has one source.
function homepageSchedule(): string {
  const home = readContent("index");
  const start = home.indexOf("<!--program-schedule:start-->");
  const end = home.indexOf("<!--program-schedule:end-->");
  if (start < 0 || end < start) throw new Error("Homepage program schedule markers are missing");
  return home.slice(start + "<!--program-schedule:start-->".length, end);
}

export function pageBody(pageId: PageId): string {
  let body = readContent(pageId).replace("<!--site-header-->", () => siteHeader(pageId));
  if (body.includes("<!--program-schedule-->")) {
    body = body.replace("<!--program-schedule-->", () => homepageSchedule());
  }
  return body;
}

export function pageScript(pageId: PageId): string | undefined {
  return PAGE_SCRIPTS[pageId];
}

export function pageMetadata(pageId: PageId): Metadata {
  return PAGE_METADATA[pageId];
}
