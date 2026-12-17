# Spec — paseo-bots 통합본 fork push와 PR #72 확인

## Problem Statement

동기화는 끝났지만 로컬 통합본이 원격에 없어 다른 기기·작업에서 이어갈 수 없고, upstream PR #72의 checks·리뷰·최신성도 확인되지 않았다.

## Solution

검증을 통과한 로컬 통합본을 fork 브랜치 `local/combined`으로 올리고, PR #72를 점검해 낡았으면 헤드 브랜치만 갱신한다. 병합은 upstream 유지자가 한다.

## User Stories

- 유지자로서 통합본을 fork에서 바로 이어받을 수 있다.
- PR 작성자로서 #72가 병합 가능한 상태인지, 무엇을 고쳐야 하는지 알 수 있다.

## Implementation Decisions

- 기준 SHA: local/combined 311a20e, upstream/main 0abe435, fork main 7d120bd, PR #72 헤드 4bb0509. 실행 시 fetch로 재확인한다.
- push 대상은 fork 브랜치 `local/combined`만. fork main은 건드리지 않는다.
- PR 갱신이 필요하면 `feat/delegated-agent-reports`에 upstream/main을 병합해 push한다. force push는 하지 않는다.
- 기존 계획 a895bbbb-f033-4007-9349-5868f466d296은 폐기하고 이 인계·보고에 기록으로 보관한다.

## Testing Decisions

- push 전 `npm run typecheck`와 `npm test`(vitest 전체) 통과를 기준으로 한다. 실패하면 push하지 않는다.
- PR #72는 checks, 리뷰, merge 가능 여부를 gh로 확인하고 결과를 보고한다.

## Out of Scope

- PR #72 병합, upstream 직접 push, fork main 갱신.
- 추가 동기화, 새 기능, 의존성 변경.

## 변경 기록

- 2026-12-16 · 최초 작성 · 기존 계획 폐기 후 새 계획(replace, push-and-pr, 보통 일)