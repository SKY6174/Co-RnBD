# TVET Co-R&BD Conference 2026 사이트 시안

행사 안내와 논문 투고·심사 사이트입니다. Next.js App Router가 첫 화면과 `cfp.html`, `submission.html` 등 기존 공개 URL을 제공합니다. 일반 참가 신청은 `registration.html`, 공개 세션·연사는 `program.html`, 위원장 운영 화면은 `operations.html`입니다. 모집공고 원문 초안은 [CFP 문서](../outputs/co-rbd-2026-cfp-draft.md)에서 확인할 수 있습니다.

`archive.html`은 위원장이 공개한 지난 학회를 연도별로 보여 줍니다. `edition.html`은 연도별 행사 정보와 공개 프로그램으로 연결합니다. 2026의 상세 소개와 CFP는 기존 페이지에 남기고, 다음 회차가 활성화되면 첫 화면은 새 회차 안내로 이동합니다. 위원장은 운영 화면에서 미래 회차 초안을 만들고, 기존 회차가 종료된 뒤 현재 회차를 전환합니다. 아카이브에는 공개 승인된 행사 정보와 프로그램만 포함됩니다.

## 구조와 로컬 보기

```sh
cd site
npm ci
npm run dev
```

브라우저에서 `http://localhost:3000/`를 엽니다. `app/`은 TypeScript 라우트와 API, `content/`는 현재 승인된 페이지 본문, `public/legacy/`는 기존 DOM 기반 투고·운영 클라이언트의 호환 계층입니다. `public/assets/`에 이미지가 있습니다. 기존 `*.html` 주소는 Next rewrite로 유지됩니다. `npm run typecheck`와 `npm run build`로 빌드를 확인합니다. 로컬 연결 설정은 `site/.env.local`에 `SUPABASE_URL`과 `SUPABASE_PUBLISHABLE_KEY`를 입력합니다. 서비스 역할 키는 넣지 않습니다.

## 현재 범위

로그인 후 실제 저장 흐름은 별도 일회성 로컬 Supabase에서 검사합니다. 운영 `.env`나 원격 링크를
복사하지 않고, 합성 계정 5개와 합성 원고·PDF·신청·납부 내역만 생성합니다. Docker와 CLI 3.0.0이 필요합니다.
출력 폴더는 새 경로를 사용하고 Git에 올리지 않습니다. 다음 명령은 저장소 루트 기준입니다.

```sh
npm --prefix site ci
npm --prefix site run build
python3 scripts/prepare-lifecycle-env.py --output /tmp/co-rnbd-e2e-my-run
uv run --with playwright playwright install chromium
uv run --with playwright --with pymupdf --with pypdf python scripts/verify-authenticated-lifecycle.py --environment /tmp/co-rnbd-e2e-my-run
```

실제 Auth·RLS·Storage와 브라우저에서 프로필, 초안/PDF, 투고, 2인 심사, 수정·재투고·최종본 확인,
참가 신청·확정·체크인, 발급기관·납부 저장, 문서 3종 발급·인쇄·취소를 검사합니다.
결과는 출력 폴더의 `results.json`과 화면·합성 PDF에서 확인합니다. `.env.local-status.json`은 테스트용
관리자 키가 포함된 비공개 파일이므로 공유하지 않습니다. 종료 시 준비 스크립트가 출력한 해당
workdir의 `stop` 명령으로 **이번 테스트 프로젝트만** 중지합니다. `stop --all`은 사용하지 않습니다.
메일은 로컬 메일함만 사용하며 Google/Naver 실제 OAuth와 외부 결제·메일 발송은 포함하지 않습니다.

전체 페이지 읽기 전용 호환성 검사(Python Playwright, Chromium·WebKit): 저장소 루트에서 실행합니다.
페이지 목록은 `site/lib/pages.ts`에서 읽으며 1440px·390px, 기존 HTML/clean URL, API·공개 DB 조회,
익명 접근 차단, 자산 일치, 메뉴·탭 키보드 동작을 검사합니다. 운영 계정으로 로그인하거나 신청·원고·메일을 생성하지 않습니다.
이 검사는 인증 후 투고·심사·등록·문서 발급의 쓰기 생명주기를 대신하지 않습니다.

```sh
uv run --with playwright playwright install chromium webkit
uv run --with playwright python scripts/verify-site-compatibility.py --base https://co-rnbd.org --output /tmp/co-rnbd-compatibility
```

- 행사명·목적·발표 분야·1박 2일 프로그램·CFP 요약·참가 안내
- 국·영문 CFP 전문과 확정/가안 일정의 구분
- 모바일 메뉴와 날짜별 프로그램 탭
- 확정 개최일·동부캠퍼스·일반 참가신청 마감과 원고 접수 연장 일정 표시
- Supabase 기반 일반 참가 신청(계정당 1건), 위원장 확인·체크인, 초안/공개 연사·세션 관리. 현재 참가신청은 시범 운영으로 열려 있으며 등록비·결제 기능은 없습니다.

## 공개 전 연결할 항목

1. 동부캠퍼스 세션별 호실, 공동주최·주관·로고, 연사, 등록비 승인
2. 기관 발급 행사 URL과 공식 사무국 이메일
3. 운영 승인 후 참가 신청 단계 열기와 발표자 별도 등록 절차 확정
4. 개인정보 안내, 환불 기준, 숙박·셔틀·자료집 공개 범위
5. 실제 원고 제출·등록·체크인 흐름의 권한별 검수

2026 회차 원고 접수는 열려 있습니다(2026-11-15 운영자 결정으로 조기 개방, 투고 시작일 11.30 경과 후 2026-12-01 안내문에서 조기 접수 문구 삭제). 일반 참가신청·심사 입력은 시범 운영으로 열어 두며, 최종본 접수는 별도로 닫혀 있습니다. 심사 입력은 2026-11-07 운영자 요청으로 개방합니다. 원고와 신청 정보는 운영 DB에 저장됩니다. 위원장은 `operations.html`에서 두 접수 상태와 마감, 투고 안내문을 관리하고, `chair.html`에서 원고 배정·판정을 수행합니다. 개최일은 2027년 1월 20–21일, 장소는 울산과학대학교 동부캠퍼스(행정본관, 1대학관), 일반 참가신청 마감은 2027년 1월 11일 18:00 KST입니다. 발표자는 채택 후 같은 참가 신청 화면에서 발표자로 신청하며 세부 프로그램은 가안입니다.

## 투고 시스템 운영 설정

Google OAuth 앱에 입력할 공개 문서: [개인정보처리방침](https://co-rnbd.org/privacy.html), [서비스 이용약관](https://co-rnbd.org/terms.html). 홈페이지와 투고 화면의 푸터에서도 연결됩니다. 개인정보처리자·문의처·보유기간은 운영자가 확인한 값으로 기재했습니다. 계정·투고·심사·참가 신청 자료는 학회 종료일인 2027년 1월 21일까지 보유하므로, 종료 후 Supabase Auth·데이터베이스·Storage 및 백업의 파기 절차를 실제 운영 계획에 반영해야 합니다. 등록비 납부·환불 확인 기록과 발급한 영수증·거래명세서는 국세기본법 제85조의3에 따라 5년간 분리 보관한다고 공지했습니다. 현재 `registration_billing`·`registration_documents`는 참가 신청을 `on delete` 규칙 없이 참조하므로, 파기 전에 증빙 스냅샷을 보존하면서 나머지 개인정보를 지우는 절차를 먼저 마련해야 합니다. 방침의 국외 이전 표는 Vercel(미국 등)과 Resend(미국)를 기재하며, Supabase 데이터는 서울 리전(ap-northeast-2)입니다. 처리 업체나 리전이 바뀌면 방침도 함께 수정합니다.

1. Vercel 프로젝트의 Root Directory를 `site/`, Framework Preset을 `Next.js`로 설정하고 `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`를 설정합니다. 이 두 값만 `/api/config`에서 공개합니다. 서비스 역할 키는 웹·Vercel 공개 환경변수에 넣지 않습니다.
2. Supabase Auth의 Site URL을 `https://co-rnbd.org`로, 허용 Redirect URL에 `https://co-rnbd.org/submission.html`을 등록합니다. 이메일 제공자와 이메일 확인을 활성화하고, 본운영 전 전용 SMTP를 연결합니다. 이메일·비밀번호 가입, 로그인, 비밀번호 재설정 메일이 이 설정을 사용합니다. 기본 Supabase 발송 서비스는 테스트 용량이 제한됩니다.
   인증 메일 4종의 제목과 HTML은 `supabase/config.toml` 및 `supabase/templates/`에 버전 관리하며, 운영 프로젝트의 Authentication → Emails에도 적용했습니다. `supabase/config.toml`에는 로컬 개발용 값(`auth.email.enable_confirmations = false` 등)이 포함되어 있습니다. CLI는 루트 [버전 기준과 실행 안내](../README.md#supabase-cli-3)를 따릅니다. 운영 설정을 변경하기 전에는 `sh scripts/supabase.sh config diff --remote=lvtdnrmwunahgwutafhv`로 전체 설정을 비교해야 합니다(저장소 루트에서 실행).
   웹메일에서 연결을 거부하면 브라우저에서 [이메일 인증](https://co-rnbd.org/submission.html#email-verification)을 열고 가입·초대 주소와 최신 메일의 8자리 번호를 입력합니다. 이전 메일에 번호가 없으면 같은 화면에서 인증 메일을 다시 요청합니다. 번호와 링크를 타인에게 전달하지 마세요.
   [이메일 인증 유효시간](https://supabase.com/docs/guides/auth/auth-email-passwordless)은 가입·초대·비밀번호 재설정·이메일 변경·이메일 로그인 공통으로 48시간입니다. 권장 상한 24시간보다 길어 링크 유출에 주의해야 합니다. 변경 시 Management API의 `mailer_otp_exp`(172800초)와 메일 본문의 안내를 함께 관리합니다. 운영 프로젝트에 로컬 설정 전체를 푸시하지 마세요.
3. Google Cloud OAuth 웹 앱을 만들고 Google 제공자 화면에 표시된 Supabase callback URL을 Google의 승인된 리다이렉트 URI에 등록합니다. Client ID/Secret은 Supabase Auth Providers의 Google 설정에만 입력합니다.
4. Naver 개발자 앱에 Supabase 사용자 지정 provider의 callback URL을 등록합니다. Supabase Auth의 Custom OAuth Provider를 `custom:naver`로 만들고 Authorization URL `https://nid.naver.com/oauth2.0/authorize`, Token URL `https://nid.naver.com/oauth2.0/token`, UserInfo URL `https://co-rnbd.org/api/naver-userinfo`를 사용합니다. Naver 프로필의 중첩된 `response` 객체를 Next.js Route Handler가 표준 `sub`/`email`/`name`으로 변환합니다. Naver의 PKCE 지원 여부 및 토큰 교환 방식은 실제 앱 자격증명으로 확인해야 합니다. 제공자 설정이 지원하지 않으면 Naver 버튼은 열지 말고 별도 인증 어댑터를 검토합니다.
   로그인 검증이 끝나면 Vercel 환경변수 `NAVER_OAUTH_ENABLED=true`를 설정하고 다시 배포합니다. 그전에는 Naver 버튼이 비활성화됩니다. Google 버튼은 Supabase의 제공자 활성화 상태를 자동으로 따릅니다.
5. 위원장으로 사용할 계정이 한 번 로그인한 후 Supabase SQL Editor에서 해당 이메일을 확인하고 아래처럼 최초 역할을 부여합니다. 이 역할은 웹에서 셀프 부여할 수 없습니다.

```sql
insert into public.staff_roles (user_id, role)
select id, 'chair' from auth.users where email = 'chair@example.edu'
on conflict (user_id) do update set role = excluded.role;
```

6. 위원장 계정으로 로그인한 뒤 **학회 운영 관리**의 **논문투고·심사 관리**에서 원고 접수, 심사, 최종본 단계와 공개 안내문을 설정합니다. 마감 시각은 한국시간으로 입력하며, 비워 두면 시간 제한이 없습니다. 심사위원은 `chair.html`에서 먼저 로그인한 계정 이메일로 배정하고 원고당 2명을 필수 배정합니다. 배정 전 저자·소속·과제 이해관계를 확인한 뒤 심사 입력 단계를 엽니다.
6-1. 2026 회차 Final Call(2026-12-31 변경) · 원고 접수 마감 2027-01-02 18:00, 1차 심사 마감 2027-01-04 12:00, 채택·수정 요청 통보 2027-01-07, 수정본 재제출 마감 01-08 18:00, 일반 참가신청 및 재심사 마감 01-11 18:00, 최종 발표자 등록 및 최종본 제출 마감 01-13 18:00(모두 KST). 수정본(‘수정 요청’ 후 재제출된 원고) 심사에는 별도의 **재심사 마감**(`conference_settings.re_review_deadline`, 2027-01-11 18:00)이 적용되므로 심사 마감을 바꿀 필요가 없습니다. 첫 심사는 01-04 낮 12시 마감 후 닫히고 재심사는 01-11까지 열립니다. 심사 입력(`reviews_open`)은 재심사가 끝날 때까지 켜 둡니다. 경미한 수정은 '채택'(의견 반영 조건)으로 판정해 재심사를 줄입니다.
7. 판정은 저장 즉시 저자의 작업 공간에 표시되며 인증된 투고 계정 이메일에도 안내합니다. 채택 후 최종본 제출 단계를 열면 저자가 같은 원고에서 최종 PDF를 올릴 수 있습니다. 최종본은 저자와 위원장만 열람합니다. 자료집·웹 공개는 별도 승인 후 진행합니다.

## 참가·프로그램 운영

`supabase/migrations/20260927010351_conference_operations.sql`을 적용한 뒤 위원장은 `operations.html`에서 일반 참가 신청을 열고, 신청을 확인·확정하고, 현장 체크인을 기록합니다. 회원은 `registration.html`에서 기존 계정으로 로그인하고 참가 날짜를 선택합니다. 이름과 소속은 기존 `profiles` 정보를 사용합니다. 취소 후 접수 기간 안에는 다시 신청할 수 있습니다. 발표자는 같은 양식에서 참가 구분 '논문·사례 발표자'(presenter)로 신청합니다. 이 구분은 해당 회차 채택 원고의 소유자 또는 인증된 이메일이 저자 목록에 있는 계정만 선택할 수 있고(`app_private.is_presenter_eligible`), 일반 참가 신청이 닫힌 뒤에도 `conference_settings.final_deadline`까지 신청할 수 있습니다(2026-11-15 운영자 결정).

연사와 세션은 기본적으로 비공개입니다. 위원장이 사용 동의와 일정·장소를 확인하고 각각 공개로 바꾸면 `program.html`에 표시됩니다. 홈페이지의 1박 2일 시간표는 계속 운영 가안으로 표시됩니다. 결제는 사이트에서 진행하지 않습니다(계좌이체 후 위원장이 납부를 확인). 참가확인증·영수증·거래명세서는 증빙 발급 관리에서, 참가 신청 안내 메일은 아래 ‘참가 신청 안내 메일’ 절차로 운영합니다.

### 세션 좌장 업무

`supabase/migrations/20260928005708_kics_session_chair.sql` 적용 후 위원장은 `operations.html`의 **세션 좌장·발표 운영**에서 구두·포스터 세션마다 가입된 계정 이메일로 좌장을 지정합니다. 채택 원고의 최종 발표 형태가 세션과 일치할 때만 해당 원고와 실제 발표자를 배정할 수 있습니다. 공개용 좌장 이름은 세션 편집의 별도 입력란에서 승인 후 설정합니다.

배정된 좌장은 `session-chair.html`에서 자기 세션의 발표 제목과 발표자, 연결된 QR 참석자 이름·소속을 보고, 발표 여부·우수발표 후보 추천·진행 메모를 저장합니다. 모든 발표의 출석을 확인한 후 보고서를 제출하며, 제출 뒤 수정은 위원장이 재개해야 합니다. 이 권한은 원고 심사·채택 판정·PDF·전체 회차 참가자 명단 열람을 포함하지 않습니다. 좌장과 저자 계정이 같은 원고인 경우 배정을 막지만, 같은 기관·과제 등 추가 이해관계는 위원장이 직접 확인해야 합니다.

좌장 선정 방식, 일반 참가 등록 연계, 우수발표 시상 기준은 아직 확정되지 않았습니다. 추천 기록은 비공개 운영 자료이며 수상 결정이 아닙니다. KICS 2026 추계학술발표회의 [좌장 업무 안내](https://conf.kics.or.kr/2026f/journalRegister)를 역할 설계 참고로 사용했으며, KICS의 접수일·등록비·저작권 양도 정책은 적용하지 않았습니다.

## 슈퍼 관리자의 권한 설정

[업무 메뉴 → 권한 설정](https://co-rnbd.org/operations.html#permission-management)에서 현재 회차의 공동위원장, 조직위원장, 조직위원, 학술위원장, 학술위원, 심사위원, 좌장과 사무국 1·2티어의 권한과 명단을 확인합니다. 슈퍼 관리자 계정은 공동위원장 명단에서 제외하며 이 화면에서 위촉할 수 없습니다. 일반 관리자는 이 메뉴 및 전용 API를 사용할 수 없습니다.

- 위원회와 사무국 담당자는 인증 이메일로 지정합니다. 다른 위촉이 이미 유효하면 해제 후 지정합니다. 위촉 기간은 행사 종료 30일 후까지입니다. 지정 해제 시 계정을 보존합니다.
- 사무국 1티어는 현재 회차 운영 관리자, 2티어는 일반 사무국입니다. 티어 변경은 기존 위촉의 만료일을 유지합니다. 1티어에는 인증 이메일과 일치하는 사무국 명단 연결이 필요합니다. 명단에 없는 계정은 확인 후 프로필 이름·소속과 인증 이메일로 등록합니다. 다른 명단 연결과 충돌하면 변경을 중단합니다.
- 심사위원은 분야별 심사위원 풀, 좌장은 프로그램의 세션별 좌장 지정·해제 화면으로 이동합니다. 학술위원 지정과 분야별 판정 담당 지정은 별도입니다.
- 그룹별 권한 화면의 서버 함수는 `20261217210000_super_permission_groups.sql`에 있습니다. 두 마이그레이션 적용으로 기존 위촉과 심사위원 명단을 변경하지 않습니다. 중단 시 새 함수의 실행 권한을 회수하고 웹을 이전 버전으로 복원합니다.

## 공동위원장 현황 모니터링

`staff_roles.is_super_admin`은 위원장 역할에 추가되는 운영 권한 표식입니다. 송경영의 확인된 `kysong@uc.ac.kr` 및 `song.kyoung.young@gmail.com` 계정에만 마이그레이션 `20260927151538_super_admin_monitor.sql`이 이를 부여합니다. 셀프 승격은 불가능합니다. 두 계정은 투고·심사 화면에서 로그인한 뒤 **운영 현황 → 참가·투고 종합 모니터링**으로 `monitor.html`에 이동할 수 있습니다.

현재 회차의 일반 참가신청과 논문을 상태별로 집계하고, 목록을 검색·필터링·새로고침할 수 있습니다. 상단 엑셀 버튼은 회차 전체 집계와 각 목록의 검색·필터 결과를 세 시트에 저장합니다. 표 위의 버튼은 해당 목록만 저장합니다. 슈퍼 관리자는 초안도 볼 수 있고, 현재 회차 관리자는 제출된 원고만 볼 수 있습니다. 원고 PDF와 심사 정보는 제외합니다. 파일에 포함된 개인정보는 행사 운영 목적으로만 사용하세요. 단계·참가 설정은 학회 운영 관리에서, 원고 배정·판정은 전용 원고 심사 관리 화면에서 진행합니다.

관련 설계: [`docs/02-design/features/paper-submission-system.design.md`](../docs/02-design/features/paper-submission-system.design.md). [Google OAuth](https://supabase.com/docs/guides/auth/social-login/auth-google), [사용자 지정 OAuth](https://supabase.com/docs/guides/auth/custom-oauth-providers), [Naver API](https://developers.naver.com/docs/login/api/api.md).

## DB 연결과 화면 응답

웹 배포 전에 `20261217220000_portal_access.sql`을 적용합니다. `portal_access()`는 로그인 본인의 회차·역할만 조회하고 기존 RLS와 역할 함수를 따릅니다. 공통 메뉴와 본문은 진행 중인 계정 확인을 공유합니다. 완료된 권한을 캐시하지 않으며 학회 운영의 각 탭은 선택 시 로드합니다.

브라우저용 Supabase JS는 잠금 파일에 고정한 공식 UMD 번들을 빌드에서 정적 모듈로 제공합니다. 버전을 올릴 때 `app/vendor/` 경로 및 버전 검사, `components/legacy-page.tsx` 사전 로드와 `public/legacy/conference-client.js`의 import 주소를 함께 갱신합니다. 정적 모듈에 프로젝트 키나 세션을 넣지 않습니다.

[측정 조건과 검증 결과](../docs/03-analysis/db-integration-performance.analysis.md)를 참고하세요. 이전 버전으로 복구할 경우 웹을 먼저 되돌린 뒤 추가한 함수의 실행 권한을 회수합니다.

## 업무 메뉴와 사이트맵

업무 메뉴 마지막의 `사이트맵`은 학회 안내·참여 페이지와 로그인한 운영진에게 허용된 업무 및 하위 메뉴를 보여 줍니다. 운영 현황은 위원장·위원·사무국에 등록 현황(등록 확인), 회원가입 현황, 위원회 현황, 좌장 현황, 세션 참석 현황을 제공합니다. 좌장 단독 계정은 담당 세션의 좌장 현황과 세션 참석 현황만 조회합니다. 등록 확인은 운영 현황의 등록 현황에서, 증빙 발급은 학회 운영 관리의 참가 신청 설정에서 엽니다.

현재 회차 관리자와 심사위원 배정 권한이 있는 운영진은 운영 현황에서 원고 심사 관리로 이동하고, `접수 원고 → 접수·판정 통계` 및 `심사위원 풀 → 심사위원 활동`에서 기존 조회 목록을 엽니다. 다른 조회 전용 운영진은 운영 현황의 `학술 현황`에서 두 목록을 선택합니다. 기존 `/staff.html#submissions`와 `/staff.html#reviewers`는 동일 권한과 열람 기록을 사용합니다.

관리자는 원고 심사 관리에서 **심사 현황 → 접수 원고 → 심사위원 풀 → 발표 편성**을 조회합니다. 기존 운영 명단 권한과 열람 기록을 사용합니다. 관리자의 접수 원고에는 제출자와 배정·제출 건수를 표시하고, 원고별 심사자 이름·심사의견·첨부 파일·판정 사유·변경 버튼은 제공하지 않습니다. 별도 심사 담당 역할이 있으면 해당 심사 권한에 따른 화면을 사용합니다.

## 세션 참석과 입구 QR 스캔

위원회와 사무국은 **운영 현황 → 세션 참석 현황**에서 세션별 집계와 명단을 조회할 수 있습니다. 위원장과 사무국은 **QR 스캔**에서 프로그램 세션을 연결한 스캔 위치를 만들고 각 실 입구에서 사무국이 본인 계정으로 로그인해 담당 위치를 선택하고 **카메라로 스캔**을 누릅니다. 2026 회차에는 세션1~4, 포스터, 만찬 위치를 먼저 제공합니다. 프로그램이 편성된 후 기존 위치에 세션을 연결할 수 있습니다. 같은 세션에서는 한 사람당 한 번 기록되며, 최초 스캔은 행사 체크인에도 반영됩니다. 좌장은 **좌장 업무**에서 자신이 담당하는 세션의 참석자 이름·소속을 참고할 수 있습니다.

참가 확정자는 **마이페이지 → 나의 QR**에서 QR과 이름·소속을 함께 보여 줄 수 있습니다. QR 이미지는 마이페이지에서 저장할 수 있습니다.

## 원고 심사 관리

`/chair.html`은 공동위원장과 학술위원장이 분야별 심사위원 풀과 배정을 관리하는 화면입니다. 학술위원장과 분야 담당 학술위원은 원고를 검토하고 판정을 확정합니다. 시스템 위원장은 기존 운영 권한으로 최종본을 확인합니다. 로그인 후 돌아오며, 기존 `/submission.html#chair`도 이 화면으로 이동합니다. 초안은 목록에서 제외합니다. 같은 제출본에 유효한 심사위원 2명이 필수이며, 수정본은 새 심사 배정을 만들어 과거 의견을 보존합니다. 교체 시 이전 배정의 접근 권한을 회수하고 사유를 기록합니다.

판정 공개는 저자 포털에 즉시 반영되며 인증된 투고 계정 이메일에도 안내합니다. 2명 미만 배정 상태에서는 판정할 수 없습니다. 심사위원장이 2명 배정 후 심사 미완료 상태에서 예외 판정을 할 때는 저자에게도 공개할 사유가 필요합니다. 학술위원장과 분야 담당 학술위원은 2건의 심사가 모두 완료되어야 판정할 수 있습니다. `paper_events`는 DB에서 기록하는 위원장 전용 이력이고, `paper_final_checks`는 확인한 최종 PDF 버전을 기록합니다. 새 최종본 업로드 시 최신 버전은 다시 확인해야 합니다.

## 마이페이지와 증빙 자동 발급

`/mypage.html`에서 회차별 본인 참가 내역과 참가확인증·영수증·거래명세서를 확인하고 인쇄/PDF 저장할 수 있습니다. 위원장은 `/document-admin.html`에서 발급기관 정보를 입력하고 자동 발급을 켠 뒤, 참가자별 등록비와 외부에서 확인한 납부 내역을 저장합니다. 등록비 면제는 0원으로 지정합니다. 온라인 결제/환불은 실행되지 않습니다.

참가 확정이 기본 조건이며 참가확인증은 체크인, 영수증은 양수 금액의 실제 납부 확인이 추가로 필요합니다. 거래명세서는 납부 증명이 아닙니다. 발급 당시 정보를 DB가 생성·고정하며 사용자 입력으로 금액/기관/이름을 위조할 수 없습니다. 납부 내역 변경 시 기존 금융 증빙은 취소되며 새 발급번호로 재발급할 수 있습니다. 이미 내려받거나 인쇄한 사본은 회수할 수 없습니다.

운영 DB에는 기관·등록비·납부 예시를 넣지 않습니다. 실운영자는 확인된 기관 정보와 실제 납부 자료를 입력해야 합니다. 일반 개인정보 보유기간(현재 공지: 2027-01-21)은 연장하지 않았고, 납부·증빙 기록만 5년 분리 보관을 공지했습니다. 행사 후 참가자가 증빙을 다시 내려받는 기능을 운영하려면 그전에 보유기간과 안내를 확정해야 합니다.


### 행사 후 참가 신청 파기와 증빙 5년 분리 보관

`20261115090000_financial_record_retention.sql`은 개인정보처리방침 4항의 파기 절차를 DB에 구현합니다.
행사가 끝난 회차의 참가 신청·납부·증빙 행을 지우되, 실제 납부·환불 확인 기록과 발급한 영수증·거래명세서
(취소분 포함, 발급 당시 스냅샷)는 계정과 연결되지 않은 `app_private.financial_record_archive`에 옮겨 보관합니다.
참가확인증, 면제·미납 납부 행, 참가 날짜·체크인·참가 구분은 보관하지 않습니다. 앱 역할(anon/authenticated)과
service_role은 보관 테이블과 함수에 접근할 수 없으며, 관리자(SQL Editor 또는 CLI의 postgres)만 실행합니다.

1. 행사 종료일 다음 날 이후, 영수증 재발급·환불 처리가 끝났는지 위원장에게 확인합니다.
2. 미리보기로 대상 건수와 최소 보관 종료일을 확인합니다. 아무것도 바꾸지 않습니다.

   ```sql
   select app_private.preview_registration_purge(2026);
   ```

3. 보관 종료일을 정합니다. 기준은 국세기본법 제85조의3의 "법정신고기한이 지난 날부터 5년"이며, 법정신고기한은
   산학협력단의 회계연도·신고 세목에 따라 달라지므로 회계 담당 부서에 확인한 날짜를 사용합니다. 함수는 마지막
   납부·발급·취소일로부터 5년보다 짧은 날짜를 거부합니다.
4. 확인 문구와 함께 실행합니다. 보관 복사 → 누락 검증 → 증빙·납부·신청 삭제가 한 트랜잭션으로 처리되고, 중간에
   실패하면 아무것도 바뀌지 않습니다. 다시 실행해도 이미 보관된 기록과 보관 종료일은 바뀌지 않습니다.

   ```sql
   select app_private.archive_and_purge_registrations(2026, date '<회계 담당 확인 날짜>', 'PURGE REGISTRATIONS 2026');
   ```

5. 결과 JSON의 보관·삭제 건수가 미리보기와 같은지 확인하고 실행 일시와 건수를 운영 기록에 남깁니다. 개인정보는 남기지 않습니다.

보관 종료일이 지난 기록은 pg_cron 작업 `co-rnbd-financial-retention`이 매일 03:30(KST)에 삭제합니다
(`app_private.purge_expired_financial_records()`). 세무 조사 등으로 열람이 필요하면 관리자가 SQL Editor에서 조회합니다.

이 절차를 마치면 회원 프로필을 지워도 납부·증빙 외래키 때문에 실패하지 않습니다. 같은 회차의 나머지 개인정보는 다음 절의
"행사 후 회차 개인정보 파기"로 처리합니다. 이 절차의 격리 검증(롤백 전용, 합성 `@example.test` 계정만 사용):

```sh
docker exec -i <로컬 일회성 DB 컨테이너> psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q < scripts/verify-financial-retention.sql
```

### 행사 후 회차 개인정보 파기 (원고·심사·계정·PDF)

`20261115180000_post_event_purge.sql`은 참가 신청 파기 **이후** 같은 회차의 나머지 개인정보를 파기합니다.
2026-11-15 운영자 결정에 따라 다음은 보관합니다.

- 자료집 공개에 동의한 채택 원고: 제목·분야·저자 이름·소속·최종 PDF 경로를 계정과 분리된
  `app_private.proceedings_archive`에 옮기고 최종 PDF 파일은 남깁니다. 이메일은 보관하지 않습니다.
- `staff_roles`가 있는 운영자 계정
- 공개(`is_published`)된 연사·세션

나머지(모든 원고 행·저자·파일 기록·심사·이력·최종본 확인·공개 동의, 이메일 발송 대기열, 분야 위원 명부, 좌장·발표 운영
기록, 비공개 연사·세션)는 한 트랜잭션에서 삭제합니다. 그다음 운영자가 아닌 계정 중 **행사 종료 다음 날(KST) 이후 가입·로그인
기록이 없고** 다른 회차 참가 신청이 없는 계정을 삭제합니다. 다른 회차 자료가 남은 계정은 건너뜁니다.

1. 행사 종료 후 참가 신청 파기(위 절차)를 먼저 마칩니다. 남아 있으면 이 함수가 거부합니다.
2. 미리보기로 건수를 확인합니다. 동의 없이 채택된 원고 수(`accepted_without_consent`)를 보고, 저자에게 확인할 원고가 있으면 이때 처리합니다.

   ```sql
   select app_private.preview_edition_purge(2026);
   ```

3. 실행합니다. 실패하면 아무것도 바뀌지 않습니다.

   ```sql
   select app_private.purge_edition_personal_data(2026, 'PURGE EDITION 2026');
   ```

4. Storage의 PDF를 지웁니다(SQL로는 Storage 객체를 지울 수 없습니다). 저장소 루트에서 실행하며, 기본은 목록만 보여 주는
   dry-run이고 `--apply` 후 `DELETE <n> FILES`를 입력해야 삭제합니다. 원고 행도 자료집 보관 기록도 없는 PDF만 대상입니다.

   ```sh
   python3 scripts/purge-paper-pdfs.py
   python3 scripts/purge-paper-pdfs.py --apply
   ```

5. 결과 건수와 실행 일시를 운영 기록에 남깁니다. Supabase 백업과 Resend 발송 기록은 각 서비스의 보관 기간이 지나면 삭제됩니다.

자료집 보관 원고는 관리자가 SQL Editor에서 `app_private.proceedings_archive`로 조회하고 PDF는 Storage에서 내려받습니다.
저자가 삭제를 요청하면 해당 행을 지우고 같은 스크립트로 PDF를 지웁니다. 격리 검증(롤백 전용):

```sh
docker exec -i <로컬 일회성 DB 컨테이너> psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q < scripts/verify-edition-purge.sql
```

## 분야별 심사위원 풀과 판정

공동위원장과 학술위원장은 `/chair.html`의 **분야별 심사위원 풀·판정 담당 구성**에서 심사위원의 가입 이메일을 등록합니다.
현재 회차의 해당 분야에 등록된 활성 심사위원 중 인증된 계정만 배정할 수 있습니다. 미가입·미인증 이메일은
계정 연결 대기로 표시되며, 가입·인증 후 후보 목록에 자동 표시됩니다. 비활성화한 심사위원을 새로
배정할 수 없으며, 진행 중인 배정을 바꾸려면 원고에서 교체합니다.

슈퍼 관리자는 **심사위원 풀 → 관리**에서 분야 하나 또는 해당 이메일의 현재 회차 심사위원 등록 전체를 선택하고 삭제를 확인합니다. 삭제는 이후 배정과 자동 재심 후보에서 제외합니다. 계정, 분야 담당 학술위원 역할, 기존 심사와 배정은 유지되며, 진행 중인 배정 변경은 해당 원고에서 별도로 처리합니다. 잠시 배정만 중단하려면 비활성화를 사용합니다. 삭제한 분야는 다시 등록할 수 있습니다.

시스템 위원장이 분야 담당 학술위원을 지정합니다. 학술위원장과 분야 담당 학술위원은 투고 화면의
**원고 배정·심사 관리**에서 현재 제출본의 심사 2건을 검토하고 수정 요청·채택·반려를 확정합니다.
저자는 인증된 투고 이메일로 판정 사유를 받고, 포털에서 익명 심사의견을 확인합니다. 수정본은
같은 접수번호에서 새 배정과 재심을 거칩니다. [운영 절차](../docs/02-design/features/paper-review-operations.design.md)

접수 연번은 `papers.receipt_no`에 저장합니다. 회차별 최초 제출 순서로 DB가 부여하고, 재제출·철회해도 바뀌지 않으며 삭제한 번호는 다시 쓰지 않습니다.
화면과 엑셀이 이 열을 조회하므로 `20270102090000_paper_receipt_numbers.sql`과 `20270102110000_admin_overview_receipt_no.sql`을 먼저 적용한 뒤 웹을 배포합니다.

격리된 로컬 환경에서 실제 이메일 로그인·PDF 투고·2인 심사·두 분야 AE·수정/재심/채택/반려 및 접근 차단:

```sh
npm --prefix site ci
npm --prefix site run build
python3 scripts/prepare-lifecycle-env.py --output /tmp/co-rnbd-editorial-new-run
uv run --with playwright --with pymupdf python scripts/verify-field-editor-review.py --environment /tmp/co-rnbd-editorial-new-run
```

운영 `.env`는 사용하지 않습니다. 합성 계정과 원고는 로컬에만 생성되며 `editorial-results.json`과 화면 PNG가
출력됩니다. 로컬 환경 종료는 준비 스크립트가 출력한 해당 프로젝트의 `stop` 명령을 사용합니다.


## 심사 이메일 자동 알림

배정 전에는 [심사위원 가입 안내](https://co-rnbd.org/submission.html?reviewer=1)를 공유할 수 있습니다.
심사위원 풀에 등록한 이메일과 같은 계정으로 인증한 후 배정합니다. 이메일 가입은 10자 이상 비밀번호와 확인 입력이 필요하며, 네이버와 Google은 제공자 로그인으로 진행합니다.

배정과 재심 요청에는 감사 인사, 한국시간 마감, 평가 기준과 제출 방법을 안내합니다. 바로가기의 배정 ID는 로그인한 본인의 현재 배정 목록에서만 찾습니다. 재심 요청은 기존 공동위원장·학술위원장 참조 규칙을 유지합니다.

기존 매분 작업이 심사 마감 72시간·24시간 전에 미제출자 본인에게만 알림을 예약합니다. 재심은 재심 마감이 없으면 1차 마감을 따릅니다. 기한 미설정, 입력 종료, 제출, 거절, 배정 해제, 이전 제출본 및 수신 차단은 제외합니다. 지연된 작업은 한국시간으로 해당 날짜 안에서만 처리하고 기준 시각 이후의 신규 배정에는 지난 알림을 보내지 않습니다. 원고 상세에서 발송 상태를 확인할 수 있습니다.

배포 시 새 메일을 처리할 웹을 먼저 배포한 뒤 `20261217190000_review_deadline_reminders.sql`을 적용합니다. 알림만 중지하려면 비공개 알림 후보 뷰의 기존 필터에 `and false`를 추가한 마이그레이션으로 생성 및 대기 발송을 함께 막을 수 있습니다. 발송 서비스가 이미 접수한 메일은 회수할 수 없습니다.

`20261107142850_review_email_notifications.sql`은 배정·판정 트랜잭션에 비공개 outbox를 기록합니다.
발송은 pg_net → 운영 Vercel `/api/review-notifications` → Resend로 진행하며 pg_cron이 매분 응답을
회수하고 최대 8회 재시도합니다. 이벤트·provider 중복 방지 키를 고정하고 최초 시도 23시간 이후에는
불명확한 요청을 자동 재전송하지 않습니다. 철회/거절/새 제출본/새 판정/수신 주소 변경으로 오래된
대기 요청은 취소합니다. 이미 서비스가 접수한 메일은 회수할 수 없습니다.

배정·판정 수신자는 심사 배정 계정 또는 원고 소유자의 **인증된 로그인 이메일**입니다. 임의 연락 이메일이나
공동저자 전체에 보내지 않습니다. PDF·서명 URL·심사위원 신원은 보내지 않습니다. 위원장과 유효한
담당 AE가 원고 상세의 **이메일 알림 처리 상태**를 볼 수 있습니다. 배정 권한만 있는 담당자는 배정과 마감 알림 내역만 확인합니다. ‘발송 서비스 접수 완료’는 수신함
도착 확인이 아닙니다. 실패·불확실 상태는 운영자가 provider 기록을 확인한 뒤 처리해야 합니다.

초기 migration은 발송 비활성입니다. 다음 순서로 연결합니다.

1. Resend에서 `co-rnbd.org` 발신 도메인을 인증하고 해당 도메인 발송 전용 API key를 준비합니다.
   기존 Supabase Auth의 `auth.co-rnbd.org` SMTP key는 교체하지 않습니다.
2. Vercel `co-rnbd` 프로젝트의 **production 서버 환경변수**로 `RESEND_API_KEY`와
   최소 32자 무작위 `REVIEW_MAIL_WEBHOOK_SECRET`을 저장하고 재배포합니다. Preview에는 넣지 않습니다.
3. 같은 hook 비밀을 Supabase Vault의 `review_email_webhook_token`으로 저장합니다. SQL Editor의
   secret 입력 또는 인증된 운영 도구를 사용하며 값은 저장소·문서·로그에 기록하지 않습니다.
4. production의 무인증 POST가 401인지, 두 비밀이 일치하는지 확인한 뒤 관리자 권한으로
   `update app_private.review_email_config set enabled=true where id;`를 실행합니다.
5. 지정된 테스트 계정에만 `is_test=true`인 명시적 연결 확인 메일을 보내고 provider 상태를 확인합니다.
   실제 논문 배정/판정은 기존 RPC를 사용합니다. 과거 이벤트를 일괄 재생하지 않습니다.

중지/롤백은 `update app_private.review_email_config set enabled=false where id;` 후 이전 production
배포를 복원합니다. 응답 회수는 계속 진행되며 대기열과 발송 기록을 삭제하지 않습니다. Auth SMTP,
논문·심사·운영 단계는 바꾸지 않습니다. 학회 종료 후 개인정보 파기 범위에 outbox와 provider 기록도
포함해야 합니다. private config/worker/outbox는 일반 사용자에게 공개하지 않습니다.

격리 검증은 위 준비 명령 후 아래를 실행합니다. localhost 수집기 외 provider는 허용하지 않습니다.

```sh
uv run --with playwright --with pymupdf python scripts/verify-review-email.py --environment /tmp/co-rnbd-email-new-run
```


### 사무국 답장 주소 (Zoho)

사무국 대표 메일함은 `office@co-rnbd.org`이며, 업무 메일함은 Zoho에서 운영하고 자동 발송은 기존 Resend를 사용합니다.
답장 주소를 지원하는 API를 먼저 배포하고, Zoho의 MX·SPF·DKIM 및 대표 메일함 송수신을 확인한 뒤
`20261115165917_office_reply_to.sql`을 적용합니다. 새 알림의 비공개 payload에 `replyTo`를 기록하고
API가 Resend `reply_to`로 전달합니다. 기존 대기 알림은 이전 본문과 중복 방지 키를 유지합니다.
롤백은 먼저 `snapshot_review_email_reply_to` 트리거를 제거하고, `replyTo`가 있는 미완료 알림이
소진될 때까지 호환 API를 유지합니다. 기존 알림 행을 수정하거나 재생하지 않습니다.
Zoho의 상담·답장 기록과 Resend 자동 발송 기록은 별도로 관리하며, 인증 SMTP 설정도 유지합니다.

### 반송·스팸 신고 처리 (Resend webhook)

`20261117090000_email_delivery_feedback.sql`과 `/api/resend-webhook`은 outbox로 보낸 메일의 전달 결과를
기록합니다. 영구 반송·스팸 신고·Resend suppression 주소는 `app_private.email_suppressions`에 들어가며,
같은 주소의 대기 알림과 이후 새 알림은 `recipient_suppressed`로 취소됩니다. 일시 반송은 기록만 합니다.
원고 상세 알림 목록에 수신 서버 전달·반송·스팸 신고가 표시됩니다. Auth 메일 등 outbox 밖의 발송은 무시합니다.

1. migration을 적용하고 production을 배포합니다. webhook을 등록하기 전에는 동작하지 않습니다.
2. Resend → Webhooks → Add endpoint: `https://co-rnbd.org/api/resend-webhook`, 이벤트
   `email.delivered`, `email.delivery_delayed`, `email.bounced`, `email.complained`, `email.suppressed`.
3. 발급된 signing secret(`whsec_…`)을 Vercel production 서버 환경변수 `RESEND_WEBHOOK_SECRET`에 저장하고
   재배포합니다. Preview에는 넣지 않습니다. DB 기록용 비밀은 기존 `REVIEW_MAIL_WEBHOOK_SECRET`/Vault
   `review_email_webhook_token`을 그대로 씁니다.
4. 지정 테스트 계정에 `is_test` 알림을 보내고 해당 outbox 행의 `delivery_state='delivered'`를 확인합니다.

주소가 정정되어 다시 보내야 하면 `delete from app_private.email_suppressions where email=lower('<주소>');`
후 새 알림부터 발송됩니다. 취소된 과거 알림은 재생하지 않습니다. 중지는 Resend에서 webhook을 비활성화합니다.
전달·수신 거부 기록은 원본 outbox 행에 묶여 행사 후 파기 때 함께 삭제됩니다. 검증: `scripts/verify-email-delivery-feedback.sql`.

### 운영 공지 메일 (위원장 승인형)

`20261117120000_chair_announcements.sql`과 운영 페이지의 **운영 공지 메일** 섹션입니다. 위원장이 대상 그룹
(참가 확정자, 참가 신청자, 투고자, 채택 원고 투고자, 초안만 있는 회원, 심사위원) 하나를 고르고 제목·본문을 저장한 뒤
**나에게 테스트 발송** → 받은 메일 확인 → **대상자에게 발송 확정**(수신자 수 직접 입력) 순서로 보냅니다.
내용을 고치면 테스트를 다시 보내야 하고, 확정 시점 수신자 수가 달라지면 거부됩니다. 이메일 인증 계정에만, 계정당 한 통,
수신 거부 주소 제외로 기존 outbox에 쌓이며 worker가 분당 2통씩 보냅니다. 회신은 office@로 갑니다.
아직 보내지 않은 메일은 목록의 **남은 발송 취소**로 멈춥니다. 이미 발송된 메일은 회수할 수 없습니다.
비광고성 운영 안내만 보냅니다. Resend 일일 한도(플랜별)를 넘는 대상이면 나눠 보내거나 플랜을 먼저 확인합니다.
검증: `scripts/verify-chair-announcements.sql`.

### 홍보 메일 수신 동의와 발송

`20261117130000_marketing_consent.sql`. 회원은 마이페이지의 **홍보 메일 수신** 카드나 참가 신청의 선택 체크(기본 해제)로
동의하고 마이페이지·메일의 수신거부 링크(`/api/unsubscribe`)로 철회합니다. 동의·철회 이력은
`app_private.marketing_consent_events`에 남고, 처리 결과는 `consent_notice` 메일로 바로 알립니다(법정 14일 이내).
운영 공지의 **홍보 수신 동의자 (광고)** 대상은 동의 후 2년이 지나지 않은 인증 계정에만 보내며, 제목 앞 `(광고)`,
본문 끝 동의 일자·전송자·연락처·수신거부 링크, `List-Unsubscribe` 한 번 클릭 헤더가 자동으로 들어갑니다.
확정은 발송이 08:00–21:00 KST 안에 끝날 때만 가능하고, 서버도 야간 홍보 발송 요청을 거절합니다.
철회하면 그 회원의 대기 중 홍보 메일은 `consent_withdrawn`으로 취소됩니다. 2년마다 동의 여부를 알리는 통지는
첫 동의 후 2년(2028-11) 전에 별도로 준비해야 합니다. 검증: `scripts/verify-marketing-consent.sql`.

## 심사의견 제출 → AE·심사위원장 알림

`20261107150629_review_submitted_notifications.sql`은 실제 최초 제출 및 제출 후 의견·추천 변경 시
담당 분야의 유효한 AE와 알림 수신으로 지정한 심사위원장에게 개별 통보합니다. 임시저장과 같은 내용
재저장은 제외하며 겸임 계정은 같은 이벤트에 한 통만 받습니다. 심사 본문·추천·심사위원 신원은 메일에
넣지 않으며 `/chair.html`에서 확인합니다. 현재 회차·분야·인증·AE 이해관계와 발송 직전 권한을 검사합니다.

새 알림은 기본 비활성입니다. migration → v2 메일을 지원하는 production 배포 후 관리자 권한으로
`app_private.review_email_config.review_submitted_chair_ids`에 실제 chair 권한 계정의 UUID 목록을 넣고
`review_submitted_enabled=true`로 켭니다. 심사위원장 권한이 있다는 이유만으로 모든 계정에 발송하지 않습니다.
수신 계정을 바꾸면 해당 목록과 staff_roles를 함께 확인합니다. 기존 enabled 설정과 키를 재사용합니다.

새 알림만 중지/롤백하려면 `review_submitted_enabled=false`로 바꾼 뒤 이전 배포를 복원합니다.
새 kind 대기 요청은 보존·정지되며 기존 배정·판정 큐는 계속 처리합니다. 이미 접수한 메일은 회수할 수 없습니다.


## 신규 투고·수정본 재제출 → AE·심사위원장 알림

`20261107153715_paper_submitted_notifications.sql`은 정상 완료된 신규 투고와 수정본 재제출을 구분해
담당 AE와 지정 심사위원장에게 알립니다. 초안·임시저장·실패한 제출은 제외하고 같은 제출본의 감사
이벤트를 다시 기록해도 수신자별 한 통만 생성합니다. PDF·초록·저자 목록은 이메일로 보내지 않습니다.

기존 편집 담당자 선택기와 `review_submitted_chair_ids` 수신 설정을 공유합니다. 같은 종류의 현재
회차·분야·인증·이해관계·역할 회수 검사를 적용하며 발송 전 제출본 시각을 다시 확인합니다.
이전 제출본과 권한이 회수된 수신자는 대기 메일을 취소합니다. 기존 키·SMTP·hook을 재사용합니다.

기본 `paper_submitted_enabled=false`입니다. migration → v3 지원 production 배포 → 기존 위원장 수신자
확인 후 이 flag만 true로 켭니다. 중지/롤백은 이 flag를 false로 한 뒤 이전 배포를 복원합니다.
새 두 kind 대기열을 보존하며 기존 배정·판정·심사의견 제출 알림은 계속 처리합니다.


## 투고자 접수 확인 메일

`20261107160147_author_receipt_notifications.sql`은 신규 투고·수정본 재제출이 완료되면 원고 소유자의
인증된 로그인 이메일로 각각 접수 확인을 보냅니다. 연락 이메일·공동저자 전체에 보내지 않습니다.
제목·접수번호·분야·해당 접수 시각(KST)·내 원고 링크를 안내하며 PDF·초록·심사 결과를 넣지 않습니다.

과거의 정상 제출 이벤트를 대조하므로 이후 판정·재제출이 있어도 해당 제출본의 접수 확인은 유효합니다.
소유권/인증 주소 변경이나 제출 증거 삭제·불일치는 취소합니다. 같은 제출본 이벤트 replay는 한 통으로
합칩니다. 초안·임시저장·실패한 제출은 접수 확인 대상이 아닙니다. 새 trigger는 enqueue만 합니다.

기본 `author_receipt_enabled=false`이며 migration → v4 서버 배포 후 true로 켭니다. 기존 편집자 알림과
독립적이고 기존 dispatcher/cron이 처리합니다. 중지/롤백은 새 flag=false와 이전 배포 복원으로 진행하며
큐/접수 기록을 보존합니다. 키·SMTP·운영 단계를 재설정하지 않습니다.

### 참가 신청 안내 메일 (v5)

참가 신청 접수(신청·재신청), 위원장 확정, 취소(본인·위원장) 때 신청자의 인증된 로그인 이메일로 한 통씩
보냅니다. 참가 구분·날짜·등록번호·입금자명과 참가 신청 페이지 링크만 담고, 등록비·계좌·환불 기준은
페이지를 안내합니다. 발송 시점에 신청이 이미 다른 상태로 바뀌었으면 그 메일은 취소합니다. 구분·날짜만
바꾸는 수정은 메일을 보내지 않습니다.

기본 `registration_enabled=false`이며 꺼져 있는 동안에는 큐에 쌓지도 않습니다. migration → v5 서버 배포
후 `update app_private.review_email_config set registration_enabled = true;`로 켭니다. 중지는 false로
되돌리면 되고, 이미 쌓인 참가 신청 메일은 발송을 보류합니다. 검증: `scripts/verify-registration-emails.sql`.

### 운영진 명단 조회 (조직위원장·학술위원장·사무국)

위원장은 `operations.html`의 **운영진 명단 조회 권한**에서 가입·이메일 인증을 마친 계정에 역할(조직위원장·학술위원장·사무국)과
만료일(기본 행사 종료 30일 후, 최대 180일 후)을 지정해 조회 권한을 줍니다. 운영진은 `staff.html`에서 등록자(신청·확정·취소, 등록비 납부
상태·금액·방법·납부일, 체크인), 논문 제출자, 심사위원, 좌장 명단을 조회합니다. 슈퍼 관리자와 해당 회차의 사무국만 **등록 현황 → 상세 목록**에서
참가 확정·체크인·신청 취소를 처리하고 최근 처리 기록을 볼 수 있습니다. 기존 등록 확인 주소는 이 화면으로 연결됩니다. 명단 조회 권한은 위원장 권한(`staff_roles`)과 분리된
`app_private.conference_staff`에 저장하며, 명단은 `staff_list_*` 함수로만 정해진 열을 반환합니다. 원고 PDF·심사의견·심사위원별
배정 원고는 보이지 않습니다. 열람할 때마다 `app_private.staff_access_log`에 기록하고(위원장 화면에서 확인), 2년 뒤 자동 삭제합니다.
검증: `scripts/verify-staff-lists.sql`.

## 투고·심사 작업 공간

로그인 작업 공간은 내 원고·수정 요청·남은 심사를 요약하고, 현재 프로필/원고/심사 단계에 맞는 다음 작업을
안내합니다. 내 원고와 심사 배정은 제목·접수번호 검색, 상태 필터와 초기화를 지원합니다. 탭은 좌우 화살표와
Home/End 키로 이동합니다. 필터를 바꿔도 열려 있는 양식의 입력을 지우지 않습니다.

편집 화면은 선택한 분야의 배정/심사/판정/최종본 상태를 집계합니다. 원고의 현재 제출본에 해당하는 유효 심사
2건만 진행률에 반영하며, AE의 배정·최종본 확인 권한을 추가하지 않습니다. 상세 빠른 이동과 이메일 이력
접기를 제공하고, 확인이 필요한 발송 기록이 있으면 이력을 펼칩니다. 자동 발송 규칙/키/DB 권한은 유지합니다.

위 `verify-review-email.py`를 마친 **같은 격리 환경**에서 후속 UI 접근성 검사를 실행합니다.
이 검사는 해당 합성 `example.test` 계정 3개의 비밀번호를 일회성 값으로 바꾸며 운영 계정에는 접근하지 않습니다.
axe-core 4.14.0의 SHA-256을 검사하고 Chromium/WebKit의 WCAG A/AA·반응형·읽기 상태를 검증합니다.

```sh
curl --fail --silent --show-error https://cdn.jsdelivr.net/npm/axe-core@4.14.0/axe.min.js -o /tmp/co-rnbd-axe-4.14.0.min.js
uv run --with playwright python scripts/verify-review-workspace.py --environment /tmp/co-rnbd-email-new-run --axe-script /tmp/co-rnbd-axe-4.14.0.min.js
```

결과는 `accessibility-results.json`과 `polished-*.png`에 기록합니다. 자동 검사 외 실제 보조기술 사용자 검수는
별도이며, 위 검사는 격리 환경의 로그인/투고/심사 생명주기 검증을 대체하지 않습니다.

## 지정 계정 운영 생명주기 검증

AE 겸임 계정의 편집 목록은 활성 담당 분야만 조회하고, 본인 소유·공동저자·이해관계 거절 원고를 제외합니다.
개인 심사 배정은 투고·심사 화면에서 그대로 확인합니다. DB의 판정 권한 검사를 대체하지 않습니다.

`scripts/verify-live-editorial.py`는 운영자가 특정 계정·수신자·테스트 원고로 **명시적으로 요청한 운영 검증**용이며
일반 CI에서 실행하지 않습니다. 비공개 JSON은 `chief`, `reviewer1`, `reviewer2` 이메일을 지정합니다.
기존 관리자 CLI 연결로 해당 인증 계정의 일회성 로그인을 준비하고, 이후 실제 화면에서만 제출·배정·심사·판정합니다.
비밀번호·회원 역할·운영 단계는 변경하지 않습니다. 원고 제목과 PDF에는 E2E TEST가 표시됩니다.

`--allow-production-test` 동의 인자와 Git 작업 폴더 밖의 비공개 출력 경로가 필수입니다. 다음 명령은 실제 원고
1건과 정상 workflow 알림 20건을 생성하므로 격리 검증 대신 일상적으로 실행하지 않습니다.

```sh
uv run --with playwright --with pymupdf --with certifi python scripts/verify-live-editorial.py --accounts /private/path/accounts.json --output /private/path/e2e-run --allow-production-test
```

중단 시 같은 출력 경로/`--phase`로 재개하며 완료 단계를 반복하지 않습니다. 수정 배포 뒤 `--phase audit`는 같은
원고의 AE 범위·판정 거절·두 심사위원의 PDF 두 버전 다운로드·저자 최종 의견을 확인합니다. `--phase close`로
테스트 세션만 만료하고 임시 인증 파일을 제거합니다. 본문/세션/수신 주소가 있는 결과와 PNG는 커밋하지 않으며,
메일은 provider ID와 실제 Delivered 기록을 별도로 대조합니다. 테스트 원고·심사·발송 이력은 보존합니다.
## 엑셀서식과 다운로드

- **엑셀서식**은 현재 목록과 같은 열로 구성한 빈 작성 양식입니다. 시트마다 입력할 100행을 준비하며, 조회 결과가 0건이어도 받을 수 있습니다. 파일명은 `_서식.xlsx`로 끝납니다.
- **엑셀 다운로드**는 기존 조회 범위와 검색·필터에 맞는 자료를 저장합니다. 발표 편성은 4개 시트, 종합 모니터링은 전체 집계와 참가신청·논문 투고 3개 시트로 구성합니다.
- 두 파일 모두 첫 행 고정과 필터, 상태별 강조, 선택 열의 드롭다운을 지원합니다. 심사위원 풀은 계정마다 한 행을 사용하고 여러 담당 분야와 역할은 셀 안에서 줄을 바꿉니다. 심사위원 풀 서식에는 중복된 가입 이메일이 강조됩니다. 파일을 편집해도 사이트의 자료는 바뀌지 않습니다.

### 심사위원 풀 엑셀 업로드

- 위원장·공동위원장·학술위원장은 **원고 심사 관리 → 심사위원 풀 → 엑셀 업로드**에서 작성한 엑셀서식이나 내려받은 명단을 선택합니다. 파일은 브라우저에서만 읽습니다. 원본 시트 이름과 첫 행을 유지하고 수식과 매크로는 제거해 주세요. 파일은 .xlsx 2MB 이하, 최대 5,000행, 한 번에 신규 500명까지입니다.
- 한 사람당 한 행에 이름, 가입 이메일, 담당 분야를 입력합니다. 여러 담당 분야는 줄바꿈 또는 쉼표로 구분합니다. 전문 분야는 각 40자 이내로 최대 8개입니다. 역할은 심사위원만 가능하며 상태를 비우면 활성입니다. 계정 연결은 인증된 가입 이메일로 확인합니다.
- 검사 결과에서 오류 행과 제외 사유를 확인하고 **신규 N명 추가**를 누르면 명단을 갱신합니다. 현 회차의 기존 이메일은 역할·분야·활성 여부에 관계없이 유지하며 파일에서 중복된 이메일은 첫 유효 행만 추가합니다. 기존 위원 수정은 개별 관리 기능을 이용하세요. 계정을 새로 만들거나 메일을 보내지 않습니다.

### 엑셀 다운로드 권한

운영 현황, 원고 심사 관리, 종합 모니터링의 엑셀서식과 다운로드는 해당 화면에 접근할 수 있는 현재 회차 사무국 1·2티어 및 기존 전용 슈퍼 관리자 계정으로 제한합니다. 위원회, 심사 담당자, 좌장의 화면 열람 권한은 유지됩니다. 이름이 같아도 권한을 공유하지 않습니다.

다운로드할 때마다 `POST /api/roster-export`에서 로그인 계정과 현재 회차의 역할을 확인합니다. 요청에는 사용자 인증 토큰과 회차, 고정된 보고서 이름만 필요합니다. 서버가 제공한 서식에 브라우저가 시트를 채우며 명단과 검색어는 서버로 다시 보내지 않습니다. [권한 설계](../docs/02-design/features/secretariat-export.design.md)
