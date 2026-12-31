# 사무국 엑셀 다운로드 제한 결과

[계획](../01-plan/features/secretariat-export.plan.md) · [설계](../02-design/features/secretariat-export.design.md) · [검증](../03-analysis/secretariat-export.analysis.md)

## 적용 범위

- 운영 현황 7종, 원고 심사 관리 4종, 종합 모니터링 3종에 공통 권한 확인을 적용했다.
- 현재 회차의 유효한 사무국과 기존 전용 슈퍼 관리자만 본인에게 허용된 자료를 저장한다. 사무국 명단 연결과 계정 인증 등 기존 요건을 유지한다.
- 화면에 표시된 내용을 개인이 직접 복사하는 행위나 이미 저장된 파일에는 적용되지 않는다.

## 검증과 운영

타입, 빌드, JavaScript 문법 및 Chromium·WebKit 브라우저 테스트를 통과했다. 실제 명단을 테스트에 사용하지 않았다. 이전 배포를 열어 둔 브라우저는 새로고침해야 최신 권한 검사가 적용된다. 운영 배포 후 새 화면과 비로그인 API 응답을 확인한다.
