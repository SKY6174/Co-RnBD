# 참가·투고 종합 모니터링 다운로드 결과

[계획](../01-plan/features/monitor-export.plan.md) · [설계](../02-design/features/monitor-export.design.md) · [검증](../03-analysis/monitor-export.analysis.md)

## 사용 방법

모니터링 상단의 엑셀 버튼으로 전체 집계, 참가신청, 논문 투고 세 시트를 내려받는다. 전체 집계는 현재 회차 기준이며 명단은 각각 검색·필터 결과를 따른다. 표 위 버튼으로 해당 목록만 받을 수도 있다.

## 확인 범위

- 집계에 발표 목표 합계와 심사 단계별 비율을 보완했다. 초안은 기존처럼 슈퍼 관리자만 볼 수 있다.
- 기존 엑셀 생성기를 사용했으며 후속 [사무국 권한 제한](../02-design/features/secretariat-export.design.md)에 따라 다운로드 시 서버에서 권한을 확인한다. DB와 패키지 변경은 없다.
- JavaScript 문법, 타입 검사, 프로덕션 빌드와 Chromium·WebKit의 PC·모바일 합성 자료 검사를 통과했다. 실제 운영 명단으로 다운로드하지 않았다.
- 병합 후에는 운영 도메인의 화면과 스크립트, 로그인 전 접근 제한과 API 설정을 확인한다.
