"""
- POST /api/analyze  -> {"doi": "..."} 또는 {"doi": null}  (background.js가 res.json()으로 읽음)
- POST /api/chat      -> text/event-stream, "data: {...}\\n\\n" 형식.
                         {"chunk": "..."} 를 여러 번 보내고 마지막에 {"done": true}.
                         (background.js의 SSE 파서와 정확히 맞춰야 함)

실행: uvicorn backend.server:app --host 0.0.0.0 --port 8000 --app-dir src

cloudflared tunnel --url http://localhost:8000

"""
import os
import re
import json
from typing import Optional

import requests
import difflib
from bs4 import BeautifulSoup
from fastapi import FastAPI
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from backend.graph_pipeline import research_app, build_generation_prompt, _client, LLM_MODEL
from backend.db import get_paper_db

app = FastAPI()

SESSION_CACHE: dict[str, dict] = {}
MAX_HISTORY_TURNS = 4


# ==========================================
# /api/analyze - 클라이언트 정규식이 못 찾은 DOI를 서버에서 정밀하게 찾는다.
# 전략: 1) 페이지를 받아서 citation_doi 메타태그(Highwire Press 태그, 대부분의
#          출판사 페이지에 있음) 확인
#       2) 없으면 og:title/<title> 텍스트로 Crossref API에 제목 검색.
# ==========================================
class AnalyzeRequest(BaseModel):
    url: str
    title: Optional[str] = None


DOI_REGEX = re.compile(r"10\.\d{4,9}/[-._;()/:A-Z0-9]+", re.IGNORECASE)


def _extract_doi_from_meta_tags(html: str) -> Optional[str]:
    soup = BeautifulSoup(html, "html.parser")
    for name in ("citation_doi", "dc.identifier", "DC.Identifier", "prism.doi"):
        tag = soup.find("meta", attrs={"name": name})
        if tag and tag.get("content"):
            match = DOI_REGEX.search(tag["content"])
            if match:
                return match.group(0)
    return None

def _clean_text(text: str) -> str:
    """제목 비교를 위해 특수문자와 공백을 제거하고 소문자로 통일"""
    if not text: 
        return ""
    return re.sub(r'[^a-z0-9]', '', text.lower())

def _lookup_doi_via_crossref(title: str) -> Optional[str]:
    if not title or len(title) < 10:
        return None
        
    try:
        resp = requests.get(
            "https://api.crossref.org/works",
            params={"query.bibliographic": title, "rows": 3},
            timeout=10,
        )
        resp.raise_for_status()
        items = resp.json().get("message", {}).get("items", [])
        
        req_title_clean = _clean_text(title)
        
        for item in items:
            crossref_title = item.get("title", [""])[0]
            cr_title_clean = _clean_text(crossref_title)
            
            if not cr_title_clean:
                continue
                
            similarity = difflib.SequenceMatcher(None, req_title_clean, cr_title_clean).ratio()
            
            if similarity > 0.85 or cr_title_clean in req_title_clean:
                return item.get("DOI")
                
    except Exception as e:
        print(f"Crossref 조회 실패: {e}")
        
    return None


@app.post("/api/analyze")
def analyze_url(req: AnalyzeRequest):
    doi = None
    
    try:
        resp = requests.get(req.url, timeout=10, headers={"User-Agent": "Mozilla/5.0"})
        resp.raise_for_status()
        doi = _extract_doi_from_meta_tags(resp.text)
    except Exception as e:
        print(f"페이지 fetch 실패, 메타태그 확인 스킵: {e}")

    if not doi:
        doi = _lookup_doi_via_crossref(req.title)

    return {"doi": doi}


# ==========================================
# /api/chat - LangGraph로 검색/경로탐색을 마친 뒤, 최종 답변을 스트리밍으로 생성.
# ==========================================
class ChatRequest(BaseModel):
    tabId: str
    doi: Optional[str] = None
    prompt: str
    url: Optional[str] = None
    title: Optional[str] = None


def _sse(data: dict) -> str:
    return f"data: {json.dumps(data, ensure_ascii=False)}\n\n"

def _run_chat_stream(req: ChatRequest):
    cache_key = req.tabId
    
    # 1) 세션 초기화 및 캐시 확인
    if cache_key not in SESSION_CACHE:
        SESSION_CACHE[cache_key] = {
            "source_doi": req.doi,
            "source_meta": {},
            "source_text": "",
            "history": []  # [{"role": "user"|"assistant", "content": "..."}]
        }
    
    session = SESSION_CACHE[cache_key]

    base_state = {
        "user_prompt": req.prompt,
        "source_doi": req.doi or "",
    }

    try:
        result_state = base_state.copy()
        
        if not (session.get("source_doi") == req.doi and session.get("source_text")):
            base_state.update({
                "source_meta": {}, "source_text": "", "sub_tasks": [], 
                "needs_external": [], "graph_paths": [], "extracted_contexts": []
            })
        else:
            base_state.update({
                "source_meta": session["source_meta"], "source_text": session["source_text"],
                "sub_tasks": [], "needs_external": [], "graph_paths": [], "extracted_contexts": []
            })

        for output in research_app.stream(base_state, config={"configurable": {}}):
                for node_name, node_state in output.items():
                    yield _sse({"chunk": ""})
                    result_state.update(node_state)
                
        session["source_doi"] = req.doi
        session["source_meta"] = result_state["source_meta"]
        session["source_text"] = result_state["source_text"]
            
    except Exception as e:
        print(f"파이프라인 실행 실패: {e}")
        yield _sse({"chunk": f"검색 파이프라인 오류: {e}"})
        yield _sse({"done": True})
        return
    
    print("[Step 1] LangGraph 탐색 성공")
    
    try:
        graph_paths = result_state.get("graph_paths", [])
        source_meta = result_state.get("source_meta", {})
        source_title = source_meta.get("title", "현재 논문 (출발점)")
        
        unique_paths = []
        seen_targets = set()

        for gp in graph_paths:
            target_id = gp.get("target_id")
            if target_id in seen_targets:
                continue
            seen_targets.add(target_id)
            
            if "path_nodes" in gp:
                unique_paths.append({
                    "sub_task": gp.get("sub_task", "관련 정보 탐색"),
                    "path_nodes": gp["path_nodes"],
                    "path_type": gp.get("path_type", "unknown")
                })

        follow_ups = source_meta.get("follow_up_raw", [])
        for i, fw in enumerate(follow_ups):
            unique_paths.append({
                "sub_task": "후속 연구 탐색",
                "path_nodes": [
                    {"id": "source_node", "title": source_title, "role": "home", "relation": None},
                    {"id": f"follow_up_{i}", "title": f"[{fw.get('year')}] {fw.get('title')}", "role": "target", "relation": "CITED_BY"}
                ],
                "path_type": "citation"
            })

        if unique_paths:
            yield _sse({"graph_data": unique_paths})
        
        print("[Step 2] 그래프 UI 데이터 프론트엔드 전송 완료")

        # 2) 프롬프트 및 히스토리 조립
        prompt = build_generation_prompt(result_state)
        print(f"[Step 3] 프롬프트 조립 완료 (글자수: {len(prompt)}자)")

        messages = [{"role": "system", "content": prompt}]
        
        for turn in session.get("history", [])[-8:]:
            if turn.get("role") in ["user", "bot"]:
                role = "assistant" if turn["role"] == "bot" else turn["role"]
                messages.append({"role": role, "content": turn["text"]})
                
        messages.append({"role": "user", "content": req.prompt})

        print(f"[Step 4] Groq(LLM) API 호출 시작 (전송할 메시지 {len(messages)}개)...")
        # (이하 스트리밍 로직 동일)

        # 3) Groq 모델 호출 (스트리밍)
        stream = _client.chat.completions.create(
            model=LLM_MODEL,
            messages=messages,
            temperature=0,
            frequency_penalty=0.5,
            presence_penalty=0.3,
            max_tokens=4096,
            stream=True,
        )
        
        print("[Step 5] LLM 응답 수신 시작!")
        full_response = []
        for event in stream:
            delta = event.choices[0].delta.content if event.choices else None
            if delta:
                full_response.append(delta)
                yield _sse({"chunk": delta})
                
        print("[Step 6] 스트리밍 무사히 완료")
        
        bot_response_text = "".join(full_response)
        if "history" not in session:
            session["history"] = []
            
        session["history"].append({"role": "user", "text": req.prompt})
        session["history"].append({"role": "bot", "text": bot_response_text})
        
    except Exception as e:
        print(f"\nFatal Error occured: {e}\n")
        yield _sse({"chunk": f"\n\n답변을 생성하는 중 서버에서 에러가 발생했습니다: {e}"})
        
    finally:
        yield _sse({"done": True})


@app.post("/api/chat")
def chat(req: ChatRequest):
    return StreamingResponse(_run_chat_stream(req), media_type="text/event-stream")