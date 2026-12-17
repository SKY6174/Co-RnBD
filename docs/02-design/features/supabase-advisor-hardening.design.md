# Supabase 접근 정책 정비 설계

[점검 계획](../../01-plan/features/supabase-advisor-hardening.plan.md) · [그룹 권한](group-permissions.design.md) · [인증 정책](email-verification-recovery.design.md)

- 공개 함수 49개의 경로·OID·인수·기본값·반환 형식과 호출 역할을 보존한다. [Supabase 권고](https://supabase.com/docs/guides/database/postgres/row-level-security#use-security-definer-functions)에 따라 권한이 필요한 기존 본문은 API에 노출되지 않는 app_private에 둔다. public은 고정된 대상에 인수를 그대로 넘기는 SECURITY INVOKER 함수다. 기존 본문에서 사용자·역할·인증 토큰 검사를 계속 수행한다. 비회원 사용은 반송 웹훅, 수신 거부, 문서 확인만 허용한다.
- [PostgreSQL 정책 규칙](https://www.postgresql.org/docs/current/sql-createpolicy.html)에 따라 12개 테이블의 인증 회원별 작업 31개를 통합한다. ALL을 각 작업에 포함하고 기존 행과 변경할 행에 대한 허용 조건을 독립적으로 OR 결합한다. 생략된 WITH CHECK는 원래 정책의 USING을 적용한다. 익명 사용자는 기존 공개 조건만 적용한다.
- 직접 접근이 허용되지 않은 비공개 테이블의 기본 차단을 명시한다. 발급 연번 카운터도 기존 소유자 함수로만 접근하는지 확인한다. 소유자 우회 동작과 객체별 GRANT를 보존한다.
- 기존 인증 기한과 연결 용량을 보존한다. 미사용 인덱스는 최신 누적 통계, 외래키와 조회 경로를 확인한다. 권고 수를 줄일 목적으로 조회를 실행하지 않는다.
- 변경 전후 함수 본문과 호출 규격, 정책 조건, 실제 회원별 결과를 비교한다. 운영에서는 읽기 전용 검증만 수행한다. 잠금 대기 2초, 단일 트랜잭션으로 적용한다. 실패하면 트랜잭션을 되돌리고, 적용 후 복구할 때는 기존 공개 함수 정의와 정책을 복원한 뒤 새 비공개 구현을 제거한다.
