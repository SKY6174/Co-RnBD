# 미사용 인덱스 검토 결과

[설계·원복 SQL](../02-design/features/unused-index-audit.design.md) · [마이그레이션](../../supabase/migrations/20261217233000_prune_unused_lookup_indexes.sql)

2026-12-17 21시 33분 KST 운영 조회에서 Supabase [미사용 인덱스](https://supabase.com/docs/guides/database/database-linter?lint=0005_unused_index) 16건 모두 `idx_scan`과 `idx_tup_read`가 0이고 `last_idx_scan`이 비어 있었다. DB 통계 초기화 시점은 8월 26일 KST이고 쿼리 통계는 9월 26일 KST부터다. 인덱스마다 생성 시점은 다르며 최근 추가한 5건은 관찰 기간이 짧다. 통계를 초기화하지 않았다.

## 제거 대상 3개

| 인덱스 | 크기 | 실제 사용 경로와 판단 |
| --- | ---: | --- |
| `paper_files_paper_version_idx` | 16 KiB | submission.js와 최종 파일 확인 함수는 원고 한 건의 버전을 내림차순으로 읽는다. `paper_files_paper_id_version_key` 역순 스캔이 동일한 정렬과 외래키 연결을 지원한다. |
| `papers_edition_assigned_session_idx` | 8 KiB | 배정된 원고만 포함한다. chair.js는 미배정 원고도 가져와 화면에서 집계한다. 회차·상태 인덱스와 배정 유효성 제약은 유지한다. |
| `review_email_recipient_email_idx` | 16 KiB | record_email_feedback은 lower(recipient_email)로 대기·재시도 건을 처리한다. 원문 열 인덱스와 조건이 다르다. 상태·재시도 시각 및 발송 ID 인덱스는 유지한다. |

누적 쿼리 문장에서 원문 이메일 일치 검색과 배정값 필터를 찾지 못했다. 통계에 나타나지 않는 함수 내부 문장이 있을 수 있어 최신 함수 정의, 정책, 호출 코드도 확인했다. 제거할 인덱스에는 종속 객체와 고유성·복제 식별자·클러스터 지정이 없다.

## 유지 대상 13개

| 인덱스 | 근거 |
| --- | --- |
| `announcements_created_by_idx`, `announcements_confirmed_by_idx` | 공지 작성자와 확정자 외래키 |
| `checkin_points_created_by_idx` | 체크인 지점 생성자 외래키 |
| `checkin_scans_registration_idx`, `checkin_scans_scanned_by_idx` | 참가 신청과 스캔 담당자 외래키 |
| `conference_staff_edition_year_idx` | 운영진 위촉 회차 외래키 |
| `email_suppressions_source_idx` | 발송 차단 근거가 된 메일 외래키 |
| `program_session_speakers_speaker_idx` | 세션 연사 외래키 |
| `reviews_revoked_by_idx` | 심사 배정 해제자 외래키 |
| `session_presentations_session_idx` | 발표 세션 외래키 |
| `attendee_registrations_status_idx` | announcement_recipients의 참가 확정자 등 상태 조건 |
| `papers_edition_created_at_idx` | monitor.js의 회차별 최신순 원고 목록 |
| `program_sessions_edition_published_starts_idx` | program.js의 회차별 공개 세션 시작순 목록 |

앞의 10개는 해당 외래키 열로 시작하는 유일한 일반 인덱스다. 마지막 3개는 실제 필터·정렬과 맞으므로 규모가 커진 뒤 실행 계획을 재확인한다. 40 KiB 정리의 주된 효과는 중복 유지 비용 감소다.

## 격리 PostgreSQL 17 검증

- 합성 파일 128개에서 원고별 최신 버전 조회가 기존 전용 인덱스에서 고유 인덱스의 `Index Only Scan Backward`로 바뀌었다. 전체 내림차순, 중복 버전 거부, 타 회원 접근 차단을 확인했다.
- 변경 전후 메일 전달 결과, 발표자 현황·신청, 신청 메일, 심사 알림, 원고 철회, 출판 동의 SQL 검증 7종이 통과했다. 합성 데이터는 롤백했다.
- public·app_private 제약 253개(외래키 68개)의 정의와 Storage 포함 RLS 정책을 비교했다. 인덱스 수만 131개에서 128개로 변경됐다. 복구 SQL 적용 후 인덱스 131개의 정의가 변경 전과 일치했다.
