# Supabase 보안·성능 점검 결과

2026-12-18 · [설계](../02-design/features/supabase-advisor-hardening.design.md) · [검증 SQL](../../scripts/verify-supabase-advisors.sql)

## 운영 점검과 조치 기준

최초 진단은 보안·성능·상태 검사 완료, 7개 유형의 대상 114건이다. 목록이 20건에서 잘리는 유형은 카탈로그의 전체 함수 실행 권한과 역할·명령별 정책을 별도로 대조했다.

| Supabase 권고 | 최초 | 조치 |
| --- | ---: | --- |
| [비회원 권한 상승 함수](https://supabase.com/docs/guides/database/database-linter?lint=0028_anon_security_definer_function_executable) | 3 | 발송 피드백, 수신 거부, 증빙 검증만 기존 토큰·코드 검사와 함께 유지 |
| [회원 권한 상승 함수](https://supabase.com/docs/guides/database/database-linter?lint=0029_authenticated_security_definer_function_executable) | 49 | 위 3개를 포함한 49개의 구현을 app_private로 분리하고 공개 함수는 호출자 권한으로 위임 |
| [중복 허용 정책](https://supabase.com/docs/guides/database/database-linter?lint=0006_multiple_permissive_policies) | 31 | 12개 테이블에서 명령별 허용 조건 통합. 익명 공개 프로그램 조회 조건은 분리 |
| [정책 없는 RLS](https://supabase.com/docs/guides/database/database-linter?lint=0008_rls_enabled_no_policy) | 17 | 소유자 전용 테이블 직접 접근 차단 명시. 별도로 발급 연번 카운터 1개도 동일하게 보호 |
| [인증 서버 고정 연결 수](https://supabase.com/docs/guides/deployment/going-into-prod) | 1 | 운영 Auth Performance에서 10개 고정을 17%로 전환. 최대 60개 중 10개 유지 확인. 인스턴스 크기가 바뀌면 한도도 조정됨 |
| [이메일 인증 만료 시간](https://supabase.com/docs/guides/platform/going-into-prod#security) | 1 | 사용자 승인에 따른 [공통 48시간](../02-design/features/email-verification-recovery.design.md) 유지 |
| [미사용 인덱스](https://supabase.com/docs/guides/database/database-linter?lint=0005_unused_index) | 12 | [이전 검토](unused-index-audit.analysis.md) 후 통계·제약 재확인. 9개는 외래키별 유일한 선두 인덱스, 3개는 참가자 상태·최신 원고·공개 세션 조회용 |

별도 관리 화면에서 바꾼 연결 설정은 필요할 때 Absolute 10으로 복구할 수 있다. 웹 배포나 마이그레이션으로 인증 설정이 변경되지는 않는다.

## 기능·권한 검증

- 변경 전 운영과 격리 DB의 기존 정책 84개, 공개 함수의 인수·반환 형식과 본문 해시가 일치했다. 로컬의 넓은 기본 실행 권한과 운영 권한이 다른 점을 확인하고 대상 49개를 운영 기준으로 검증했다. 운영 Data API에서 app_private 직접 선택 요청은 PGRST106으로 차단됐다.
- 격리 DB의 변경 전후 역할·테이블·작업 조합 70건에 대해 기존 행 조건과 새 행 조건의 최상위 OR 항을 정렬해 비교했다. 차이는 없었다. 기존 상승 권한 함수의 본문 해시 49개가 비공개 구현과 일치하고 호출자별 실행 권한 및 공개 규격도 일치했다. 사용자별 접근 검사는 계속 비공개 함수 본문에서 수행한다.
- 격리 DB에서 자동 등록, 운영 권한, 메일, 심사, 증빙, 보존·폐기 등 롤백 SQL 19종 통과. 재무 보존 테스트는 현재의 발급 개시 시점과 위원장 자동 등록을 반영했다.
- 합성 계정 5개로 로그인과 프로필, 원고 제출·2인 심사·수정·최종본, 참가 신청·중복 거부·확정·체크인, 증빙 3종 발급·인쇄·취소와 소유권 검증을 통과했다.
- 복구 연습은 격리 DB의 트랜잭션에서 비공개 구현 정의로 공개 함수를 교체하고 신규 구현을 RESTRICT로 제거한 뒤, 기존 정책을 재구성했다. 이전 정책 84개와 공개 함수 63개의 본문 해시가 일치했다.
