import os
from dotenv import load_dotenv, find_dotenv
import time
import random
import hashlib
import requests
import urllib.robotparser
from urllib.parse import urlparse
from bs4 import BeautifulSoup
import fitz  # PyMuPDF

# ==========================================
# ⚙️ 시스템 설정 및 전역 변수
# ==========================================
CACHE_DIR = "./paper_cache"
os.makedirs(CACHE_DIR, exist_ok=True)

load_dotenv(find_dotenv())
agent_name = os.getenv("AGENT_NAME")
email = os.getenv("PUBLIC_EMAIL")

USER_AGENT = f"{agent_name} (Research Purpose; contact: {email})"
HEADERS = {"User-Agent": USER_AGENT}

ROBOTS_CACHE = {}

class paper_parser:
    def get_cache_path(identifier: str) -> str:
        """URL 또는 ArXiv ID를 고유한 해시 파일명으로 변환한다."""
        safe_hash = hashlib.md5(identifier.encode('utf-8')).hexdigest()
        return os.path.join(CACHE_DIR, f"{safe_hash}.txt")

    def can_fetch(url: str) -> bool:
        """robots.txt를 확인하여 스크래핑 허용 여부를 검사한다."""
        parsed_url = urlparse(url)
        base_url = f"{parsed_url.scheme}://{parsed_url.netloc}"
        
        if base_url not in ROBOTS_CACHE:
            rp = urllib.robotparser.RobotFileParser()
            rp.set_url(f"{base_url}/robots.txt")
            try:
                rp.read()
                ROBOTS_CACHE[base_url] = rp
            except Exception as e:
                print(f"⚠️ [{base_url}] robots.txt 읽기 실패 (허용 간주): {e}")
                ROBOTS_CACHE[base_url] = None
                return True
                
        rp = ROBOTS_CACHE[base_url]
        if rp is None:
            return True
            
        return rp.can_fetch(USER_AGENT, url)

    # ==========================================
    # 파싱 엔진: HTML & PDF
    # ==========================================
    def parse_html(html_content: bytes) -> str:
        """HTML 본문에서 노이즈를 제거하고 텍스트를 추출한다."""
        soup = BeautifulSoup(html_content, 'html.parser')
        for tag in soup(["script", "style", "nav", "footer", "header", "aside"]):
            tag.extract()
        return soup.get_text(separator='\n\n', strip=True)

    def parse_pdf(pdf_content: bytes) -> str:
        """메모리에 올라온 PDF 바이트 데이터에서 텍스트를 추출한다."""
        text = ""
        with fitz.open(stream=pdf_content, filetype="pdf") as doc:
            for page in doc:
                text += page.get_text() + "\n"
        return text

    # ==========================================
    # arXiv 전용 우회로 (ar5iv -> PDF)
    # ==========================================
    def fetch_arxiv_pipeline(arxiv_id: str) -> str:
        """ar5iv(HTML)를 먼저 시도하고, 실패 시 Export 서버(PDF)로 폴백한다."""
        ar5iv_url = f"https://ar5iv.labs.arxiv.org/html/{arxiv_id}"
        print(f"ar5iv HTML 추출 시도: {arxiv_id}")
        
        time.sleep(random.uniform(0.5, 1.5)) # 매너 딜레이
        
        try:
            response = requests.get(ar5iv_url, headers=HEADERS, timeout=15)
            response.raise_for_status()
            return parse_html(response.content)
        except requests.exceptions.RequestException:
            print(f"ar5iv 변환본 없음. arXiv PDF Export 서버로 폴백합니다: {arxiv_id}")
            
            pdf_url = f"https://export.arxiv.org/pdf/{arxiv_id}.pdf"
            time.sleep(random.uniform(1.0, 2.0))
            try:
                pdf_response = requests.get(pdf_url, headers=HEADERS, timeout=15)
                pdf_response.raise_for_status()
                return parse_pdf(pdf_response.content)
            except Exception as e:
                return f"arXiv PDF 다운로드 실패: {e}"

    # ==========================================
    # 일반 웹 URL
    # ==========================================
    def fetch_general_url(url: str) -> str:
        """일반 URL의 Content-Type을 분석하여 알맞은 파서를 호출한다."""
        print(f"일반 웹 스크래핑 시도: {url}")
        
        time.sleep(random.uniform(1.0, 3.0)) # 매너 딜레이
        
        try:
            response = requests.get(url, headers=HEADERS, timeout=15)
            response.raise_for_status()
            
            content_type = response.headers.get('Content-Type', '').lower()
            
            if 'application/pdf' in content_type or url.lower().endswith('.pdf'):
                return parse_pdf(response.content)
            elif 'text/html' in content_type:
                return parse_html(response.content)
            else:
                return f"❌ 지원하지 않는 포맷입니다: {content_type}"
        except Exception as e:
            return f"❌ 일반 웹 다운로드/파싱 실패: {e}"

    # ==========================================
    # 통합 컨트롤러
    # ==========================================
    def get_paper_content(url: str, arxiv_id: str = None) -> str:
        """
        최상위 래퍼 함수. 로컬 캐시를 최우선으로 확인한 뒤, 
        arXiv 여부에 따라 최적의 라우팅 경로를 선택한다.
        """
        identifier = arxiv_id if arxiv_id else url
        if not identifier:
            return "❌ URL 또는 ArXiv ID가 제공되지 않았습니다."
            
        cache_path = get_cache_path(identifier)
        if os.path.exists(cache_path):
            print(f"📦 [캐시 적중] 디스크에서 불러옵니다: {identifier}")
            with open(cache_path, 'r', encoding='utf-8') as f:
                return f.read()

        text_content = ""
        if arxiv_id:
            text_content = fetch_arxiv_pipeline(arxiv_id)
        else:
            if not can_fetch(url):
                return f"❌ robots.txt 접근 거부: {url}"
            text_content = fetch_general_url(url)

        if text_content and not text_content.startswith("❌"):
            with open(cache_path, 'w', encoding='utf-8') as f:
                f.write(text_content)
            return text_content
            
        return text_content

# ==========================================
# 🧪 테스트 실행부
# ==========================================
if __name__ == "__main__":
    # S2AG 데이터셋에서 추출했다고 가정한 데이터 예시
    test_cases = [
        {
            "title": "Attention Is All You Need",
            "url": "https://arxiv.org/abs/1706.03762",
            "arxiv_id": "1706.03762" # ArXiv 논문
        },
        {
            "title": "Some Open Access PDF",
            "url": "https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf",
            "arxiv_id": None # 일반 웹 PDF
        }
    ]

    for paper in test_cases:
        print(f"\n--- 📝 처리 시작: {paper['title']} ---")
        content = get_paper_content(url=paper['url'], arxiv_id=paper['arxiv_id'])
        # 결과물의 첫 200자만 출력
        print("결과 샘플:", content[:200].replace('\n', ' '), "...\n")