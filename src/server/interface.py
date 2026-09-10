from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
import uvicorn

app = FastAPI(title="Research RAG Server")

# 🚨 핵심: CORS(Cross-Origin Resource Sharing) 설정
# 로컬 웹페이지(Client)에서 로컬 서버(Port 8000)로 API를 쏠 때 
# 브라우저가 보안상 차단하는 것을 막아주는 필수 설정입니다.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"], # 실제 서비스 배포 시에는 특정 도메인만 허용하도록 변경
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# 클라이언트로부터 받을 데이터 구조 정의
class QueryRequest(BaseModel):
    query: str
    current_url: str  # 확장 프로그램 환경을 대비해 '현재 읽고 있는 페이지 URL'도 같이 받음

@app.post("/api/ask")
async def process_query(request: QueryRequest):
    print(f"📥 [수신된 질문]: {request.query}")
    print(f"🌐 [현재 페이지]: {request.current_url}")
    
    # -----------------------------------------------------
    # TODO: 여기에 우리가 지금까지 만든 파이프라인을 연결합니다.
    # 1. Kùzu 그래프 DB에서 경로 탐색
    # 2. arXiv/ar5iv 본문 스크래핑 및 파싱 (get_paper_content)
    # 3. NVIDIA NIM API로 답변 생성
    # -----------------------------------------------------
    
    # 가상의 처리 완료 응답
    fake_answer = f"성공적으로 처리되었습니다. (질문: {request.query})"
    
    return {
        "status": "success",
        "answer": fake_answer
    }

if __name__ == "__main__":
    # 서버 실행: python server.py
    print("🚀 RAG 서버가 시작되었습니다. (http://localhost:8000)")
    uvicorn.run(app, host="0.0.0.0", port=8000)