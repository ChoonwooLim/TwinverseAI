# 업그레이드 로그

> 이 문서는 /end 스킬 호출 시 자동 업데이트됩니다.

| 날짜 | 변경 내용 | 카테고리 | 관련 파일 |
|------|----------|----------|----------|
| 2026-04-04 | 프로젝트 초기 구조 생성 (FastAPI + React + JWT 인증 + 어드민) | feat | backend/, frontend/ |
| 2026-04-04 | 프로덕션급 UI 디자인 적용 (6개 페이지 + CSS 디자인 시스템) | feat | frontend/src/pages/, frontend/src/styles/ |
| 2026-04-04 | 프로젝트 문서 시스템 + 스킬 뷰어 + 플러그인 관리 | feat | docs/, routers/docs.py, routers/skills.py, routers/plugins.py |
| 2026-04-04 | 멀티스테이지 Dockerfile + SPA 정적파일 서빙 | infra | Dockerfile, backend/main.py |
| 2026-04-04 | 로그인 회원가입 탭 + 자동 admin 생성 + bcrypt | feat | frontend/src/pages/LoginPage.jsx, backend/main.py |
| 2026-04-04 | 게시판 시스템 (Post, Comment, File 모델 + CRUD API) | feat | backend/models/, backend/routers/ |
| 2026-04-04 | 포탈 레이아웃 + 16종 페이지/컴포넌트 구현 | feat | frontend/src/components/, frontend/src/pages/ |
| 2026-04-04 | Dark Glass Neon 디자인 전면 적용 (twinverse.org 스타일) | style | frontend/src/styles/, 22개 CSS 모듈 |
| 2026-04-04 | TwinverseDesk 메뉴 + 3개 서브페이지 (분석 보고서, 개발계획, 실행하기) | feat | TopBar.jsx, App.jsx, frontend/src/pages/twinversedesk/ |
| 2026-04-06 | TwinverseDesk 개발계획 전면 업그레이드 (KPI, Phase 확장, UE5 기술 8개, 비교표 15항목) | feat | DeskPlan.jsx, DeskPlan.module.css |
| 2026-04-06 | 어드민 사이드바 프로젝트 문서 서브메뉴 + AdminDocs 마크다운 뷰어 (remark-gfm) | feat | Sidebar.jsx, AdminDocs.jsx, AdminDocs.module.css |
| 2026-04-06 | AI 스킬/플러그인 상세 페이지 (25개 스킬, 14개 플러그인 + JSON 데이터) | feat | AdminSkills.jsx, AdminPlugins.jsx, skills.json, plugins.json |
| 2026-04-06 | 프로젝트 문서 PostgreSQL 전환 (Document 모델 + DB 시드) | feat | models/document.py, routers/docs.py, main.py |
| 2026-04-06 | /init 스킬 전면 업그레이드 (동일 사이트 자동 생성, {{PROJECT_NAME}} 변수) | feat | .claude/skills/init/SKILL.md |
| 2026-04-06 | /end 스킬에 스킬/플러그인 자동 동기화 추가 | feat | .claude/skills/end/SKILL.md |
| 2026-04-06 | 게시판 샘플 게시글 자동 생성 (4종 x 5개) | feat | backend/main.py |
| 2026-04-06 | /code-review 스킬 신규 생성 (5차원 점검, P0-P3 등급 리포트) | feat | .claude/skills/code-review/SKILL.md |
| 2026-04-06 | 프론트엔드 성능 최적화 (React.lazy 코드 스플리팅, 폰트 최적화, Vite 청크 분리) | refactor | App.jsx, vite.config.js, index.html, global.css, MainLayout.jsx |
| 2026-04-06 | Cascade Delete + Pydantic Response Model 적용 | refactor | models/post.py, routers/boards.py |
| 2026-04-06 | 이미지 갤러리 전면 업그레이드 (썸네일 카드, 라이트박스, 샘플 이미지 5개) | feat | PostList.jsx, PostDetail.jsx, boards.py, main.py |
| 2026-04-06 | Orbitron.yaml 전면 업그레이드 (환경변수 8개, 헬스체크, 배포 체크리스트) | infra | Orbitron.yaml |
| 2026-04-06 | .dockerignore + Dockerfile ENV 기본값 배포 안전장치 | infra | .dockerignore, Dockerfile |
| 2026-04-06 | /health 엔드포인트 배포 진단 정보 추가 (uploads_dir, uploads_files) | feat | backend/main.py |
| 2026-04-06 | Vite 프록시 추가 (/api, /uploads, /health → backend 8000) | infra | frontend/vite.config.js |
| 2026-04-06 | /init 스킬 업로드/이미지 배포 안전장치 12개 섹션 추가 | docs | .claude/skills/init/SKILL.md |
| 2026-04-07 | Orbitron 서버 사양 문서 + 관리자 메뉴 추가 | feat | docs/orbitron-server.md, Sidebar.jsx, main.py |
| 2026-04-07 | /start /end 스킬에 Orbitron 서버 상태 확인/동기화 추가 | feat | .claude/skills/start/SKILL.md, .claude/skills/end/SKILL.md |
| 2026-04-07 | Orbitron nvidia-container-toolkit 설치 (Docker GPU Runtime) | infra | 서버 설정 |
| 2026-04-07 | TwinverseDesk UE5 C++ 프로젝트 초기화 + GitHub 리포 생성 | feat | C:\WORK\TwinverseDesk (별도 리포) |
| 2026-04-07 | TwinverseDesk Dedicated Server 타겟 + Pixel Streaming 패키징 설정 | infra | TwinverseDeskServer.Target.cs, DefaultGame.ini, DefaultEngine.ini |
| 2026-04-08 | Claude Code 최근정보 시스템 (ClaudeNews DB + API + AdminNews 페이지) | feat | models/news.py, routers/news.py, AdminNews.jsx |
| 2026-04-08 | /ultraplan 스킬 신규 생성 (멀티 에이전트 심층 계획 수립, 4-Phase) | feat | .claude/skills/ultraplan/SKILL.md |
| 2026-04-08 | 프로젝트 비전 페이지 — 시네마틱 디자인 (별빛 파티클, 스크롤 reveal, 3D 목업) | feat | VisionPage.jsx, VisionPage.module.css |
| 2026-04-08 | 프로젝트 비전 문서 + CLAUDE.md 최상위 방침 추가 | docs | docs/vision.md, CLAUDE.md |
| 2026-04-09 | Claw Code 분석 페이지 (Rust 재구현 CLI 정밀 분석 보고서, 10개 섹션) | feat | AdminClawCode.jsx, AdminClawCode.module.css |
| 2026-04-09 | Claude Code 공식 레포 분석 페이지 (Anthropic 공식 CLI 정밀 분석 보고서, 10개 섹션) | feat | AdminClaudeCodeRepo.jsx, AdminClaudeCodeRepo.module.css |
| 2026-04-09 | 프론트엔드 npm run dev 시 백엔드 자동 실행 (concurrently 패키지) | feat | frontend/package.json |
| 2026-04-09 | Phase 1 보안 강화 + Alembic DB 마이그레이션 + TVDeskRun PS2 스트리밍 연동 | feat | backend/ |
| 2026-04-09 | PS2 Spawner — 유저별 독립 UE5 인스턴스 자동 생성/관리 (6+4 API) | feat | ps2_service.py, ps2_spawner.py, ps2_session.py |
| 2026-04-09 | PS2 외부 접근 — Cloudflare Tunnel + GPU 서버 통합 | feat | ps2_spawner.py, ps2api.js |
| 2026-04-09 | PS2 서버/패키지 빌드 자동 감지 + 서버 자동 시작 | feat | ps2_service.py |
| 2026-04-09 | DeskLaunch UI — Pixel Streaming 2 실행 + 멀티 레벨 선택 (썸네일 카드) | feat | DeskLaunch.jsx, DeskLaunch.module.css |
| 2026-04-09 | UE5 GameInstance 맵 오버라이드 (-MapOverride CLI → OpenLevel) | feat | TwinverseDeskGameInstance.cpp/h |
| 2026-04-09 | 어드민 Unreal Engine 문서 섹션 (5개 기술 문서 + 사이드바 메뉴) | feat | docs/ue-*.md, Sidebar.jsx, main.py |
| 2026-04-09 | UE5 Office 기반 구조 — GameMode(AGameMode), Character, Controller, Furniture, Minimap (Phase 1) | feat | Office/*.h/cpp, Build.cs, TwinverseDeskGameMode.h/cpp |
| 2026-04-09 | 멀티플레이어 + MetaHuman — GameState, PlayerState, AnimInstance, AvatarTypes (Phase 2) | feat | Office/OfficeGameState, OfficePlayerState, OfficeAnimInstance, OfficeAvatarTypes |
| 2026-04-09 | PS2 Dedicated Server 모델 + 서비스 (멀티플레이어 아키텍처) | feat | ps2_dedicated_server.py, ps2_dedicated_service.py, ps2_spawner.py |
| 2026-04-09 | AI NPC 시스템 — NPC, LLM Conversation, Manager, TaskBoard, MeetingRoom (Phase 3) | feat | Office/OfficeNPC*, OfficeTaskBoard, OfficeMeetingRoom |
| 2026-04-09 | NPC Chat API (Anthropic/OpenAI LLM 지원) | feat | backend/routers/npc.py, main.py |
| 2026-04-09 | DeskLaunch Office 멀티플레이어 모드 + ChatWidget + MapEditor + HUD (Phase 4) | feat | DeskLaunch.jsx, ps2api.js, OfficeChatWidget, OfficeMapEditor, OfficeHUD |
| 2026-04-15 | NPC 듀얼 모델 — Tier 1 Ollama 소셜 + Tier 2 OpenClaw 에이전트 라우터 스켈레톤 | feat | backend/routers/npc.py, backend/routers/npc_agent.py, main.py |
| 2026-04-15 | Pixel Streaming 멀티플레이어 피벗 동기화 (Track A/B 분리) | feat | docs/superpowers/specs/*, docs/superpowers/plans/* |
| 2026-04-15 | Office NPC Tier 2 → LAN twinverse-ai OpenClaw(Ollama qwen2.5:7b) 이관 | feat | backend/.env, backend/routers/npc_agent.py, ai-shared-registry.md |
| 2026-04-15 | 어드민 OpenClaw 디바이스 페어링 승인 UI + API 프록시 (paramiko SSH) | feat | backend/routers/admin_openclaw.py, frontend/src/pages/admin/AdminOpenClawDevices.jsx, Sidebar.jsx, App.jsx, requirements.txt |
| 2026-04-16 | 어드민 OpenClaw 풀 콘솔 — 에이전트 CRUD · 플러그인 on/off+config · 전역 config+audit · 채팅 WS 릴레이 · 로그 스트리밍 (admin 전용, 재시작 회피 설계) | feat | backend/services/openclaw_ssh.py, backend/services/openclaw_cli.py, backend/utils/ws_auth.py, backend/routers/admin_openclaw_console.py, frontend/src/pages/admin/AdminOpenClawConsole.jsx+CSS, frontend/src/pages/admin/openclaw/{Agents,Plugins,Config,Chat,Logs}Tab.jsx, Sidebar.jsx, App.jsx, requirements.txt(+websockets) |
| 2026-04-16 | OpenClaw 채팅 탭 에이전트 썸네일 카드 + 자동 WS 연결 + 세션 자동 생성 | feat | frontend/src/pages/admin/openclaw/ChatTab.jsx, AdminOpenClawConsole.module.css |
| 2026-04-16 | OpenClaw 모델 동적 목록 (`models.list` RPC) + 채팅 전송 안정화 | feat | backend/routers/admin_openclaw_console.py, frontend/src/pages/admin/openclaw/ChatTab.jsx |
| 2026-04-16 | OpenClaw 채팅 Phase 1 멀티모달 첨부 — 이미지 base64→vision 모델 attachments, 문서→inline 텍스트, WS frame 16MB | feat | backend/routers/admin_openclaw_console.py, frontend/src/pages/admin/openclaw/ChatTab.jsx, AdminOpenClawConsole.module.css |
| 2026-04-18 | OpenClaw 콘솔 채팅 대화 지속화 — `openclaw_chat_sessions` / `openclaw_chat_messages` 테이블 + Alembic 마이그레이션 + gateway `chat` final 프레임 → `session.message` alias | feat | backend/alembic/versions/3f2e455e_..., backend/models/openclaw_chat.py, backend/routers/admin_openclaw_console.py, backend/services/openclaw_cli.py, frontend/src/pages/admin/openclaw/ChatTab.jsx |
| 2026-04-18 | OpenClaw 토큰 리셋 UI — 게이트웨이 재시작 후 `POST /token/reset` 엔드포인트 + `/app/data/.openclaw_token_override` 볼륨 파일 + 채팅 탭 "토큰 리셋" 버튼 (WS 재연결 자동) | feat | backend/routers/admin_openclaw_console.py, frontend/src/pages/admin/openclaw/ChatTab.jsx, scripts/update_openclaw_token.js |
| 2026-04-18 | `claude-cli/*` 모델 프리셋 optgroup — 전역 스키마가 거부하는 Claude Max CLI 모델 4 종을 드롭다운에서 바로 선택 가능 | feat | frontend/src/pages/admin/openclaw/AgentsTab.jsx |
| 2026-04-18 | OpenClaw 에이전트 카드 설명 파싱 개선 + 카드 디자인 정리 (패딩·폰트·아이콘·호버 상태) | feat | backend/services/openclaw_cli.py, frontend/src/pages/admin/AdminOpenClawConsole.module.css, frontend/src/pages/admin/openclaw/ChatTab.jsx |
| 2026-04-21 | LLM Wiki (Obsidian Vault) 독립 repo 구축 — 14 페이지 MVP, AI_WIKI.md 포인터 전 프로젝트 배포, /end Phase 3.6 active+_deferred 2-pass 라우팅, Claude Desktop MCP 연동 가이드 | docs | C:\WORK\llm-wiki\ (독립 repo), AI_WIKI.md, ~/.claude/skills/end/SKILL.md, ~/.claude/CLAUDE.md |
| 2026-04-21 | OpenClaw 에이전트 통합 테스트 커밋 (Phase 3.6 트리거 검증용 empty commit) | feat | (empty commit) |
| 2026-04-24 | OpenClaw 기본 에이전트 모델을 Codex/ChatGPT OAuth 계열 `openai-codex/gpt-5.5` 로 전환하고 Orbitron env 동기화 | infra | Orbitron.yaml, backend/routers/npc_agent.py, ai-shared-registry.md |
| 2026-04-24 | Codex 용 프로젝트 지침/스킬/워크플로우 추가 — `.agents/skills`, `.agents/workflows/start.md`, `.agents/workflows/end.md` 기반으로 Claude `/start` `/end` 유사 운용 | docs | AGENTS.md, .agents/ |
| 2026-04-24 | DeskRPG 런타임 DB 를 Orbitron PostgreSQL 전용으로 전환 — SQLite lite setup, SQLite compose, SQLite drizzle config 제거 및 `DATABASE_URL` 필수화 | infra | deskrpg-master/bin/deskrpg.js, deskrpg-master/src/db/index.ts, deskrpg-master/src/db/server-db.js, deskrpg-master/src/lib/runtime-paths.*, deskrpg-master/.env.example, deskrpg-master/docker-entrypoint.sh |
| 2026-04-24 | DeskRPG NPC 태스크 등록 기능 보강 — 채팅 기반 저장 오류 수정 + 좌측 태스크 패널 업무 지시사항 수동 등록 UI/socket handler 추가 | feat | deskrpg-master/src/components/TaskPanel.tsx, deskrpg-master/server.js, deskrpg-master/src/server/socket-handlers.ts, deskrpg-master/src/lib/task-manager.js |
| 2026-05-03 | TwinverseAI 2026 사업계획서 (BP) 15장 HTML 프리뷰 + 사업계획서 메뉴 — Cover/Closing dark + 13장 light + outer frame + tinted BG, headline 1-line auto-shrink + deck-wide unification, locked zones, 1920×1080 Pretendard | feat | frontend/src/components/layout/TopBar.jsx, frontend/public/business-plan-2026.html |
| 2026-05-03 | 글로벌 스킬 2종 신규 (`seedance-universal`, `ppt`) — Higgsfield Seedance 2.0 video prompt director / Brandlogy PPT 디자인 시스템 | infra | ~/.claude/skills/seedance-universal/, ~/.claude/skills/ppt/ |
| 2026-05-03 | 6개 프로젝트 로컬 `.claude/skills/` 정리 (117개 폴더 삭제, 글로벌 통합) — DUP_SAME 일괄 + 옛 design 스킬 삭제, IIFF/SodamFN customized init·end·start만 보존 | chore | C:\WORK\{IIFF,JooJooLand,SodamFN,TanTanEDU,TwinverseAI,gaongn.net}/.claude/skills/ |
| 2026-05-03 | `project-start-{api,blank,web}` 3종 frontmatter 추가 (description 명시) — 발견성 향상 | docs | ~/.claude/skills/project-start-api/SKILL.md, project-start-blank/SKILL.md, project-start-web/SKILL.md |
| 2026-05-05 | Karpathy 4원칙 도입 — 글로벌 CLAUDE.md 발췌 + `karpathy-mode` 스킬 (152줄) | infra | ~/.claude/CLAUDE.md, ~/.claude/skills/karpathy-mode/SKILL.md |
| 2026-05-05 | news-watch 자동 크롤러 + LLM 분석 + Claude Code 스킬 통합 (6 Phase) — DB 스키마 (alembic f1a2b3c4d5e6), 4 크롤러, APScheduler 매일 09:00 KST cron, 6 엔드포인트, AdminNews UI 뱃지/필터, news-watch 스킬. Ollama qwen2.5:7b 1차 + OpenClaw gpt-5.5 2차 폴백 | feat | backend/models/news.py, backend/alembic/versions/f1a2b3c4d5e6_*.py, backend/services/news_crawler/, backend/routers/news.py, backend/main.py, backend/requirements.txt (apscheduler), frontend/src/pages/admin/AdminNews.{jsx,module.css}, ~/.claude/skills/news-watch/SKILL.md |
| 2026-05-05 | OpenClaw Python WebSocket 클라이언트 (async, Ed25519 device auth) — NPC chat (Task 0.5.12 Step 3) 도 동시 unblock | feat | backend/services/openclaw_gateway.py |
| 2026-05-05 | AdminNews 행별 [적용][무시] 버튼 + NewsActionModal — apply_action.type 별 분기 모달 (install_plugin 2 블록 / install_skill clone / edit_claude_md 큐잉 / info_only 즉시 표시), 클립보드 복사 | feat | frontend/src/pages/admin/AdminNews.jsx, frontend/src/pages/admin/NewsActionModal.{jsx,module.css}, backend/routers/news.py (POST /approve) |
| 2026-05-05 | news LLM 프롬프트 강화 + 신뢰도 floor 0.7→0.8 — 잡음 (포맷팅·dependency bump·release-please) 필터링, 카테고리 결정 트리, 0.7~0.79 케이스 OpenClaw 폴백 escalation | feat | backend/services/news_crawler/llm.py |
| 2026-05-05 | TwinverseAI 2026 Business Plan preview HTML — slides 1-3, overflow-safe, 1399 줄 단일 페이지 | docs | twinverseai-2026-bp-preview.html |
| 2026-05-05 | claude-mem 플러그인 도입 (`thedotmack/claude-mem` v12.6.0) — 6 훅 (Setup/SessionStart/UserPromptSubmit/PreToolUse/PostToolUse/Stop) 자동 등록으로 세션 메모리 압축/주입 | infra | .claude/settings.json (enabledPlugins), ~/.claude/plugins/installed_plugins.json |
| 2026-07-29 | Lucifer 공동 작업 공간 — 감독님·Claude Code·지니·로이 4인이 상시 접근하는 공유 폴더. `Z:\Lucifer\` (Windows) = `/media/stevenlim/TwinverseFolder/Lucifer` (twinverse-ai) = `/shared` (openclaw 컨테이너). 등록제(opt-in) 프로젝트만 참여하며 자동 전체 등록은 하지 않음. 컨테이너는 Lucifer 하위만 rw 로 보고 나머지 공유 드라이브는 노출하지 않음 (`--mount ...,bind-propagation=rslave`) | infra | `Z:\Lucifer\_registry.json`, twinverse-ai openclaw 컨테이너 마운트, `docs/superpowers/specs/2026-07-29-lucifer-shared-workspace-design.md` |
| 2026-07-29 | Lucifer 문서 → PDF 변환 파이프라인 골격 — 워처가 `data/` 를 훑어 `_ai/` 에 AI 가 읽을 수 있는 산출물을 만든다. 라우팅을 `rule_for()` 한 곳에 모으고, 목적지는 확장자를 갈아끼우지 않고 덧붙여(`report.pptx` → `_ai/report.pptx.pdf`) 동명이확장자 충돌을 구조적으로 차단. 실패는 프로젝트·파일 단위로 격리되어 한 파일이 전체 실행을 멈추지 않음 | feat | scripts/lucifer/{convert.py,converters.py,test_convert.py} (3458833, 97ff26f) |
| 2026-07-29 | 영상 → 장면 프레임 + 로컬 비전 설명 — ffmpeg 장면전환 감지(`gt(scene,0.3)`, 최대 20장) 후 Ollama `qwen2.5vl:7b` 로 각 프레임을 설명해 `.md` 생성. 외부 API 키 불필요(전량 로컬). 재변환 시 이전 프레임을 반드시 비우고 시작하며, 총 시간예산 600초로 워처가 한 영상에 붙잡히지 않게 경계 | feat | scripts/lucifer/converters.py (26d4008, 112c891) |
| 2026-07-29 | `links.md` 의 유튜브 URL 자막 추출 — yt-dlp 로 ko→en 우선순위 자막을 받아 영상별 `.md` 생성. 선택된 언어를 문서에 명기하고, 실패한 영상은 `<id>.failed` 로 24시간 백오프. 완료 표식은 실제로 남은 항목이 없을 때만 기록 | feat | scripts/lucifer/converters.py (38def49, 5d7a47b, 7492212) |
| 2026-07-29 | 변환 워처 systemd 배포 — oneshot 서비스 + 5분 타이머로 twinverse-ai 에 상주. `deploy.sh` 로 스크립트 동기화·유닛 설치·즉시 1회 실행까지 수행. 서버 실측 19개 테스트 통과 | feat | scripts/lucifer/{deploy.sh,lucifer-convert.service,lucifer-convert.timer} (5962898) |
| 2026-07-29 | 프로젝트 문서 뷰어 연/월/일 내비게이션 — work-log/bugfix/upgrade 3개 문서 통합 파서(vitest 40 테스트), 연/월 인덱스 + 타임라인 화면, 작업일지 날짜 상세 딥링크 라우트, 버그·업그레이드 로그 카드 인라인 확장 | feat | frontend/src/utils/docEntries.{js,test.js}, frontend/src/components/docs/DocTimeline.{jsx,module.css}, frontend/src/pages/admin/AdminDocs.jsx (merge 23b34fe) |
| 2026-07-29 | Lucifer 텔레그램 세션 → chat 마크다운 미러링 — OpenClaw 세션 `.jsonl`을 5분 타이머로 `chat/` 마크다운에 미러링해 Claude Code가 비상시에도 대화를 따라잡을 수 있게 함. 계획 3/4 전체 완료 | feat | scripts/lucifer/{mirror.py,session_index.py,session_parse.py,test_mirror.py,lucifer-mirror.service,lucifer-mirror.timer} (852481d) |
| 2026-07-29 | Claude Code 텔레그램 채널 양방향 개통 — 인바운드는 `claude --channels plugin:telegram@claude-plugins-official` 세션 opt-in 필수임을 규명, don't-ask 대비 reply/react/edit_message/download_attachment 글로벌 allow 등록, DM + Lucifers 그룹 왕복 검증 | infra | ~/.claude/settings.json, .claude/settings.local.json, 메모리 reference_openclaw_telegram_channel.md |
| 2026-11-12 | 기기 기억 자동 로그인 — HttpOnly `tv_device` 쿠키 + `auth_devices` 테이블(해시 저장) + `/api/auth/refresh`·`/api/auth/logout`, 프론트 부팅 전 선제 토큰 재발급, 로그인 화면 "이 기기에서 로그인 유지" 체크박스 | feat | backend/models/auth_device.py, backend/services/auth_devices.py, backend/routers/auth.py, backend/alembic/versions/2026_11_12_auth_devices.py, frontend/src/services/session.js, frontend/src/services/authCheck.js, frontend/src/App.jsx, frontend/src/pages/LoginPage.jsx |
| 2026-11-18 | 프리셋 상세 페이지 + 관리자 전용 미디어 — `detail` 필드가 있는 프리셋에 `/product/:category/:presetId` 페이지(작업 과정·설정 표·노하우), 영상과 메모는 관리자 토큰으로만 `GET /api/presets/media/{preset_id}/{filename}` 에서 blob 으로 받아 재생, 파일은 서버 `UPLOAD_DIR/_private/presets/` 에만 보관. 첫 프리셋 "CineRecast 참조 영상 재제작: 용을 탄 아이" | feat | backend/routers/presets.py, backend/upload_paths.py, frontend/src/pages/product/PresetDetailPage.jsx, frontend/src/pages/product/PresetMedia.jsx, frontend/src/pages/product/PresetNotes.jsx, frontend/src/data/presets/cineRecastDragon.js, frontend/src/data/presetMedia.js, frontend/src/data/productPresets.js |
| 2026-12-14 | 로컬 LLM 엔진 Magnitude 도입 — twinverse-ai 전용 설치 스크립트(Magnitude 사용자 서비스·API 키·VRAM 6GB 예약·qwen4-35b-a3b, Unsloth 코어/Studio), 공통 클라이언트 `services/local_llm.py`(Magnitude → Ollama, 구조화 출력·추론 끄기·모델 접두어 해석), NPC·뉴스 크롤러·실시간 통역(`auto` 요청 단위 전환)·Lucifer 비전 이전, OpenClaw `magnitude/<모델>` 목록 + 어드민 "Magnitude 모델 동기화", 로컬 LLM 상태 API | feat | scripts/ai-server/, backend/services/local_llm.py, backend/services/openclaw_cli.py, backend/routers/{npc.py,admin_openclaw_console.py}, backend/services/news_crawler/llm.py, services/live_interpretation/app/{translator.py,config.py,main.py}, scripts/lucifer/converters.py, frontend/src/pages/admin/openclaw/AgentsTab.jsx, docs/local-llm-magnitude.md |
| 2026-12-26 | NPC 대화 주소(/api/npc/chat) 보호: 궁궐 사이트(korea.twinverse.org)는 Ed25519 서명으로 확인해 따로 120/min, 서명 없는 호출은 주소마다 20/min·모두 합쳐 40/min, 본문 길이 한도. 비밀 키나 환경변수 추가 없음 | feat | backend/services/npc_callers.py, backend/routers/npc.py |
| 2026-12-26 | /health 응답에서 업로드 파일 이름·폴더 경로·DB 오류 문구 제거 (로그인 없이 열린 주소). 상태와 개수는 그대로, 오류 원인은 서버 로그에만 | fix | backend/main.py |
| 2026-12-26 | 로그인 서명 키: 공개 저장소에 적혀 있던 SECRET_KEY 기본값을 지우고, 그 값이 설정돼 있어도 쓰지 않음. 쓸 만한 값이 없으면 서버가 스스로 만들어 DB(app_secrets)에 보관 | fix | backend/services/signing_key.py, backend/services/auth_service.py, Dockerfile |
