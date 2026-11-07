import os
import time
import random
import hashlib
import re
import requests
from bs4 import BeautifulSoup
import pymupdf
from dotenv import load_dotenv, find_dotenv

CACHE_DIR = os.getenv("PAPER_CACHE_PATH", "./cache")
os.makedirs(CACHE_DIR, exist_ok=True)

load_dotenv(find_dotenv())
EMAIL = os.getenv("PUBLIC_EMAIL", "researcher@example.com")

BROWSER_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,application/pdf,*/*;q=0.8",
}

class PaperParser:
    """
    OpenAlex, PyMuPDF, Jina Reader를 결합한 학술 논문 파서.
    Open Access 여부를 먼저 판단하여 유료 논문은 즉시 초록으로 대체.
    """

    BOT_SIGNATURES = [
        "making sure you're not a bot",
        "please enable javascript",
        "just a moment...",
        "attention required! | cloudflare",
        "access denied",
        "security check",
        "verify you are human"
    ]

    # utility functions
    @staticmethod
    def get_cache_path(identifier: str) -> str:
        safe_hash = hashlib.md5(identifier.strip().encode('utf-8')).hexdigest()
        return os.path.join(CACHE_DIR, f"{safe_hash}.txt")

    @staticmethod
    def normalize_openalex_id(identifier: str) -> str:
        """DOI, arXiv ID, URL 형태를 OpenAlex API 식별자로 정규화"""
        cleaned = identifier.strip()
        
        # arXiv pattern
        arxiv_match = re.search(r"(\d{4}\.\d{4,5}(?:v\d+)?)", cleaned)
        if "arxiv" in cleaned.lower() or (arxiv_match and not cleaned.startswith("10.")):
            return f"arxiv:{arxiv_match.group(1)}" if arxiv_match else cleaned

        # DOI pattern
        doi_match = re.search(r"(10\.\d{4,9}/[-._;()/:A-Za-z0-9]+)", cleaned)
        if doi_match:
            return f"doi:{doi_match.group(1)}"

        # Remove OpenAlex Work ID
        if cleaned.startswith("W") and cleaned[1:].isdigit():
            return cleaned

        return cleaned

    @staticmethod
    def reconstruct_abstract(inverted_index: dict) -> str:
        """OpenAlex의 inverted index 딕셔너리를 평문 초록으로 복원"""
        if not inverted_index:
            return ""
        positions = []
        for word, idxs in inverted_index.items():
            for idx in idxs:
                positions.append((idx, word))
        positions.sort(key=lambda x: x[0])
        return " ".join(word for _, word in positions)

    # parsing engines
    @staticmethod
    def parse_pdf(pdf_content: bytes) -> str:
        """PyMuPDF 메모리 스트림을 통해 PDF 텍스트 추출"""
        text = ""
        try:
            with pymupdf.open(stream=pdf_content, filetype="pdf") as doc:
                for page in doc:
                    text += page.get_text() + "\n"
        except Exception as e:
            print(f"[PyMuPDF] 파싱 에러: {e}")
            return ""
        return text.strip()

    @staticmethod
    def fetch_via_jina(url: str) -> str:
        """Jina Reader API를 호출하여 WAF 우회 및 본문 추출"""
        jina_url = f"https://r.jina.ai/{url}"
        print(f"[Jina] 요청: {url}")
        
        headers = {
            "User-Agent": BROWSER_HEADERS["User-Agent"],
            "X-With-Generated-Alt": "true"
        }
        
        try:
            res = requests.get(jina_url, headers=headers, timeout=(5, 25))
            res.raise_for_status()
            text = res.text.strip()
            
            lower_text = text.lower()
            if any(sig in lower_text for sig in PaperParser.BOT_SIGNATURES) or len(text) < 300:
                print("[Jina] 실패: 봇 차단 페이지 감지 또는 결과 텍스트가 너무 짧음")
                return ""
            return text
        except Exception as e:
            print(f"[Jina] 요청 실패: {e}")
            return ""

    # External API integration
    @staticmethod
    def query_openalex(identifier: str) -> dict | None:
        """OpenAlex Works API에서 메타데이터, OA 여부, PDF URL, Landing URL 조회"""
        norm_id = PaperParser.normalize_openalex_id(identifier)
        url = f"https://api.openalex.org/works/{norm_id}"
        params = {"mailto": EMAIL}
        
        print(f"[OpenAlex] 메타데이터 조회: {norm_id}")
        try:
            res = requests.get(url, params=params, headers=BROWSER_HEADERS, timeout=(5, 10))
            if res.status_code == 200:
                data = res.json()
                
                is_oa = data.get("open_access", {}).get("is_oa", False)
                
                best_oa = data.get("best_oa_location") or {}
                pdf_url = best_oa.get("pdf_url")
                landing_url = best_oa.get("landing_page_url") or data.get("doi")
                
                if not pdf_url and data.get("primary_location"):
                    pdf_url = data["primary_location"].get("pdf_url")
                    if not landing_url:
                        landing_url = data["primary_location"].get("landing_page_url")

                return {
                    "title": data.get("title", "Unknown Title"),
                    "is_oa": is_oa,
                    "pdf_url": pdf_url,
                    "landing_page_url": landing_url,
                    "abstract": PaperParser.reconstruct_abstract(data.get("abstract_inverted_index"))
                }
            else:
                return None
        except Exception as e:
            print(f"[OpenAlex] API 통신 오류: {e}")
            return None

    # ------------------------------------------
    # 통합 컨트롤러 (캐시 -> PDF -> Jina(조건부) -> Abstract)
    # ------------------------------------------
    @staticmethod
    def get_paper_content(identifier: str) -> str:
        if not identifier:
            return "유효한 식별자가 입력되지 않았습니다."

        identifier = identifier.strip()
        cache_path = PaperParser.get_cache_path(identifier)
        
        # 1. 로컬 캐시 조회
        if os.path.exists(cache_path):
            with open(cache_path, "r", encoding="utf-8") as f:
                content = f.read()
                if len(content) >= 100 and not any(sig in content.lower() for sig in PaperParser.BOT_SIGNATURES):
                    print(f"[Cache] 로컬 캐시 로드 완료: {identifier}")
                    return content

        extracted_text = ""
        should_cache = False

        # 2. arXiv 관련 패턴
        if "arxiv.org" in identifier.lower() or "10.48550/arXiv." in identifier or "arXiv:" in identifier:
            match = re.search(r"(\d{4}\.\d{4,5})", identifier)
            if match:
                arxiv_id = match.group(1)
                direct_pdf_url = f"https://arxiv.org/pdf/{arxiv_id}.pdf"
                print(f"[arXiv] PDF 직접 다운로드 시도: {direct_pdf_url}")
                
                try:
                    res = requests.get(direct_pdf_url, headers=BROWSER_HEADERS, timeout=15)
                    if res.status_code == 200:
                        pdf_text = PaperParser.parse_pdf(res.content)
                        if len(pdf_text) >= 300:
                            extracted_text = pdf_text
                            should_cache = True
                            print("[arXiv] 본문 추출 성공")
                except Exception as e:
                    print(f"[arXiv] PDF 다운로드 실패: {e}")

        # 3. OpenAlex 및 기타 소스 조회
        if not extracted_text:
            openalex_meta = PaperParser.query_openalex(identifier)

            if openalex_meta:
                is_oa = openalex_meta.get("is_oa", False)
                pdf_url = openalex_meta.get("pdf_url")
                
                # 3-1. PDF 직접 다운로드
                if pdf_url:
                    print(f"[PDF] 직접 다운로드 시도: {pdf_url}")
                    try:
                        time.sleep(random.uniform(0.5, 1.2))
                        res = requests.get(pdf_url, headers=BROWSER_HEADERS, timeout=(5, 20), allow_redirects=True)
                        if res.status_code == 200 and "application/pdf" in res.headers.get("Content-Type", "").lower():
                            pdf_text = PaperParser.parse_pdf(res.content)
                            if len(pdf_text) >= 300:
                                extracted_text = pdf_text
                                should_cache = True
                                print("[PDF] 본문 추출 성공")
                    except Exception as e:
                        print(f"[PDF] 직접 다운로드 실패: {e}")

                # 3-2. Jina Reader (Open Access 랜딩 페이지)
                if not extracted_text and is_oa and openalex_meta.get("landing_page_url"):
                    landing_url = openalex_meta["landing_page_url"]
                    print(f"[Jina] Open Access 랜딩 페이지 스크래핑 시도: {landing_url}")
                    fetched = PaperParser.fetch_via_jina(landing_url)
                    if fetched and len(fetched) >= 300:
                        extracted_text = fetched
                        should_cache = True

                # 3-3. 실패 시 초록(Abstract)으로 대체
                if not extracted_text and openalex_meta.get("abstract"):
                    reason = "유료/비공개 논문" if not is_oa else "본문 웹 스크래핑 차단"
                    print(f"[Fallback] 본문 수집 실패({reason}) -> 초록으로 대체 반환")
                    extracted_text = (
                        f"# {openalex_meta.get('title')}\n\n"
                        f"**[Notice] {reason} 사유로 논문 전문(Full-text)을 추출하지 못해 초록(Abstract) 정보만 제공됩니다.**\n\n"
                        f"## Abstract\n{openalex_meta['abstract']}"
                    )
                    should_cache = True

            # 4. 미등록 URL 강제 스크래핑
            if not extracted_text and (identifier.startswith("http://") or identifier.startswith("https://")):
                print(f"[Jina] 미등록 URL 스크래핑 시도: {identifier}")
                fetched = PaperParser.fetch_via_jina(identifier)
                if fetched and len(fetched) >= 300:
                    extracted_text = fetched
                    should_cache = True

        # 5. 캐시 저장 및 최종 반환
        if extracted_text:
            if should_cache:
                with open(cache_path, "w", encoding="utf-8") as f:
                    f.write(extracted_text)
                print(f"[Cache] 새 데이터 로컬 캐시 저장 완료: {identifier}")
            
            return extracted_text

        return "모든 경로를 통한 본문 추출에 실패했습니다."