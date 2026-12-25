# CodeMentor 서버 연결 안내

v1.8.2 복구본의 튜터에 구글 로그인과 CodeMentor 서버 연결을 붙였습니다. Python 실행 추적, 수치 채점, 오답 힌트, What-if, 학습 노트는 브라우저에서 동작합니다.

## 먼저 체험하기

1. ZIP을 풀고 Chrome에서 **chrome://extensions**를 엽니다.
2. **개발자 모드 → 압축해제된 확장 프로그램을 로드합니다**에서 manifest.json이 있는 **extension** 폴더를 선택합니다.
3. CodeMentor를 열고 **예제로 시작** 또는 **Python 코드 붙여넣기**를 누릅니다. 계정 없이 실행 단계 학습을 해볼 수 있습니다.
4. 웹페이지를 캡처할 때는 대상 탭에서 CodeMentor 툴바 아이콘을 누른 다음 **화면에서 코드 선택**을 누릅니다. 탭을 바꿨다면 대상 탭에서 툴바 아이콘을 다시 누릅니다.

패키지는 공개 서버 값이 비어 있는 상태입니다. 아래 설정을 마치면 이용자는 구글 계정으로 로그인해 이미지 인식과 AI 설명을 사용합니다.

## 운영자 설정

### 1. Supabase와 Google OAuth 연결

- Supabase에 테스트 프로젝트를 만들고 프로젝트 URL과 **Publishable key**를 확인합니다. 이 키는 Supabase 연결용 공개 식별자입니다.
- Google Cloud에서 웹 애플리케이션 OAuth 클라이언트를 만듭니다. 승인된 리디렉션 URI에는 Supabase Google 공급자 화면에 표시된 콜백을 등록합니다. 보통 https://PROJECT_REF.supabase.co/auth/v1/callback입니다.
- Supabase Authentication에서 Google 공급자를 활성화하고 Google 클라이언트 ID와 보안 비밀번호를 등록합니다. Google 테스트 모드에서는 허용된 테스트 계정으로 진행합니다. [Supabase Google 로그인 설정](https://supabase.com/docs/guides/auth/social-login/auth-google)
- Chrome 확장 프로그램 ID를 확인합니다. Supabase Authentication의 Redirect URLs에 **https://EXTENSION_ID.chromiumapp.org/auth**를 추가합니다. 테스트용 ID와 스토어 ID가 서로 다르면 두 콜백을 각각 등록합니다. [Chrome Identity API](https://developer.chrome.com/docs/extensions/reference/api/identity)

### 2. 서버와 사용량 제한 적용

패키지 루트에서 Supabase CLI로 테스트 프로젝트를 연결합니다.

    supabase login
    supabase link --project-ref PROJECT_REF
    supabase db push

Supabase 대시보드의 **Edge Functions → Secrets**에서 값을 등록합니다.

| 변수 | 설정 |
|---|---|
| OPENAI_API_KEY | 운영자 OpenAI API 프로젝트 키 |
| CODEMENTOR_EXTENSION_IDS | 허용할 Chrome 확장 ID. 여러 개는 쉼표로 구분 |
| CODEMENTOR_USER_DAILY_UNITS | 1인 하루 AI 사용량. 기본 30 |
| CODEMENTOR_SERVICE_DAILY_UNITS | 전체 서비스의 하루 AI 사용량. 기본 600 |
| CODEMENTOR_MODEL | 기본 gpt-6-luna |
| CODEMENTOR_AI_ENABLED | false로 설정하면 신규 AI 요청을 일시 중지합니다. 로컬 학습은 계속 이용할 수 있습니다. |

이미지 인식은 3단위, AI 문답과 설명은 요청당 1단위입니다. 한국시간 자정에 사용량이 초기화됩니다. 서버는 OpenAI 호출 전에 개인과 전체 사용량을 동일한 Postgres 트랜잭션에서 예약합니다. 공급자 호출이 실패하더라도 이미 예약한 단위는 남습니다. 운영비는 OpenAI 프로젝트에서 지원하는 키의 지출 상한으로 함께 관리합니다.

    supabase functions deploy codementor-ai

함수는 매 요청의 토큰과 구글 계정을 Supabase Auth로 검증하고, 그 결과로 확인한 사용자만 서버 역할로 사용량을 예약합니다. [Supabase 함수 인증](https://supabase.com/docs/guides/functions/auth) · [서버 비밀 환경변수](https://supabase.com/docs/guides/functions/secrets)

### 3. 확장 프로그램에 공개 설정 넣기

프로젝트 URL과 **Supabase Publishable key**를 사용합니다. 마지막 주소는 게시한 개인정보처리방침 URL입니다.

    node scripts/configure-extension.mjs https://PROJECT_REF.supabase.co sb_publishable_VALUE https://YOUR_SITE/privacypolicy

명령이 extension 폴더의 공개 설정과 Supabase 호스트 권한을 갱신합니다. Chrome에서 확장 프로그램을 새로고침하고 **AI 연결 → 구글로 로그인 → 전송 동의**를 순서대로 테스트합니다. 운영자 OpenAI 키와 서버 권한 키는 서버 쪽에서 관리합니다.

### 4. 실사용 확인과 스토어 제출

[공개 검토 및 배포 순서](CodeMentor_PUBLIC_RELEASE_PLAN.md)의 1~3단계 완료 조건으로 테스트합니다. Colab에서 캡처와 OCR을 확인하고, 개인과 전체 사용량이 각각 한도에 도달했을 때 AI 호출이 중지되는지 확인합니다.

Chrome 웹 스토어 제출용 ZIP에는 **extension 폴더 안의 파일만** 넣습니다. ZIP 최상단에 manifest.json이 있어야 합니다. 정책 페이지를 게시하고 스토어 개인정보 탭과 확장에 같은 URL을 등록합니다. [Chrome 웹 스토어 개인정보 탭](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy)

## 검증 실행

Node 24와 Python 3에서 실행합니다. 추가 npm 패키지 설치 없이 Python 참조, Chrome 메시지 모의 환경, 인증과 AI 중계 동작을 검사합니다.

    npm test

Postgres를 연결한 환경에서는 **supabase test db**로 사용량 권한과 한도 SQL을 검사할 수 있습니다. 제출본 검사 결과는 루트 README를 참고합니다. 실제 구글 OAuth, 호스팅한 Postgres의 동시 예약, Windows Chrome Colab 캡처와 OpenAI API 호출은 공개 전 실환경 확인 항목입니다.
