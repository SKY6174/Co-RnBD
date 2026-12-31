# 심사위원 풀 엑셀 업로드

[계획](../01-plan/features/reviewer-excel-import.plan.md) · [설계](../02-design/features/reviewer-excel-import.design.md) · [검증](../03-analysis/reviewer-excel-import.analysis.md)

현재 회차의 위원장·공동위원장·학술위원장이 기존 서식 또는 내려받은 명단으로 새 심사위원을 추가할 수 있다. 파일을 선택하면 브라우저에서 행별 결과를 미리 보여준다. 확인 후 신규 후보만 서버로 보내고 명단을 갱신한다. 기존 수동 등록과 다운로드 권한은 유지한다.

웹 배포 전에 20261231081249_import_pool_reviewers.sql을 적용한다. 정책이나 기존 데이터 변경 없이 호출자 권한으로 동작하는 함수만 추가한다. 문제가 생기면 직전 웹 배포로 복구하고 필요 시 해당 함수의 실행 권한을 회수한다. 이미 등록한 심사위원의 데이터는 자동 삭제하지 않는다.

검증은 scripts/verify-roster-export.py와 격리된 로컬 DB의 scripts/verify-reviewer-import.sql을 사용한다. 배포 후 실제 명단을 변경하지 않고 운영 정적 파일과 익명 호출 차단을 확인한다.
