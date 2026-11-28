# Cite-Path-Tracer 개발 지침

Claude Code가 이 저장소에서 작업할 때 따르는 지침이다. 응답과 문서는 한국어로 작성한다.

## 기준 문서

- `docs/00~04`가 프로젝트의 목적, 제품 정의, 구조, 연구·평가 계획, 기술 결정의 기준이다. 코드와 충돌하면 코드를 기준으로 판단하고 문서를 갱신한다.
- 구현 현황은 `docs/05_IMPLEMENTATION_STATUS.md`에 표로 관리한다. 작업이 끝나면 해당 항목만 갱신하고, 세부 구현 내역과 설계 근거는 PR 본문에 둔다.
- 확정된 범위 결정은 `docs/04_TECHNICAL_DECISIONS.md` §10에 있다.
- 저장소 문서는 최종 상태만 담는다. 취소선, 인라인 "정정"·"변경" 표기, 변경 이력, "사용자 결정/승인 + 날짜" 같은 결정 출처는 문서에 두지 않고 Claude 프로젝트 로그(`claude/05*`)에 기록한다. 승인 여부는 PR 본문에 적는다.
- PROPOSED/OPEN 항목을 확정된 것처럼 구현하거나 기록하지 않는다.

## 브랜치와 PR

| 브랜치 | 역할 |
|---|---|
| `main` | 최종본만 관리 |
| `progressed` | 사용자의 개발 과정 |
| `claude/dev` | 완성본만 올리는 브랜치. 사용자가 병합 여부를 판단하는 선 |
| `claude/wip` | Claude의 모든 작업이 시작되는 브랜치(시도·실험·구현). PR 대상이 아님 |
| `experiment/api-test` | 보류 |

- 작업은 `claude/wip`에서 먼저 하고, 확정되지 않은 커밋은 `claude/dev`에 올리지 않는다. 완성된 결과(테스트·검증을 마친 것)만 `claude/dev`로 옮기고, `claude/dev` → `progressed` PR로 제출한다. 시작 전에 `claude/dev`를 `progressed`와 맞추되, `progressed`가 `claude/dev`를 이미 포함하면(PR이 merge commit으로 병합된 직후) fast-forward로 맞춘다. 두 브랜치가 실제로 갈라졌을 때만 병합하며, `--no-ff` 동기화 병합 커밋은 만들지 않는다. 이미 맞춰져 있으면 동기화하지 않는다. rebase는 쓰지 않는다.
- PR은 `claude/dev` → `progressed`이며 merge commit으로 병합한다(squash 금지). 열려 있는 PR에 새 작업을 더할 때도 wip에서 완성한 뒤 dev로 옮긴다.
- 커밋 메시지는 변경 목적과 내용을 설명하고, 끝에 `Co-Authored-By` 트레일러를 둔다.
- 사용자의 변경을 덮어쓰지 않는다.

### claude/wip (시도·실험 브랜치)

- 확정 전의 모든 작업(스파이크, 모델·성능 측정, 대안 비교, 구현)을 담는 브랜치다. 새 작업은 `claude/dev`의 끝에서 시작한다. 세션이 끊겨도 이어갈 수 있도록 원격에 보관한다.
- 커밋을 정리하지 않아도 된다. 이 브랜치에 한해 `--force-with-lease` push(필요하면 reset, rebase 포함)를 허용한다. 사전 승인 완료.
- `claude/wip`는 `progressed`·`main`에는 병합하지 않으며 PR도 만들지 않는다.
- 완성된 변경만 의도가 드러나는 커밋으로 `claude/dev`에 옮긴다(cherry-pick 또는 새 커밋). 옮긴 뒤 `claude/dev`와 `claude/wip`의 트리가 같은지 확인한다. `claude/dev`에는 force push를 하지 않는다.
- 실험이라도 아래 사전 승인 항목(새 의존성, manifest 권한, 전송 범위, 삭제 등)은 승인 범위 안에서만 한다.
- 실험으로 얻은 측정 결과와 결정은 휘발되지 않도록 구현 현황(05)과 PR 본문에 옮긴다. `claude/wip`의 내용은 검증 완료로 보고하지 않는다.
- 원격 fetch 설정이 `progressed`만 포함하므로 `git fetch origin claude/wip`처럼 브랜치를 명시해 가져온다.

## 사전 승인이 필요한 작업

- 파일, 브랜치, 사용자 데이터의 삭제 (삭제는 별도 커밋으로 분리)
- force push (`claude/wip`는 예외), `main` 병합
- 새 외부 의존성, 외부 서비스·비용·호스팅 변경
- Browser Extension manifest 권한 확장
- 서버 API 계약, 서버로 전송되는 데이터 범위·보존·로그 정책의 변경
- 연구 질문과 평가 설계의 변경

## 구현과 검증

- 기존 아키텍처와 네이밍을 따르고, 요청하지 않은 대규모 리팩터링은 하지 않는다.
- 새 폴더를 만들면 루트 `README.md` "구성"의 README 기준(최상위 실행 단위와 `experiments/` 하위 폴더에만 README, `docs/`·`scripts/`·`data/`·`results/` 등 단일 종류 폴더에는 없음)과 `experiments/README.md` §0 폴더 규약을 따른다.
- 저장소를 확인하기 전에 파일명, 함수명, 타입이 존재한다고 가정하지 않는다.
- 설계 변경을 제안할 때는 기존 설계와의 차이, 마이그레이션 영향, 테스트 방법을 함께 설명하고, 기술 선택은 현재 프로젝트 규모와 MVP 범위를 고려한다.
- 프론트엔드 검증: `cd extension && npm run build`. `test` 스크립트가 있으면 `npm test`도 실행한다.
- 테스트하지 않은 기능은 검증 완료로 표시하지 않는다. 합성 데이터로만 확인했다면 그 사실을 PR에 적는다.
- RAG 답변은 검색된 근거와 모델의 해석을 구분하고, 근거가 부족하면 불확실성을 표시한다.
- 데이터 출처, 저작권, 서버로 전송되는 범위를 고려한다.
