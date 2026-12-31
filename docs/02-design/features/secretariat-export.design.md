# 엑셀 다운로드 권한

[계획](../../01-plan/features/secretariat-export.plan.md)과 [사무국 관리자](conference-administrators.design.md), [명단](conference-roster-export.design.md), [종합 모니터링](monitor-export.design.md)을 따른다.

1. 등록 확인과 동일하게 현재 회차 portal_access의 staff_role이 secretariat이거나 role이 super_admin인 계정만 허용한다. 관리자, 위원, 심사 담당, 좌장 권한만으로는 허용하지 않는다. 페이지와 자료 범위는 기존 정책을 유지한다.
2. staff, chair, monitor의 다운로드 버튼은 기본적으로 숨기고 확인된 계정에 한해 연결한다. 공통 생성기에서 계정·회차·역할과 버튼의 현재 연결을 다시 검사한다. 권한 실패 시 기존 연결을 해제한다.
3. POST /api/roster-export에 사용자 토큰과 회차, 고정 보고서명만 보낸다. 서버는 Supabase에서 사용자를 인증하고 그 사용자로 portal_access를 다시 읽는다. 권한과 보고서 종류를 검증한 뒤에만 엑셀 통합 문서 서식 파일들을 제공한다. 캐시하지 않는다.
4. 원래의 브라우저 내 시트 생성은 유지한다. 명단, 검색어와 행 정보는 서버에 재전송하지 않는다. 조회가 허용된 화면의 수동 복사까지 제한할 수는 없다.
5. 운영 DB, 계정, 로그인 설정 변경은 없다. 로컬 합성 계정으로 역할·만료·회차·세션 전환 및 필터 동작을 확인한다. 배포 후 비로그인 접근 차단을 확인한다. 이전 배포로 복구 시 기존 다운로드 범위가 되살아나므로 필요하면 엑셀 버튼을 비활성화한 버전을 사용한다.
