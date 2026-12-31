# 심사위원 풀·회원가입 현황 엑셀 다운로드

[계획](../01-plan/features/reviewer-member-export.plan.md) · [설계](../02-design/features/reviewer-member-export.design.md) · [검증](../03-analysis/reviewer-member-export.analysis.md)

기존 엑셀 생성기를 사용해 원고 심사 관리의 심사위원 풀과 운영 현황의 회원가입 현황에 다운로드를 추가했다. 심사위원 풀은 이메일별 한 행, 회원가입 현황은 검색 조건에 해당하는 계정별 한 행이다. 기존 권한과 열람 기록을 유지하고 DB와 API를 변경하지 않았다.

설계 네 항목을 모두 확인했다. 다중 분야, 동일 이름과 조회 전용 관리자 등 역할별 사례를 회귀 검사에 추가했다. 앞으로 두 화면의 열이나 권한을 바꿀 때 파일의 열도 함께 확인한다.
