import os
from dotenv import load_dotenv
from openai import OpenAI

load_dotenv()
nvapi_key = os.environ.get("NVAPI_KEY")

client = OpenAI(
    base_url="https://integrate.api.nvidia.com/v1",
    api_key=nvapi_key
)

# NVIDIA에서 제공하는 전체 모델 목록 조회
models = client.models.list()

print("✅ 사용 가능한 NVIDIA 모델 목록:")
for m in models.data:
    print(f"- {m.id}")