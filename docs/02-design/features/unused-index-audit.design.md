# 미사용 인덱스 정리 설계

[계획](../../01-plan/features/unused-index-audit.plan.md) · [기존 인덱스](../../../supabase/migrations/20261217230000_cover_operational_foreign_keys.sql)

## 판단 기준

- Supabase [미사용 인덱스](https://supabase.com/docs/guides/database/database-linter?lint=0005_unused_index) 목록과 PostgreSQL 누적 스캔, 인덱스 정의, 제약·의존성, RLS와 앱의 실제 조건을 비교한다. 생성 시점이나 통계 초기화에 따라 관찰 기간이 다르므로 스캔 0회만으로 삭제하지 않는다.
- 외래키를 지원하는 유일한 선두 인덱스 10개를 보존한다. 참가자 상태별 공지, 회차별 최신 원고, 회차별 공개 세션 시간순 조회에 대응하는 3개도 보존한다.
- 제거할 일반 B-tree는 아래 3개다. 원고 한 건의 최신 버전은 기존 고유 인덱스를 역순으로 읽을 수 있다. 세션 집계는 미배정 원고도 포함해 앱에서 계산한다. 반송 처리의 주소 비교는 lower(recipient_email)을 쓰므로 원문 인덱스가 일치하지 않는다.

## 반영과 복구

운영 적용 직전 사용량과 실제 정의를 다시 확인한다. 트랜잭션 안에서 잠금 대기 시간을 2초로 제한하고 의존 객체 삭제를 금지한다. 기존 행, 역할, 권한, 통계에는 쓰지 않는다. 격리 환경에서 기존 쿼리와 외래키 연결, 삭제 후 동작, 재생성 후 정의를 검증한다.

이상이 있으면 다음 원본 정의로 별도 복구 마이그레이션을 적용한다.

```sql
create index paper_files_paper_version_idx on public.paper_files (paper_id, version desc);
create index papers_edition_assigned_session_idx on public.papers (edition_year, assigned_session)
  where assigned_session is not null;
create index review_email_recipient_email_idx on app_private.review_email_outbox (recipient_email);
```
