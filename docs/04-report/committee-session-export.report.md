# 위원회·좌장·세션 참석 현황 엑셀 다운로드

[계획](../01-plan/features/committee-session-export.plan.md) · [설계](../02-design/features/committee-session-export.design.md) · [검증](../03-analysis/committee-session-export.analysis.md)

운영 현황 세 탭의 상세 목록에 엑셀 다운로드를 추가했다. 검색·필터에 맞는 모든 행을 현재 회차와 목록 이름이 들어간 파일로 저장한다. 세션 참석 명단은 선택한 세션 단위로 내보내며 좌장 전용 계정에는 담당 세션만 제공한다. 기존 데이터베이스와 API, 열람 기록을 유지했다.

데스크톱과 모바일에서 합성 자료를 사용해 파일의 행과 열, 세션 전환 및 권한별 범위를 검사했다. 이후 운영 명단의 항목이나 조회 권한을 바꿀 때는 scripts/verify-roster-export.py에서 두 계정 유형의 결과를 함께 확인한다.
