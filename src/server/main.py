from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
import asyncio
import re
import json
from server.paper_parser import PaperParser
from bs4 import BeautifulSoup
import requests

app = FastAPI()

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],     # 크롬 확장프로그램의 모든 도메인 허용
    allow_credentials=True,
    allow_methods=["*"],     # OPTIONS, POST, GET 등 모든 메서드 허용 (405 에러 해결의 핵심!)
    allow_headers=["*"],     # 모든 헤더 허용
)

# 클라이언트 요청 모델에 url과 title 추가, doi는 Optional로 변경
class ChatRequest(BaseModel):
    tabId: str
    url: str
    title: str
    doi: str = None
    prompt: str

def extract_arxiv_id(url: str):
    """URL에서 arXiv ID 추출"""
    match = re.search(r'arxiv\.org/(?:abs|pdf)/(\d{4}\.\d{4,5})', url)
    return match.group(1) if match else None

async def generate_answer_stream(req: ChatRequest):
    yield f"data: {json.dumps({'chunk': '문서를 분석 중입니다...\n', 'done': False})}\n\n"
    await asyncio.sleep(0.1)

    # 1. 백엔드에서 URL 기반 식별자 추출
    arxiv_id = extract_arxiv_id(req.url)
    
    # 2. 작성하신 파서를 이용해 본문 텍스트 추출 (I/O 블로킹 방지를 위해 쓰레드 풀 권장)
    try:
        # 실무에서는 await asyncio.to_thread(PaperParser.get_paper_content, req.url, arxiv_id) 사용 권장
        paper_text = PaperParser.get_paper_content(url=req.url, arxiv_id=arxiv_id)
    except Exception as e:
        paper_text = f"❌ 문서 추출 실패: {e}"

    if paper_text.startswith("❌"):
        yield f"data: {json.dumps({'chunk': paper_text, 'done': True})}\n\n"
        return

    # 3. 추출된 텍스트 청킹(Chunking) 및 FAISS/LLM 연동 (모의 응답)
    # text_length = len(paper_text)
    # chunk_result = my_faiss_search(paper_text, req.prompt) 
    
    yield f"data: {json.dumps({'chunk': f'문서 추출 성공 (길이: {len(paper_text)}자). AMiner 네트워크 탐색을 시작합니다...\n\n', 'done': False})}\n\n"
    
    # LLM 스트리밍 응답 모의
    mock_reply = f"질문하신 '{req.prompt}'에 대한 답변입니다. 본문 내용에 따르면..."
    for i in range(0, len(mock_reply), 5):
        yield f"data: {json.dumps({'chunk': mock_reply[i:i+5], 'done': False})}\n\n"
        await asyncio.sleep(0.2)

    yield f"data: {json.dumps({'chunk': '', 'done': True})}\n\n"

@app.post("/api/chat")
async def chat_endpoint(request: ChatRequest):
    return StreamingResponse(generate_answer_stream(request), media_type="text/event-stream")

class AnalyzeRequest(BaseModel):
    url: str
    title: str

@app.post("/api/analyze")
async def analyze_url_endpoint(req: AnalyzeRequest):
    # 1. ArXiv URL 검사
    arxiv_match = re.search(r'arxiv\.org/(?:abs|pdf)/(\d{4}\.\d{4,5})', req.url)
    if arxiv_match:
        return {"status": "success", "doi": f"arXiv:{arxiv_match.group(1)}"}

    # 2. 서버 측 웹 스크래핑을 통한 논문 메타태그 탐색
    try:
        # 서버에서 해당 URL에 접근 (가벼운 HTML 헤더만 파싱)
        headers = {"User-Agent": "Mozilla/5.0"}
        response = requests.get(req.url, headers=headers, timeout=5)
        soup = BeautifulSoup(response.text, 'html.parser')

        # 학술 출판사들이 공통적으로 사용하는 메타태그 확인
        doi_meta = soup.find('meta', attrs={'name': 'citation_doi'}) or \
                   soup.find('meta', attrs={'name': 'dc.identifier', 'scheme': 'doi'})
        
        if doi_meta and doi_meta.get('content'):
            return {"status": "success", "doi": doi_meta['content']}
            
    except Exception as e:
        print(f"URL 분석 에러: {e}")

    # 못 찾았을 경우
    return {"status": "not_found", "doi": None}