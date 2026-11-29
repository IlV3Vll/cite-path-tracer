import os

# 테스트는 개발자의 .env(GENERATOR=openai 등)와 무관하게 LLM을 호출하지 않는다.
# app.main을 import하면 .env가 로드되지만 이미 설정된 환경변수는 덮어쓰지 않으므로 먼저 고정한다.
os.environ["GENERATOR"] = "stub"
