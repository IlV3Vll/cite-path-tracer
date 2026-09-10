from dotenv import load_dotenv, find_dotenv
from openai import OpenAI
import os
import paper_parser

load_dotenv(find_dotenv())

NVIDIA_API_KEY = os.getenv("NVAPI_KEY")

# 💡 핵심: Base URL을 엔비디아 서버로 변경
client = OpenAI(
    base_url="https://integrate.api.nvidia.com/v1",
    api_key=NVIDIA_API_KEY
)

def extract_citation_context(paper_text: str, cited_paper_title: str) -> str:
    """논문 본문에서 특정 논문이 인용된 맥락을 추출하는 프롬프트"""
    
    prompt = f"""
    아래는 논문의 본문 텍스트입니다. 이 논문에서 '{cited_paper_title}'라는 논문이 인용되었습니다.
    본문을 읽고, 저자가 해당 논문을 **어떤 목적(동의, 반박, 배경지식, 알고리즘 차용 등)으로 인용했는지** 3줄 이내로 요약해 주세요.
    
    [본문 텍스트 시작]
    {paper_text[:4000]} # 토큰 제한을 위해 일부만 절삭 (실제론 Chunking 필요)
    [본문 텍스트 끝]
    """
    
    # 엔비디아 서버에서 구동되는 Llama-3 70B 모델 호출
    completion = client.chat.completions.create(
        model="meta/llama3-70b-instruct",
        messages=[{"role": "user", "content": prompt}],
        temperature=0.2,
        max_tokens=256
    )
    
    return completion.choices[0].message.content

# 테스트 실행 (이전에 만든 get_paper_content 함수의 결과물을 넣으면 됩니다)
# result = extract_citation_context(parsed_text, "Attention Is All You Need")