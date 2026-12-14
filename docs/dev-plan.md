# 개발계획서

> 이 문서는 /end 스킬 호출 시 자동 업데이트됩니다.

## 프로젝트 개요

- **프로젝트명**: TwinverseAI (Twinverse Platform 웹 포탈)
- **최종 비전**: 미래 인간-AI 공존 세계 최고 생태계 → [docs/vision.md](vision.md)
- **시작일**: 2026-04-04
- **기술 스택**: FastAPI + React + Vite + PostgreSQL + UE5 Pixel Streaming
- **배포**: Orbitron (GPU 서버, Docker)

## 마일스톤

| 단계 | 목표 | 상태 | 예정일 |
|------|------|------|--------|
| 1 | 프로젝트 초기 세팅 | 완료 | 2026-04-04 |
| 2 | 포탈 전면 구현 (게시판 + 레이아웃 + 디자인) | 완료 | 2026-04-04 |
| 3 | TwinverseDesk UE5 프로젝트 초기화 + 서버 GPU 환경 구성 | 완료 | 2026-04-07 |
| 4 | 프로젝트 비전 수립 + AI 방침 문서화 | 완료 | 2026-04-08 |
| 5 | Pixel Streaming 로컬 테스트 연동 | 완료 | 2026-04-09 |
| 6 | 3D 오피스 메타버스 (DeskRPG→UE5 재구현) | 진행중 | - |
| 7 | Lucifer 공동 작업 공간 (감독님·Claude·지니·로이 4인 공유) | 진행중 (2/4) | - |

## 기능 목록

| 기능 | 설명 | 우선순위 | 상태 |
|------|------|----------|------|
| 인증 시스템 | JWT 로그인/회원가입 | 높음 | 완료 |
| 어드민 대시보드 | 사용자 관리 | 높음 | 완료 |
| 프로젝트 문서 | 개발계획서/버그로그/작업일지 | 높음 | 완료 |
| 스킬 뷰어 | 사용 가능한 AI 스킬 조회 | 중간 | 완료 |
| 플러그인 관리 | MCP 플러그인 조회/수정/추가 | 중간 | 완료 |
| 게시판 시스템 | 게시판/게시글/댓글/파일첨부 CRUD | 높음 | 완료 |
| 포탈 레이아웃 | TopBar, Sidebar, Footer, MainLayout | 높음 | 완료 |
| 커뮤니티 페이지 | 게시판 목록, 게시글 상세 | 높음 | 완료 |
| 공개 페이지 | 홈, 소개, 서비스 페이지 | 중간 | 완료 |
| 디자인 시스템 | Dark Glass Neon (twinverse.org 매칭) | 높음 | 완료 |
| TwinverseDesk 페이지 | DeskRPG 분석 보고서 + 개발계획 + 실행하기 | 높음 | 완료 |
| TwinverseDesk UE5 | UE5 C++ 프로젝트 + Pixel Streaming + Dedicated Server | 높음 | 진행중 |
| Orbitron GPU 환경 | nvidia-container-toolkit + Docker GPU Runtime | 높음 | 완료 |
| Orbitron 서버 문서 | 서버 사양/상태 문서 + 관리자 메뉴 | 중간 | 완료 |
| 프로젝트 비전 문서 | 최종 목표/5대 원칙/로드맵/AI 행동지침 | 최상 | 완료 |
| Ultra Plan 스킬 | 멀티에이전트 심층 계획 수립 스킬 | 높음 | 완료 |
| 최근정보 시스템 | Claude Code 최신 뉴스 관리 (AdminNews) | 중간 | 완료 |
| 비전 페이지 | 시네마틱 비전 페이지 (/vision) + 상단 메뉴 | 높음 | 완료 |
| Claw Code 분석 | Rust 재구현 Claude Code CLI 정밀 분석 보고서 (/admin/claw-code) | 중간 | 완료 |
| 공식 레포 분석 | Anthropic 공식 Claude Code 정밀 분석 보고서 (/admin/claude-code-repo) | 중간 | 완료 |
| 개발 환경 통합 실행 | npm run dev로 프론트+백엔드 동시 실행 (concurrently) | 중간 | 완료 |
| PS2 Spawner 시스템 | 유저별 독립 UE5 인스턴스 자동 생성/관리 (6+4 API) | 최상 | 완료 |
| DeskLaunch UI | Pixel Streaming 2 실행 + 멀티 레벨 선택 UI | 높음 | 완료 |
| UE5 맵 오버라이드 | GameInstance -MapOverride CLI → OpenLevel 맵 전환 | 높음 | 완료 |
| Cloudflare Tunnel PS2 | ps2-api/ps2.twinverse.org 외부 접근 | 높음 | 완료 |
| 어드민 UE 문서 | Unreal Engine 5개 기술 문서 + 사이드바 메뉴 | 중간 | 완료 |
| 3D 오피스 C++ 프레임워크 | Office/ 17개 클래스 — Character, NPC, Chat, Task, Meeting, Editor | 최상 | 완료 |
| PS2 Dedicated Server | 멀티플레이어 오피스 전용 서버 모델 + 서비스 | 최상 | 완료 |
| NPC Chat API | LLM 기반 NPC 대화 API (Anthropic/OpenAI) | 높음 | 완료 |
| Office 멀티플레이어 UI | DeskLaunch Office 모드 + Multiplayer 뱃지 | 높음 | 완료 |
| Lucifer 공유 폴더 | 4인(감독님·Claude·지니·로이) 상시 접근 공유 공간 + 프로젝트 등록제 | 높음 | 완료 |
| Lucifer 미디어 변환 | 문서→PDF / 영상→장면설명 / 유튜브→자막, 5분 systemd 타이머 | 높음 | 완료 |
| 로컬 LLM 엔진 Magnitude | twinverse-ai Magnitude(10100) 1순위 + Ollama 폴백 — NPC·뉴스·통역·Lucifer·OpenClaw 공통 (`services/local_llm.py`) | 최상 | 코드 완료 · 서버 설치 대기 |
| Unsloth 파인튜닝 환경 | twinverse-ai `~/unsloth/.venv` (코어), Studio 선택 설치 — 결과 GGUF 를 Magnitude 로 서빙 | 높음 | 스크립트 완료 · 서버 설치 대기 |
| Lucifer 텔레그램 연동 | 봇 3종 ↔ OpenClaw 에이전트 바인딩 + 대화 미러링 (계획 3/4) | 높음 | 완료 |
| Lucifer 전역 스킬 | `/lucifer` 스킬로 타 프로젝트에서도 동일 사용 (계획 4/4) | 중간 | 대기 |
| 프리셋 상세 페이지 | 프리셋별 작업 기록 페이지 + 관리자 전용 영상·메모 (`/product/:category/:presetId`, `/api/presets/media`) | 중간 | 완료 |
