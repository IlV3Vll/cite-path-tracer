"""
LangGraph 기반 논문 리서치 파이프라인.

검색/경로탐색까지만 처리한 뒤 server.py에서 NVIDIA LLM을 스트리밍 호출합니다.
최적화: 타이머 로깅, 외부 탐색 스크래핑 제거, 임베딩 부하 최소화 및 멀티스레딩 적용.
"""
import os
import json
import re
import time
import requests
import concurrent.futures
from functools import wraps
from typing import TypedDict, List

from openai import OpenAI
from langgraph.graph import StateGraph, END

from backend import db
import backend.paper_parser
from backend.db import get_paper_db

GROQ_API_KEY = os.getenv("GROQ_API_KEY")
LLM_MODEL = os.getenv("LLM_MODEL")

_client = OpenAI(
    base_url="https://api.groq.com/openai/v1",
    api_key=GROQ_API_KEY
)

PARSER_FAILURE_MSG = "모든 경로를 통한 본문 추출에 실패했습니다."

# utility fuctions
def log_step(step_name):
    """노드 실행 시간을 측정해 콘솔에 출력하는 데코레이터"""
    def decorator(func):
        @wraps(func)
        def wrapper(state, *args, **kwargs):
            start = time.perf_counter()
            print(f"\n[START] {step_name}...")
            result = func(state, *args, **kwargs)
            elapsed = time.perf_counter() - start
            print(f"[DONE]  {step_name} 소요 시간: {elapsed:.2f}초")
            return result
        return wrapper
    return decorator

def call_llm_json(prompt: str, temperature: float = 0.2, max_tokens: int = 512) -> dict:
    completion = _client.chat.completions.create(
        model=LLM_MODEL,
        messages=[
            {
                "role": "system",
                "content": "You must respond with ONLY a valid JSON object. No markdown, no preamble.",
            },
            {"role": "user", "content": prompt},
        ],
        temperature=temperature,
        max_tokens=max_tokens,
    )
    raw = completion.choices[0].message.content.strip()
    cleaned = re.sub(r"^```(json)?|```$", "", raw, flags=re.MULTILINE).strip()
    try:
        return json.loads(cleaned)
    except json.JSONDecodeError:
        return {"sub_tasks": [cleaned], "needs_external_citation": [False]}


# State Definition
class PaperResearchState(TypedDict):
    user_prompt: str
    source_doi: str
    source_meta: dict
    source_text: str
    sub_tasks: List[str]
    needs_external: List[bool]
    needs_external_full_text: List[bool]
    graph_paths: List[dict]
    extracted_contexts: List[str]


# Node Functions for LangGraph
@log_step("Node 1: fetch_source_paper")
def fetch_source_paper(state: PaperResearchState) -> dict:
    """출발점(Source) 논문의 메타데이터와 본문을 수집합니다."""
    if state.get("source_meta") and state.get("source_text"):
        return {"source_meta": state["source_meta"], "source_text": state["source_text"]}

    target_identifier = state.get("source_doi")
    db_conn = get_paper_db()
    meta = db_conn.get_paper_by_doi(target_identifier) 
    
    if not meta:
        meta = {"id": target_identifier, "title": "Unknown Title", "abstract": ""}

    # 1. 부족한 DB 데이터를 OpenAlex API로 실시간 보충 (후속 연구 탐색)
    follow_up_texts = []
    follow_up_raw = []
    
    if target_identifier:
        try:
            openalex_url = f"https://api.openalex.org/works?filter=cites:https://doi.org/{target_identifier}&sort=cited_by_count:desc&per-page=3"
            res = requests.get(openalex_url, timeout=5)
            if res.status_code == 200:
                for cw in res.json().get("results", []):
                    year = cw.get("publication_year")
                    title = cw.get("title")
                    follow_up_texts.append(f"- [{year}] {title}")
                    follow_up_raw.append({"year": year, "title": title}) 
        except Exception:
            pass
            
    meta["follow_up_studies"] = "\n".join(follow_up_texts) if follow_up_texts else "확인된 후속 연구 없음"
    meta["follow_up_raw"] = follow_up_raw

    # 2. 전문(Full-text) 추출 시도 및 플래그 기반 검증
    full_text = ""
    if target_identifier:
        raw_text = backend.paper_parser.PaperParser.get_paper_content(target_identifier)
        is_fetch_success = bool(raw_text and raw_text != PARSER_FAILURE_MSG)
        
        if is_fetch_success:
            full_text = raw_text

    # 전문 추출 실패 시 초록으로 대체
    if not full_text:
        full_text = meta.get("abstract") or ""

    return {"source_meta": meta, "source_text": full_text}

@log_step("Node 2: decompose_prompt")
def decompose_prompt(state: PaperResearchState) -> dict:
    """사용자의 질문을 분석하여 하위 작업으로 분해하고 외부 논문 필요 여부를 결정합니다."""
    prompt = f"""
사용자가 아래 논문에 대해 질문했습니다.

논문 제목: {state['source_meta'].get('title')}
사용자 질문: {state['user_prompt']}

이 질문을 답변 가능한 1~3개의 하위 작업으로 분해하세요.
각 하위 작업에 대해 다음 2가지를 판단하세요:
1. 이 논문 본문만으로 부족하여 외부 논문(인용/유사)을 찾아야 하는가? (needs_external_citation)
2. 외부 논문을 찾을 때 초록(Abstract)만으로 충분한가, 아니면 구체적인 실험수치/방법론 등을 알아야 해서 외부 논문의 전문(Full-text)까지 읽어야 하는가? (needs_full_text)

다음 JSON 형식으로만 응답하세요:
{{
  "sub_tasks": ["...", "..."], 
  "needs_external_citation": [true, false],
  "needs_full_text": [true, false]
}}
"""
    result = call_llm_json(prompt)
    sub_tasks = result.get("sub_tasks", [state["user_prompt"]])
    needs_external = result.get("needs_external_citation", [False] * len(sub_tasks))
    needs_full = result.get("needs_full_text", [False] * len(sub_tasks))
    
    # 누락된 배열 길이 보정 방어 로직
    if len(needs_external) < len(sub_tasks):
        needs_external += [False] * (len(sub_tasks) - len(needs_external))
    if len(needs_full) < len(sub_tasks):
        needs_full += [False] * (len(sub_tasks) - len(needs_full))
        
    return {
        "sub_tasks": sub_tasks, 
        "needs_external": needs_external,
        "needs_external_full_text": needs_full
    }

@log_step("Node 3: explore_graph_paths")
def explore_graph_paths(state: PaperResearchState) -> dict:
    """출발점 논문과 유사/인용 관계에 있는 외부 논문들을 DB에서 탐색하여 연결 그래프를 생성합니다."""
    db_conn = get_paper_db()
    source_id = state["source_meta"].get("id")
    source_title = state["source_meta"].get("title", "현재 논문 (출발점)")
    
    paths = []
    candidates_pool = [] 

    for sub_task, needs_ext, needs_full in zip(state["sub_tasks"], state["needs_external"], state["needs_external_full_text"]):
        if not needs_ext or source_id is None:
            continue

        candidates = db_conn.similar_papers(sub_task, k=3)
        for cand in candidates:
            if cand["id"] == source_id:
                continue
                
            candidates_pool.append(cand) 
            
            raw_path_result = db_conn.find_path(source_id, cand["id"], max_depth=3)
            path_nodes = []
            
            if raw_path_result:
                raw_path = raw_path_result["path"]
                path_type = raw_path_result["type"]
            else:
                raw_path = []
                path_type = "unknown"
            
            if not raw_path or len(raw_path) < 2:
                path_nodes = [
                    {"id": "source_node", "title": source_title, "role": "home", "relation": None},
                    {"id": cand["id"], "title": cand.get("title", "Unknown"), "role": "target", "relation": "UNLINKED_BUT_SIMILAR"}
                ]
                raw_path = [{"id": cand["id"], "relation": "UNLINKED_BUT_SIMILAR"}]
            else:
                for i, step in enumerate(raw_path):
                    step_id = step["id"]
                    relation = step.get("relation") if i > 0 else None
                    
                    if step_id == source_id:
                        node_id, role, title = "source_node", "home", source_title
                    elif step_id == cand["id"]:
                        node_id, role, title = step_id, "target", cand.get("title", "Unknown")
                    else:
                        node_id, role = step_id, "mid"
                        mid_meta = db_conn.get_paper_by_id(step_id)
                        title = mid_meta.get("title") if mid_meta else f"경유 논문 ({step_id})"
                        
                    path_nodes.append({
                        "id": node_id,
                        "title": title,
                        "role": role,
                        "relation": relation
                    })

            paths.append({
                "sub_task": sub_task,
                "needs_full_text": needs_full,
                "target_id": cand["id"],
                "target_meta": cand,
                "path": raw_path, 
                "path_nodes": path_nodes,
                "path_type": path_type
            })

    for i in range(len(candidates_pool)):
        c1 = candidates_pool[i]
        c1_refs = set(db_conn.get_references(c1["id"], limit=1000))
        
        for j in range(i + 1, len(candidates_pool)):
            c2 = candidates_pool[j]
            c2_refs = set(db_conn.get_references(c2["id"], limit=1000))
            
            relation = None
            if c2["id"] in c1_refs:
                relation = "CITES"
            elif c1["id"] in c2_refs:
                relation = "CITED_BY"
                
            if relation:
                paths.append({
                    "sub_task": "연관 연구간 교차 참조",
                    "needs_full_text": False,
                    "target_id": c2["id"],
                    "target_meta": c2,
                    "path": [
                        {"id": c1["id"], "relation": "SOURCE"},
                        {"id": c2["id"], "relation": relation}
                    ],
                    "path_nodes": [
                        {"id": c1["id"], "title": c1.get("title"), "role": "target", "relation": None},
                        {"id": c2["id"], "title": c2.get("title"), "role": "target", "relation": relation}
                    ]
                })

    return {"graph_paths": paths}

@log_step("Node 4: extract_local_context")
def extract_local_context(state: PaperResearchState) -> dict:
    """Source 논문 자체에서 관련 문단을 추립니다."""
    db_conn = get_paper_db()
    contexts: List[str] = []

    if state.get("source_text"):
        contexts.extend(
            _top_chunks(db_conn, state["source_text"], state["user_prompt"], k=3)
        )
    
    return {"extracted_contexts": contexts}

def should_extract_external(state: PaperResearchState) -> str:
    """
    조건부 라우팅(Conditional Edge) 함수
    외부 탐색 경로(graph_paths)가 존재하면 외부 추출 노드로, 없으면 종료합니다.
    """
    if state.get("graph_paths") and len(state["graph_paths"]) > 0:
        print("🔀 [Router] 외부 논문 탐색 결과 존재 -> 외부 컨텍스트 추출 진행")
        return "extract_external"
    
    print("🔀 [Router] 외부 논문 탐색 결과 없음 -> 컨텍스트 추출 완료(END)")
    return "end"

@log_step("Node 5: extract_external_contexts")
def extract_external_contexts(state: PaperResearchState) -> dict:
    """수집된 그래프 경로를 바탕으로 타겟 논문들의 핵심 문단을 병렬로 추출합니다."""
    db_conn = get_paper_db()
    
    # 앞선 extract_local_context에서 넘겨준 리스트를 이어받음
    contexts: List[str] = state.get("extracted_contexts", [])

    def process_target_paper(gp):
        target_meta = gp["target_meta"]
        needs_full = gp["needs_full_text"]
        
        text = target_meta.get("abstract") or ""
        is_fetch_success = False
        
        # 본문이 필요하다고 판단된 경우 동적 파싱 시도
        if needs_full and target_meta.get("doi"):
            print(f"🔄 [본문 동적 파싱]: {target_meta['doi']}")
            raw_result = backend.paper_parser.PaperParser.get_paper_content(target_meta["doi"])
            
            if raw_result and raw_result != PARSER_FAILURE_MSG:
                text = raw_result
                is_fetch_success = True
                
        if not text:
            return []
            
        path_desc = " -> ".join(f"{step['relation']}" for step in gp["path"][1:]) or "직접 유사"
        source_type = "본문" if (needs_full and is_fetch_success) else "초록"
        header = f"[{target_meta.get('title')} ({source_type}) | 관계: {path_desc}]"
        
        extracted = []
        
        b_chunks = _top_chunks(db_conn, text, gp["sub_task"], k=2)
        for chunk in b_chunks:
            extracted.append(f"{header}\n{chunk}")

        path_nodes = gp["path"]
        if len(path_nodes) > 2:
            mid_nodes = path_nodes[1:-1]
            for step in mid_nodes:
                mid_meta = db_conn.get_paper_by_id(step["id"])
                if mid_meta and mid_meta.get("abstract"):
                    mid_text = mid_meta["abstract"][:800] 
                    extracted.append(
                        f"[논리적 연결 고리: {mid_meta.get('title')} (관계: {step['relation']})]\n"
                        f"{mid_text}"
                    )

        return extracted

    # 중복 ID 필터링
    seen_ids = set()
    unique_graph_paths = []
    
    for gp in state["graph_paths"]:
        if gp["target_id"] not in seen_ids:
            seen_ids.add(gp["target_id"])
            unique_graph_paths.append(gp)

    # 멀티스레딩으로 외부 논문 병렬 처리
    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as executor:
        future_to_path = {executor.submit(process_target_paper, gp): gp for gp in unique_graph_paths}
        
        for future in concurrent.futures.as_completed(future_to_path):
            try:
                contexts.extend(future.result())
            except Exception as exc:
                print(f"⚠️ 타겟 논문 파싱 중 예외 발생: {exc}")

    return {"extracted_contexts": contexts}


def _top_chunks(db_conn, text: str, query: str, k: int, chunk_size: int = 800, overlap: int = 100) -> List[str]:
    """텍스트를 청크로 분할하고 임베딩 유사도가 높은 k개를 반환합니다."""
    import numpy as np

    if not text:
        return []

    chunks = []
    step = max(chunk_size - overlap, 1)
    for start in range(0, len(text), step):
        chunk = text[start : start + chunk_size].strip()
        if len(chunk) > 50:
            chunks.append(chunk)
            
    if not chunks:
        return []

    if len(chunks) > 20:
        keywords = [w.lower() for w in query.split() if len(w) > 1]
        scored_chunks = [
            (chunk, sum(chunk.lower().count(kw) for kw in keywords))
            for chunk in chunks
        ]
        chunks = [c for c, score in sorted(scored_chunks, key=lambda x: x[1], reverse=True)[:20]]

    query_vec = db_conn.embedder.encode(query, normalize_embeddings=True).astype("float32")
    chunk_vecs = db_conn.embed_chunks_with_cache(chunks)
    
    sims = chunk_vecs @ query_vec
    top_idx = np.argsort(-sims)[:k]
    return [chunks[i] for i in top_idx]


# graph pipeline builder
def build_research_graph():
    workflow = StateGraph(PaperResearchState)

    # nodes
    workflow.add_node("fetch_source", fetch_source_paper)
    workflow.add_node("decompose", decompose_prompt)
    workflow.add_node("explore_graph", explore_graph_paths)
    workflow.add_node("extract_local", extract_local_context)
    workflow.add_node("extract_external", extract_external_contexts)

    # edges
    workflow.set_entry_point("fetch_source")
    workflow.add_edge("fetch_source", "decompose")
    workflow.add_edge("decompose", "explore_graph")
    workflow.add_edge("explore_graph", "extract_local")
    workflow.add_conditional_edges(
        "extract_local",
        should_extract_external,
        {
            "extract_external": "extract_external",
            "end": END
        }
    )
    
    # 외부 추출까지 완료되면 종료
    workflow.add_edge("extract_external", END)

    return workflow.compile()

research_app = build_research_graph()

def build_generation_prompt(state: dict) -> str:
    """LLM 생성을 위한 최종 프롬프트를 구성합니다."""
    source_meta = state.get('source_meta', {})

    ref_titles = source_meta.get('reference_titles', [])
    ref_text = ("\n- " + "\n- ".join(ref_titles)) if ref_titles else "제공되지 않음"

    follow_up_text = source_meta.get('follow_up_studies', '확인된 후속 연구 없음')

    # 컨텍스트 크기 상한 제한
    MAX_CONTEXTS = 8
    MAX_CONTEXT_CHARS = 6000
    contexts = state.get("extracted_contexts", [])[:MAX_CONTEXTS]
    context_block = "\n\n---\n\n".join(contexts) or "(관련 외부 문단 없음)"
    
    if len(context_block) > MAX_CONTEXT_CHARS:
        context_block = context_block[:MAX_CONTEXT_CHARS] + "\n...(생략)"

    is_full_text = bool(backend.paper_parser.PaperParser and source_meta.get("has_full_text"))
    source_label = "본문" if is_full_text else "초록"

    return f"""당신은 논문을 읽어주는 전문 리서치 어시스턴트입니다.

[대상 논문: {source_meta.get('title')}]

[이 논문이 인용한 선행 연구 목록]
{ref_text}

[이 논문에 영향을 받은 후속 연구 (OpenAlex 실시간 탐색 결과)]
{follow_up_text}

[대상 논문 {source_label}]
{state.get('source_text', '')[:3000]}

[그래프 탐색 기반 관련 문단들]
{context_block}

[사용자 질문]
{state['user_prompt']}

위 내용을 근거로 답변하세요.
⚠️ [중요 지침]
1. 답변의 핵심 사실(수치, 결론, 실험 결과)은 반드시 제공된 [대상 논문 본문]과 [그래프 탐색 문단]에 기반해야 합니다.
2. 단, '기존 선행 연구 흐름과의 비교', '학술적 의의', '기술적 맥락(예: PPO, Curriculum Learning 등)'을 설명할 때는 제공된 데이터가 부족하더라도 당신이 가진 AI/CS 분야의 전문 지식을 적극적으로 활용하여 풍부하게 해설하십시오.
3. 제공된 컨텍스트에 명시되지 않은 선행 연구를 언급할 때는 "일반적인 학술적 맥락에서..." 또는 "관련 분야의 연구 흐름을 고려할 때..."와 같이 표현하여, 본 논문에서 직접 추출한 데이터와 구별되도록 작성하세요.
"""