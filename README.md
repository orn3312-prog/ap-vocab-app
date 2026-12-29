# A&P Mechanic Vocabulary App (FAA 항공정비사 10,000+ 단어장 PWA)

FAA A&P(Airframe & Powerplant) Mechanic 자격증 필기시험(**General / Airframe / Powerplant**)과 항공정비 실무·학습을 위한 **10,293개 고유 영어 단어·약어·14 CFR 규정** 오프라인 지원 반응형 웹 + PWA 학습 앱입니다.

## 주요 기능
- **반응형 웹 + 오프라인 PWA**: PC(사이드바) / 모바일(하단 네비게이션) 대응, 홈화면 설치, Service Worker + IndexedDB 21개 청크 전체 오프라인 프리캐시 지원
- **단어 카드 구성**: 영어 표제어 · 약어 원어 풀이 · 한국어 뜻 · FAA 문맥 영영 정의 · 시험/정비 실무 예문(영/한) · 과목(`General`/`Airframe`/`Powerplant`) 및 ATA 100 챕터(47/47 전체 커버) 태그
- **학습 모드**:
  - **대시보드 (`#/dashboard`)**: 과목별·ATA 챕터별 학습 진도, 오늘의 복습 대기, 연속 학습일(Streak)
  - **플래시카드 (`#/flashcards`)**: 과목·ATA·유형·난이도·학습상태 필터, 셔플, 북마크, 키보드 단축키(`Space`/`←`/`→`/`B`)
  - **SM-2 SRS 복습 (`#/srs`)**: `다시 / 어려움 / 알맞음 / 쉬움` 4단계 간격 반복 스케줄링 및 일일 학습 목표
  - **4모드 퀴즈 (`#/quiz`)**: 영→한, 한→영, 영영정의→단어, 약어 풀이 4지선다 및 오답 노트 자동 연동
  - **10,000+ 단어 고속 검색/사전 (`#/search`)**: 영문·약어·한국어·ATA 즉시 검색 및 상세 모달
  - **설정 및 백업 (`#/settings`)**: 라이트/다크/시스템 테마, 오프라인 전체 데이터 다운로드, **JSON 학습 기록 백업/복원(병합·덮어쓰기)**

## 빠른 실행 (별도 빌드 도구 불필요)

```bash
python3 -m http.server --directory app 8080
```

브라우저에서 `http://localhost:8080` 접속 (엔진 테스트: `http://localhost:8080/tests/engine-test.html`).

## 데이터셋 현황 (`p1-9ef7567396a0`)
- **총 고유 단어/약어**: **10,293개** (500단어 단위 21개 청크, ATA 47/47 챕터 100% 커버)
- **과목별**: General `3,483` / Airframe `4,088` / Powerplant `2,960` *(교차 과목 자동 병합)*
- **유형별**: 일반 용어 `8,679` / 약어 `814` / 14 CFR·규정 `537` / 공구 `152` / 실무 표현 `111`
- **출처**: FAA 공식 핸드북(`FAA-H-8083-30B`, `8083-31B`, `8083-32B`), FAA Pilot/Controller Glossary(`PCG`), `14 CFR`, FAA 약어집 및 A&P 실무 어휘

## 데이터 파이프라인 및 테스트

```bash
# 1. 전체 파이프라인 & 추출기 단위 테스트 (118개 테스트)
python3 -m unittest discover -s tests -v

# 2. 배치 병합·중복제거·스키마 검증 + 앱 배포 데이터 동기화
python3 pipeline/build_dist.py --batches-dir data/batches --out-dir data/dist --sync-app app/data

# 3. 커버리지 및 품질 통계 리포트
python3 pipeline/stats_report.py --dist-dir data/dist --format markdown

# 4. (선택) FAA 공식 핸드북 PDF 원천 후보 재추출 (macOS Swift PDFKit 사용)
python3 pipeline/extract_faa.py
```
