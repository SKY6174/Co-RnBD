import { timingSafeEqual } from 'node:crypto';
import { renderEmailHtml, type EmailLayout } from './email-layout';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const OFFICE_REPLY_TO = 'office@co-rnbd.org';
const CHAIR_REPLY_TO = 'chair@co-rnbd.org';
// Editorial mail is answered by the program chair; submission receipts and registrations by the secretariat.
const CHAIR_KINDS = new Set(['reviewer_assignment', 'review_reminder', 'decision', 'review_submitted']);
const PORTAL = 'https://co-rnbd.org/submission.html';
const MYPAGE = 'https://co-rnbd.org/mypage.html';
const UNSUBSCRIBE = 'https://co-rnbd.org/api/unsubscribe?t=';
const ACADEMIC_COMMITTEE = 'TVET Co-R&BD 학술위원회';
const ORGANIZING_COMMITTEE = 'TVET Co-R&BD 조직위원회';
const sender = (name: string) => `${name} <no-reply@co-rnbd.org>`;
const CONFERENCE_FROM = sender('TVET Co-R&BD Conference 2026');
const DECISIONS: Record<string, string> = { accepted: 'Accept · 채택', revision: '수정 후 채택 검토 · 수정본 요청', rejected: 'Reject · 반려' };
const TRACKS: Record<string, string> = { master_eng: '전문기술석사 공학', master_sci: '전문기술석사 자연과학', industry_joint: '산학공동기술개발과제', convergence_etc: '기타 산학융합과제', applied: '전문기술석사 응용연구', industry: '산학공동기술개발', convergence: '산업융합기술', education: 'TVET 정책·교육연구' };

type RegistrationKind = 'registration_received' | 'registration_confirmed' | 'registration_cancelled';
const REGISTRATION_KINDS: Record<RegistrationKind, string> = { registration_received: 'applied', registration_confirmed: 'confirmed', registration_cancelled: 'cancelled' };
const CATEGORIES: Record<string, string> = { student: '학생·졸업생', faculty: '교원·연구자', industry: '기업·기관', other: '기타', presenter: '논문·사례 발표자' };
const REGISTRATION_PAGE = 'https://co-rnbd.org/registration.html';

type MailEvent = {
  version: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10; eventId: string; kind: 'reviewer_assignment' | 'review_reminder' | 'decision' | 'review_submitted' | 'paper_submitted' | 'paper_resubmitted' | 'author_submission_receipt' | 'author_resubmission_receipt' | RegistrationKind | 'announcement' | 'consent_notice';
  recipient: string; recipientName: string; paperId: string; paperTitle: string;
  conferenceTitle: string; editionYear: number; track: string;
  replyTo?: typeof OFFICE_REPLY_TO | typeof CHAIR_REPLY_TO;
  cc?: string[];
  reviewDeadline?: string | null; reminderDays?: 1 | 3; reReview?: boolean;
  registrationId?: string; registrationStatus?: string; category?: string; attendanceDays?: string[];
  subject?: string; body?: string; promotional?: boolean; consentedAt?: string; unsubscribeToken?: string;
  action?: 'granted' | 'withdrawn'; source?: 'mypage' | 'registration' | 'unsubscribe_link'; processedAt?: string;
  submissionEventId?: string; manuscriptAt?: string; reviewId?: string; reviewFingerprint?: string; decision?: string | null; note: string; exceptionReason?: string; test?: boolean;
};

export function authorized(bearer: string | null, secret: string | undefined): boolean {
  if (!secret || secret.length < 32 || !bearer) return false;
  const expected = Buffer.from('Bearer ' + secret);
  const received = Buffer.from(bearer);
  return expected.length === received.length && timingSafeEqual(expected, received);
}

function text(value: unknown, max: number, min = 0): value is string {
  return typeof value === 'string' && value.length >= min && value.length <= max && !value.includes('\u0000');
}

export function parseMailEvent(value: unknown): MailEvent | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const e = value as Record<string, unknown>;
  // office@ stays valid for rows queued before role-based replies; chair@ only for editorial kinds.
  if (e.replyTo !== undefined && e.replyTo !== OFFICE_REPLY_TO
    && !(e.replyTo === CHAIR_REPLY_TO && CHAIR_KINDS.has(String(e.kind)))) return null;
  const reReview = e.kind === 'reviewer_assignment' && e.version === 9;
  if (reReview) {
    if (!Array.isArray(e.cc) || e.cc.length > 49 || !e.cc.every(address => text(address, 254, 3) && EMAIL.test(address))) return null;
    const copies = new Set(e.cc.map(address => address.toLowerCase()));
    if (copies.size !== e.cc.length || copies.has(String(e.recipient).toLowerCase())) return null;
  } else if (e.cc !== undefined) return null;
  if (Object.hasOwn(REGISTRATION_KINDS, String(e.kind))) return parseRegistrationEvent(e);
  if (e.kind === 'announcement') return parseAnnouncementEvent(e);
  if (e.kind === 'consent_notice') return parseConsentNotice(e);
  const paperSubmission = e.kind === 'paper_submitted' || e.kind === 'paper_resubmitted';
  const authorReceipt = e.kind === 'author_submission_receipt' || e.kind === 'author_resubmission_receipt';
  const expectedVersion = authorReceipt ? 4 : paperSubmission ? 3 : e.kind === 'review_submitted' ? 2 : 1;
  const reminder = e.kind === 'review_reminder';
  if (reminder || (e.kind === 'reviewer_assignment' && (e.reviewId !== undefined || e.reviewDeadline !== undefined))) {
    if (!text(e.reviewId, 36, 36) || !UUID.test(e.reviewId) || e.note !== '' || e.exceptionReason) return null;
    if (e.reviewDeadline !== null || reminder) {
      if (!text(e.reviewDeadline, 40, 20) || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(e.reviewDeadline)
        || !Number.isFinite(Date.parse(e.reviewDeadline))) return null;
    }
    if (reminder && ((e.reminderDays !== 1 && e.reminderDays !== 3) || typeof e.reReview !== 'boolean')) return null;
  }
  const validVersion = reminder ? e.version === 10 : e.version === expectedVersion || (e.kind === 'decision' && e.version === 8) || reReview;
  if (!validVersion || !text(e.eventId, 36, 36) || !UUID.test(e.eventId)
    || !text(e.paperId, 36, 36) || !UUID.test(e.paperId)
    || !['reviewer_assignment', 'review_reminder', 'decision', 'review_submitted', 'paper_submitted', 'paper_resubmitted', 'author_submission_receipt', 'author_resubmission_receipt'].includes(String(e.kind))
    || !text(e.recipient, 254, 3) || !EMAIL.test(e.recipient)
    || !text(e.recipientName, 120, 1) || !text(e.paperTitle, 250, 5)
    || !text(e.conferenceTitle, 250, 1) || !text(e.track, 50, 1) || !Object.hasOwn(TRACKS, e.track)
    || !Number.isInteger(e.editionYear) || Number(e.editionYear) < 2020 || Number(e.editionYear) > 2200
    || !text(e.note, 5000) || (e.exceptionReason !== undefined && !text(e.exceptionReason, 1000))
    || (e.test !== undefined && typeof e.test !== 'boolean')
    || (e.kind === 'review_submitted' && (!text(e.reviewId, 36, 36) || !UUID.test(e.reviewId)
      || !text(e.reviewFingerprint, 32, 32) || !/^[0-9a-f]{32}$/.test(e.reviewFingerprint) || e.note !== '' || (e.exceptionReason !== undefined && e.exceptionReason !== '')))
    || ((paperSubmission || authorReceipt) && (!text(e.manuscriptAt, 40, 20) || !Number.isFinite(Date.parse(e.manuscriptAt))
      || e.note !== '' || (e.exceptionReason !== undefined && e.exceptionReason !== '')))
    || (authorReceipt && (!text(e.submissionEventId, 36, 36) || !UUID.test(e.submissionEventId)
      || !text(e.manuscriptAt, 40, 20) || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(e.manuscriptAt)))
    || (e.kind === 'decision' && (!text(e.decision, 20) || !Object.hasOwn(DECISIONS, e.decision)))) return null;
  return e as MailEvent;
}

const AUTO_NOTE = '이 주소는 자동 발송용입니다. 문의는 ' + OFFICE_REPLY_TO + '로 보내 주세요.';
const receiptNumber = (e: MailEvent) => `${e.paperId.slice(0, 8).toUpperCase()} · ${TRACKS[e.track]}`;

const AUTHOR_DECISION_INSTRUCTIONS: Record<string, string> = {
  revision: '투고 계정으로 로그인해 내 원고에서 판정 사유와 심사의견을 확인해 주세요. 보완 사항을 반영한 새 HWPX 또는 PDF를 같은 접수번호의 원고에 올리고 수정본 재제출을 누르세요. 최초 제출 파일과 이전 버전은 보존되며, 재제출한 수정본은 다시 심사합니다.',
  accepted: '투고 계정으로 로그인해 내 원고의 채택 원고를 여세요. 최종본 제출 단계가 열리면 같은 접수번호에 새 최종본 PDF를 업로드해 주세요. 최초 제출 파일과 수정본이 보존됩니다. 포털에서 최종본 마감과 발표자 등록 절차를 확인해 주세요.',
  rejected: '심사 결과 원고가 반려되었습니다. 투고 계정으로 로그인해 내 원고에서 판정 사유와 공개된 심사의견을 확인해 주세요.',
};

function committeeMail(
  organization: typeof ACADEMIC_COMMITTEE | typeof ORGANIZING_COMMITTEE,
  subject: string, lines: string[], layout: Omit<EmailLayout, 'organization'>,
) {
  return {
    from: sender(organization), subject,
    text: [...lines, organization].join('\n\n'),
    html: renderEmailHtml({ ...layout, organization }),
  };
}

// Leave older in-flight v1/v9 events without a review ID on their original template.
function renderReviewRequest(e: MailEvent) {
  const reminder = e.kind === 'review_reminder';
  const revised = e.version === 9 || (reminder && e.reReview);
  const phase = revised ? '수정본 재심' : '논문 심사';
  const heading = reminder ? `${phase} 마감 ${e.reminderDays}일 전`
    : revised ? '수정본 재심 요청' : '논문 심사 배정 요청';
  const subject = `${e.test ? '[테스트] ' : ''}[TVET Co-R&BD Conference ${e.editionYear}] ${heading}`;
  const deadline = e.reviewDeadline ? kstDateTime(e.reviewDeadline) : '마감 시각 미설정 · 포털에서 일정을 확인해 주세요.';
  const href = `${PORTAL}#review=${e.reviewId}`;
  const greeting = `${e.recipientName}님, 심사에 참여해 주셔서 감사합니다.`;
  const request = reminder
    ? '아래 원고의 심사의견이 아직 제출되지 않았습니다. 임시저장한 경우에도 마감 전에 ‘심사 제출’을 눌러 주세요.'
    : revised ? '수정본이 접수되었습니다. 이전 원고와 비교해 요청한 보완 사항이 반영됐는지 확인해 주세요.'
      : '아래 원고의 심사를 부탁드립니다. 배정된 계정으로 로그인하면 원고와 심사 입력 화면이 열립니다.';
  const steps = [
    '1. 저자·소속·과제와 이해관계가 있으면 사유를 적어 배정을 거절해 주세요. 이해관계가 없으면 확인란을 선택하세요.',
    `2. ${revised ? '수정본의 보완 여부와 ' : ''}분야 적합성, 연구·사례의 근거와 검증, 기여를 평가해 주세요. 권고는 ‘채택’, ‘수정 후 채택’, ‘반려’ 중 하나를 선택하세요.`,
    '3. 저자에게 전달할 의견을 10자 이상 작성하고 ‘심사 제출’을 눌러 주세요. 꼭 필요한 보완 사항을 구체적으로 적고 이름과 소속은 제외해 주세요.',
  ];
  const access = '심사위원으로 등록한 이메일로 로그인하세요. 처음이라면 이메일 회원가입에서 10자 이상 비밀번호를 두 번 동일하게 입력하고 48시간 안에 메일 링크 또는 8자리 인증번호로 인증하세요. 같은 주소의 네이버·Google(Gmail) 계정으로도 가입할 수 있습니다. 이름과 소속기관을 저장한 뒤 ‘심사 배정’을 확인하세요.';
  const alert = e.test ? '테스트 메일입니다. 실제 심사 요청이 아닙니다.' : undefined;
  const facts: Array<[string, string]> = [
    [revised ? '재심 마감' : '심사 마감', deadline], ['원고', e.paperTitle], ['접수번호', receiptNumber(e)],
  ];
  const lines = [alert, greeting, e.conferenceTitle, heading, request, ...facts.map(([k, v]) => `${k}: ${v}`),
    ...steps, `담당 원고 심사하기: ${href}`, access, `심사 문의: ${CHAIR_REPLY_TO}`].filter((line): line is string => Boolean(line));
  return committeeMail(ACADEMIC_COMMITTEE, subject, lines, {
    preheader: `${heading} · ${deadline}`, tagline: `TVET CO-R&BD CONFERENCE ${e.editionYear}`,
    eyebrow: e.conferenceTitle, heading, alert, paragraphs: [greeting, request], facts, after: steps,
    cta: { label: '담당 원고 심사하기', href },
    notice: { title: '로그인과 회원가입', body: access }, footer: [`심사 문의는 ${CHAIR_REPLY_TO}로 보내 주세요.`],
  });
}

export function renderMail(e: MailEvent) {
  if (Object.hasOwn(REGISTRATION_KINDS, e.kind)) return renderRegistration(e);
  if (e.kind === 'announcement') return { from: CONFERENCE_FROM, ...renderAnnouncement(e) };
  if (e.kind === 'consent_notice') return { from: CONFERENCE_FROM, ...renderConsentNotice(e) };
  if (e.kind === 'author_submission_receipt' || e.kind === 'author_resubmission_receipt') return renderAuthorReceipt(e);
  if (e.kind === 'review_submitted') return renderReviewSubmitted(e);
  if (e.kind === 'paper_submitted' || e.kind === 'paper_resubmitted') return renderPaperSubmitted(e);
  if (e.kind === 'review_reminder' || (e.kind === 'reviewer_assignment' && e.reviewId)) return renderReviewRequest(e);
  const assigned = e.kind === 'reviewer_assignment';
  const reReview = assigned && e.version === 9;
  const heading = reReview ? '수정본 재심 요청' : assigned ? '논문 심사 배정 요청' : DECISIONS[e.decision!];
  const subject = `${e.test ? '[테스트] ' : ''}[TVET Co-R&BD Conference ${e.editionYear}] ${heading}`.replace(/[\r\n]/g, ' ');
  const legacyInstruction = assigned
    ? '논문 심사가 배정되었습니다. 포털에 로그인한 뒤 ‘심사 배정’에서 원고를 확인해 주세요. 저자·소속·과제의 이해관계를 확인하고, 이해관계가 있으면 사유와 함께 배정을 거절해 주세요.'
    : e.decision === 'revision'
      ? '수정 요청 내용을 확인하고 같은 원고에서 수정 PDF를 올려 다시 제출해 주세요. 수정 후 채택 검토는 최종 채택이 아니며 재심과 판정이 필요합니다.'
      : e.decision === 'accepted'
        ? '원고가 채택되었습니다. 최종본 제출 단계와 후속 안내는 포털에서 확인해 주세요.'
        : '심사 결과 원고가 반려되었습니다. 공개된 판정 사유와 심사의견은 포털에서 확인해 주세요.';
  const updatedDecision = e.version === 8 && e.kind === 'decision';
  const instruction = reReview
    ? '수정본이 접수되어 재심이 배정되었습니다. 포털에 로그인한 뒤 ‘심사 배정’에서 최신 수정본과 이전 버전을 확인하고, 보완 사항의 반영 여부와 채택·추가 수정·반려 권고를 입력해 주세요. 최종 판정은 학술위원회에서 확정합니다.'
    : updatedDecision ? AUTHOR_DECISION_INSTRUCTIONS[e.decision!] : legacyInstruction;
  const portalNotice = updatedDecision
    ? '원고 파일과 상세 심사의견은 투고 계정으로 포털에서 확인해 주세요.'
    : reReview ? '수정본과 심사의견은 권한이 있는 계정으로 포털에서 확인해 주세요.'
      : 'PDF와 상세 심사의견은 권한이 있는 계정으로 포털에서 확인해 주세요.';
  const lines = [e.test ? '이 메일은 자동 발송 연결 확인용 테스트입니다. 실제 원고 배정·판정·수정 요청이 아니며 조치하지 않으셔도 됩니다.' : '',
    `${e.recipientName}님,`, e.conferenceTitle, heading, `원고: ${e.paperTitle}`,
    `접수번호: ${e.paperId.slice(0, 8).toUpperCase()} · ${TRACKS[e.track]}`, instruction,
    !assigned && e.note ? `판정 사유\n${e.note}` : '',
    e.exceptionReason ? `심사위원장 예외 판정 사유\n${e.exceptionReason}` : '',
    `투고·심사 포털: ${PORTAL}`, `${portalNotice} 이 주소는 자동 발송용입니다.`].filter(Boolean);
  return committeeMail(ACADEMIC_COMMITTEE, subject, lines, {
    preheader: `${heading} · ${e.paperTitle}`, tagline: `TVET CO-R&BD CONFERENCE ${e.editionYear}`, eyebrow: e.conferenceTitle, heading,
    alert: e.test ? lines[0] : undefined, paragraphs: [`${e.recipientName}님,`, instruction],
    facts: [['원고', e.paperTitle], ['접수번호', receiptNumber(e)],
      ...(!assigned && e.note ? [['판정 사유', e.note] as [string, string]] : []),
      ...(e.exceptionReason ? [['예외 판정 사유', e.exceptionReason] as [string, string]] : [])],
    cta: { label: '투고·심사 포털 열기', href: PORTAL },
    notice: { title: '포털에서 확인해 주세요', body: portalNotice }, footer: [AUTO_NOTE] });
}

export function providerEndpoint(): string | null {
  if (process.env.VERCEL_ENV === 'production') return 'https://api.resend.com/emails';
  // A local, isolated test can only use a loopback mail collector, never Resend.
  try {
    const db = new URL(process.env.SUPABASE_URL || '');
    const provider = new URL(process.env.REVIEW_MAIL_LOCAL_PROVIDER || '');
    if (!process.env.VERCEL_ENV && process.env.REVIEW_MAIL_LOCAL_TEST === 'true'
      && ['localhost', '127.0.0.1'].includes(db.hostname)
      && provider.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(provider.hostname)
      && provider.pathname === '/emails') return provider.href;
  } catch { /* Missing local settings disable the endpoint. */ }
  return null;
}

// v2 is independent so in-flight v1 provider payloads remain byte-for-byte stable.
function renderReviewSubmitted(e: MailEvent) {
  const portal = 'https://co-rnbd.org/chair.html';
  const heading = '심사의견 제출 알림';
  const subject = `${e.test ? '[테스트] ' : ''}[TVET Co-R&BD Conference ${e.editionYear}] ${heading}`;
  const lines = [e.test ? '이 메일은 심사의견 제출 알림 연결 확인용 테스트입니다. 실제 원고나 심사 제출을 의미하지 않으며 조치하지 않으셔도 됩니다.' : '',
    `${e.recipientName}님,`, e.conferenceTitle, '담당 원고의 심사의견이 제출되었습니다.',
    `원고: ${e.paperTitle}`, `접수번호: ${e.paperId.slice(0, 8).toUpperCase()} · ${TRACKS[e.track]}`,
    '원고 심사 관리에 로그인하여 최신 진행 상태와 제출된 심사의견을 확인해 주세요. 판정 전에는 현재 제출본의 심사 완료 요건을 확인해 주세요.',
    `원고 심사 관리: ${portal}`, '심사의견 본문과 심사위원 정보는 권한이 있는 계정으로 포털에서 확인해 주세요. 이 주소는 자동 발송용입니다.'].filter(Boolean);
  return committeeMail(ACADEMIC_COMMITTEE, subject, lines, {
    preheader: `${heading} · ${e.paperTitle}`, tagline: `TVET CO-R&BD CONFERENCE ${e.editionYear}`, eyebrow: e.conferenceTitle, heading,
    alert: e.test ? lines[0] : undefined, paragraphs: [`${e.recipientName}님,`, '담당 원고의 심사의견이 제출되었습니다.'],
    facts: [['원고', e.paperTitle], ['접수번호', receiptNumber(e)]],
    after: ['원고 심사 관리에 로그인하여 최신 진행 상태와 제출된 심사의견을 확인해 주세요. 판정 전에는 현재 제출본의 심사 완료 요건을 확인해 주세요.'],
    cta: { label: '원고 심사 관리 열기', href: portal },
    notice: { title: '포털에서 확인해 주세요', body: '심사의견 본문과 심사위원 정보는 권한이 있는 계정으로 포털에서 확인해 주세요.' }, footer: [AUTO_NOTE] });
}

// v3 leaves prior v1/v2 retry payloads unchanged.
function renderPaperSubmitted(e: MailEvent) {
  const portal = 'https://co-rnbd.org/chair.html';
  const revision = e.kind === 'paper_resubmitted';
  const heading = revision ? '수정본 재제출 알림' : '신규 논문 투고 알림';
  const subject = `${e.test ? '[테스트] ' : ''}[TVET Co-R&BD Conference ${e.editionYear}] ${heading}`;
  const lines = [e.test ? '이 메일은 투고 알림 연결 확인용 테스트입니다. 실제 논문 투고·수정본 재제출이 아니며 조치하지 않으셔도 됩니다.' : '',
    `${e.recipientName}님,`, e.conferenceTitle, revision ? '담당 원고의 수정본이 재제출되었습니다.' : '담당 분야에 새 논문이 투고되었습니다.',
    `원고: ${e.paperTitle}`, `접수번호: ${e.paperId.slice(0, 8).toUpperCase()} · ${TRACKS[e.track]}`,
    '원고 심사 관리에 로그인하여 현재 제출본과 진행 상태를 확인해 주세요.',
    `원고 심사 관리: ${portal}`, '원고 PDF와 저자 정보는 권한이 있는 계정으로 포털에서 확인해 주세요. 이 주소는 자동 발송용입니다.'].filter(Boolean);
  return committeeMail(ACADEMIC_COMMITTEE, subject, lines, {
    preheader: `${heading} · ${e.paperTitle}`, tagline: `TVET CO-R&BD CONFERENCE ${e.editionYear}`, eyebrow: e.conferenceTitle, heading,
    alert: e.test ? lines[0] : undefined,
    paragraphs: [`${e.recipientName}님,`, revision ? '담당 원고의 수정본이 재제출되었습니다.' : '담당 분야에 새 논문이 투고되었습니다.'],
    facts: [['원고', e.paperTitle], ['접수번호', receiptNumber(e)]], after: ['원고 심사 관리에 로그인하여 현재 제출본과 진행 상태를 확인해 주세요.'],
    cta: { label: '원고 심사 관리 열기', href: portal },
    notice: { title: '포털에서 확인해 주세요', body: '원고 PDF와 저자 정보는 권한이 있는 계정으로 포털에서 확인해 주세요.' }, footer: [AUTO_NOTE] });
}

// v4 confirms the stored submission snapshot; prior mail versions remain unchanged.
function renderAuthorReceipt(e: MailEvent) {
  const revision = e.kind === 'author_resubmission_receipt';
  const heading = revision ? '수정본 재제출 접수 확인' : '신규 투고 접수 확인';
  const subject = `${e.test ? '[테스트] ' : ''}[TVET Co-R&BD Conference ${e.editionYear}] ${heading}`;
  const receivedAt = new Date(new Date(e.manuscriptAt!).getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ') + ' KST';
  const lines = [e.test ? '이 메일은 투고자 접수 확인 연결 테스트입니다. 실제 논문 투고·수정본 재제출이 아니며 조치하지 않으셔도 됩니다.' : '',
    `${e.recipientName}님,`, e.conferenceTitle, revision ? '수정본 재제출이 접수되었습니다.' : '신규 논문 투고가 접수되었습니다.',
    `원고: ${e.paperTitle}`, `접수번호: ${e.paperId.slice(0, 8).toUpperCase()} · ${TRACKS[e.track]}`, `접수 시각: ${receivedAt}`,
    '이 메일은 위 접수 시각에 저장된 제출본의 접수 확인입니다. 내 원고에서 현재 제출본, 심사 진행과 판정을 확인해 주세요.',
    `내 원고: ${PORTAL}`, '접수 확인은 투고 계정의 인증된 이메일로 보냅니다. 이 주소는 자동 발송용입니다.'].filter(Boolean);
  return committeeMail(ACADEMIC_COMMITTEE, subject, lines, {
    preheader: `${heading} · ${e.paperTitle}`, tagline: `TVET CO-R&BD CONFERENCE ${e.editionYear}`, eyebrow: e.conferenceTitle, heading,
    alert: e.test ? lines[0] : undefined,
    paragraphs: [`${e.recipientName}님,`, revision ? '수정본 재제출이 접수되었습니다.' : '신규 논문 투고가 접수되었습니다.'],
    facts: [['원고', e.paperTitle], ['접수번호', receiptNumber(e)], ['접수 시각', receivedAt]],
    after: ['이 메일은 위 접수 시각에 저장된 제출본의 접수 확인입니다. 내 원고에서 현재 제출본, 심사 진행과 판정을 확인해 주세요.'],
    cta: { label: '내 원고 확인하기', href: PORTAL },
    notice: { title: '접수 확인 안내', body: '접수 확인은 투고 계정의 인증된 이메일로 보냅니다.' }, footer: [AUTO_NOTE] });
}

// v5 registration notices: no paper fields; the registration must still be in the mailed state at send time.
function parseRegistrationEvent(e: Record<string, unknown>): MailEvent | null {
  const kind = e.kind as RegistrationKind;
  const days = e.attendanceDays;
  if (e.version !== 5 || !text(e.eventId, 36, 36) || !UUID.test(e.eventId)
    || !text(e.registrationId, 36, 36) || !UUID.test(e.registrationId)
    || e.registrationStatus !== REGISTRATION_KINDS[kind]
    || !text(e.category, 20, 1) || !Object.hasOwn(CATEGORIES, e.category)
    || !Array.isArray(days) || days.length < 1 || days.length > 2 || !days.every(d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d))
    || !text(e.recipient, 254, 3) || !EMAIL.test(e.recipient) || !text(e.recipientName, 120, 1)
    || !text(e.conferenceTitle, 250, 1)
    || !Number.isInteger(e.editionYear) || Number(e.editionYear) < 2020 || Number(e.editionYear) > 2200
    || e.note !== '' || (e.test !== undefined && typeof e.test !== 'boolean')) return null;
  return e as unknown as MailEvent;
}

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
function dayLabel(value: string) {
  const [y, m, d] = value.split('-').map(Number);
  return `${m}월 ${d}일 (${WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]})`;
}

export function registrationCodes(id: string, name: string) {
  const number = id.slice(0, 8).toUpperCase();
  return { number, depositor: name.replace(/\s+/g, '') + number.slice(0, 4) };
}

function renderRegistration(e: MailEvent) {
  const kind = e.kind as RegistrationKind;
  const heading = kind === 'registration_received' ? '참가 신청 접수 확인' : kind === 'registration_confirmed' ? '참가 확정 안내' : '참가 신청 취소 안내';
  const subject = `${e.test ? '[테스트] ' : ''}[TVET Co-R&BD Conference ${e.editionYear}] ${heading}`;
  const codes = registrationCodes(e.registrationId!, e.recipientName);
  const summary = `참가 구분: ${CATEGORIES[e.category!]}\n참가 날짜: ${e.attendanceDays!.map(dayLabel).join(' · ')}\n등록번호: ${codes.number}`;
  const body = kind === 'registration_received'
    ? ['참가 신청이 접수되었습니다. 위원장이 확인한 뒤 참가가 확정되며, 확정되면 다시 알려 드립니다.', summary,
      `계좌이체 입금자명: ${codes.depositor}`, '등록비, 입금 계좌와 환불 기준은 참가 신청 페이지에서 확인해 주세요.']
    : kind === 'registration_confirmed'
      ? ['참가가 확정되었습니다. 행사 당일 등록 데스크에서 이름을 확인합니다.', summary,
        `계좌이체 입금자명: ${codes.depositor}`, '등록비를 아직 납부하지 않았다면 참가 신청 페이지의 안내에 따라 납부해 주세요. 납부가 확인되면 마이페이지에서 영수증을 발급받을 수 있습니다.']
      : ['참가 신청이 취소되었습니다.', summary,
        '등록비를 이미 납부했다면 환불 기준과 절차는 이용약관(https://co-rnbd.org/terms.html#registration)을 확인해 주세요.',
        '신청 기간 안에는 참가 신청 페이지에서 다시 신청할 수 있습니다.'];
  const lines = [e.test ? '이 메일은 참가 신청 알림 연결 확인용 테스트입니다. 실제 참가 신청·확정·취소가 아니며 조치하지 않으셔도 됩니다.' : '',
    `${e.recipientName}님,`, e.conferenceTitle, ...body,
    `참가 신청 페이지: ${REGISTRATION_PAGE}`, '이 메일은 참가 신청 계정의 인증된 이메일로 보냅니다. 이 주소는 자동 발송용입니다.'].filter(Boolean);
  const facts: Array<[string, string]> = [['참가 구분', CATEGORIES[e.category!]], ['참가 날짜', e.attendanceDays!.map(dayLabel).join(' · ')], ['등록번호', codes.number]];
  if (kind !== 'registration_cancelled') facts.push(['입금자명', codes.depositor]);
  return committeeMail(ORGANIZING_COMMITTEE, subject, lines, {
    preheader: body[0], tagline: `TVET CO-R&BD CONFERENCE ${e.editionYear}`, eyebrow: e.conferenceTitle, heading,
    alert: e.test ? lines[0] : undefined, paragraphs: [`${e.recipientName}님,`, body[0]], facts,
    after: kind === 'registration_cancelled' ? body.slice(2) : body.slice(3),
    cta: { label: '참가 신청 페이지 열기', href: REGISTRATION_PAGE },
    notice: { title: '이 메일에 대해', body: '참가 신청 계정의 인증된 이메일로 보냅니다.' }, footer: [AUTO_NOTE] });
}

// v6 chair-approved operational announcement: the chair's subject and body, sent to one verified account.
function parseAnnouncementEvent(e: Record<string, unknown>): MailEvent | null {
  if (e.version !== 6 || !text(e.eventId, 36, 36) || !UUID.test(e.eventId)
    || !text(e.recipient, 254, 3) || !EMAIL.test(e.recipient) || !text(e.recipientName, 120, 1)
    || !text(e.conferenceTitle, 250, 1)
    || !Number.isInteger(e.editionYear) || Number(e.editionYear) < 2020 || Number(e.editionYear) > 2200
    || !text(e.subject, 120, 2) || /[\r\n]/.test(e.subject) || !text(e.body, 5000, 10)
    || e.note !== '' || (e.test !== undefined && typeof e.test !== 'boolean')) return null;
  if (e.promotional !== undefined) {
    // Advertising needs the consent date and a working unsubscribe link; only a chair's own test may lack them.
    if (e.promotional !== true || (e.consentedAt !== undefined && (!text(e.consentedAt, 40, 20) || !Number.isFinite(Date.parse(e.consentedAt))))
      || (e.unsubscribeToken !== undefined && (!text(e.unsubscribeToken, 36, 36) || !UUID.test(e.unsubscribeToken)))
      || (e.test !== true && (e.consentedAt === undefined || e.unsubscribeToken === undefined))) return null;
  } else if (e.consentedAt !== undefined || e.unsubscribeToken !== undefined) return null;
  return e as unknown as MailEvent;
}

function renderAnnouncement(e: MailEvent) {
  const ad = e.promotional === true;
  const subject = `${e.test ? '[테스트] ' : ''}${ad ? '(광고) ' : ''}[TVET Co-R&BD Conference ${e.editionYear}] ${e.subject}`.replace(/[\r\n]/g, ' ');
  const paragraphs = e.body!.replace(/\r\n?/g, '\n').split(/\n{2,}/).map(part => part.trim()).filter(Boolean);
  const unsubscribe = e.unsubscribeToken ? UNSUBSCRIBE + e.unsubscribeToken : '';
  const footer = ad ? [
    e.consentedAt ? `이 메일은 ${kstDate(e.consentedAt)}에 광고성 정보 수신에 동의하신 분께 보내는 광고성 정보입니다.` : '이 메일은 광고성 정보 수신 동의자에게 보내는 광고성 정보입니다.',
    `전송자: ${ORGANIZING_COMMITTEE} · 연락처: ${OFFICE_REPLY_TO}`,
    unsubscribe ? `수신을 원하지 않으면 무료로 수신거부할 수 있습니다: ${unsubscribe}` : '테스트 메일에는 수신거부 링크가 비활성화되어 있습니다. 마이페이지에서 동의를 철회할 수 있습니다.',
  ] : [`이 메일은 ${e.conferenceTitle} 운영 안내입니다. 이 메일에 회신하면 사무국으로 전달됩니다.`];
  const lines = [e.test ? '이 메일은 발송 전 확인용 테스트입니다. 대상자에게는 아직 발송되지 않았습니다.' : '',
    `${e.recipientName}님,`, e.conferenceTitle, ...paragraphs, ...footer].filter(Boolean);
  const html = renderEmailHtml({
    preheader: paragraphs[0], tagline: `TVET CO-R&BD CONFERENCE ${e.editionYear}`, eyebrow: (ad ? '(광고) ' : '') + e.conferenceTitle, heading: e.subject!,
    alert: e.test ? lines[0] : undefined, paragraphs: [`${e.recipientName}님,`, ...paragraphs],
    notice: ad ? { title: '광고성 정보 안내', body: [footer[0], footer[1], unsubscribe ? '수신을 원하지 않으면 아래 수신거부 링크로 무료로 수신거부할 수 있습니다.' : footer[2]].join('\n') } : undefined,
    footer: ad ? [] : footer, footerLink: unsubscribe ? { label: '수신거부하기', href: unsubscribe } : undefined });
  const headers = unsubscribe ? { 'List-Unsubscribe': `<${unsubscribe}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } : undefined;
  return { subject, text: lines.join('\n\n'), html, ...(headers ? { headers } : {}) };
}

/** Advertising may not be sent 21:00–08:00 KST without separate night-time consent. */
export function inQuietHours(at = new Date()): boolean {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', hourCycle: 'h23' }).format(at));
  return hour >= 21 || hour < 8;
}

// v7 notice of a processed consent change (required within 14 days of the change).
function parseConsentNotice(e: Record<string, unknown>): MailEvent | null {
  if (e.version !== 7 || !text(e.eventId, 36, 36) || !UUID.test(e.eventId)
    || !text(e.recipient, 254, 3) || !EMAIL.test(e.recipient) || !text(e.recipientName, 120, 1)
    || (e.action !== 'granted' && e.action !== 'withdrawn')
    || !['mypage', 'registration', 'unsubscribe_link'].includes(String(e.source))
    || !text(e.processedAt, 40, 20) || !Number.isFinite(Date.parse(e.processedAt))
    || e.note !== '' || (e.test !== undefined && typeof e.test !== 'boolean')) return null;
  return e as unknown as MailEvent;
}

function renderConsentNotice(e: MailEvent) {
  const granted = e.action === 'granted';
  const result = granted ? '광고성 정보 수신 동의' : '광고성 정보 수신 동의 철회';
  const subject = `${e.test ? '[테스트] ' : ''}[TVET Co-R&BD Conference] ${result} 처리 결과`;
  const via = { mypage: '마이페이지', registration: '참가 신청', unsubscribe_link: '메일의 수신거부 링크' }[e.source!];
  const lines = [`${e.recipientName}님,`, `요청하신 ${result}가 처리되었습니다.`,
    `전송자: ${ORGANIZING_COMMITTEE}\n처리 일시: ${kstDateTime(e.processedAt!)}\n처리 결과: ${result}\n요청 경로: ${via}`,
    granted ? '학회·행사 홍보 메일을 받게 됩니다. 원하지 않으면 마이페이지나 홍보 메일의 수신거부 링크로 언제든 철회할 수 있습니다.'
      : '앞으로 홍보 메일을 보내지 않습니다. 참가 신청·투고·심사 등 서비스 이용에 필요한 안내 메일은 계속 발송됩니다.',
    `마이페이지: ${MYPAGE}`, `문의: ${OFFICE_REPLY_TO}`];
  return { subject, text: lines.join('\n\n'), html: renderEmailHtml({
    preheader: lines[1], heading: `${result} 처리 결과`, paragraphs: [lines[0], lines[1]],
    facts: [['전송자', ORGANIZING_COMMITTEE], ['처리 일시', kstDateTime(e.processedAt!)], ['처리 결과', result], ['요청 경로', via]],
    cta: { label: '마이페이지 열기', href: MYPAGE }, notice: { title: granted ? '수신 동의 철회 방법' : '안내 메일은 계속 발송됩니다', body: lines[3] },
    footer: [`문의: ${OFFICE_REPLY_TO}`] }) };
}

const kstDate = (value: string) => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', dateStyle: 'long' }).format(new Date(value));
const kstDateTime = (value: string) => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', dateStyle: 'long', timeStyle: 'short' }).format(new Date(value)) + ' (KST)';
