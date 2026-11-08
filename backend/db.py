import os
import re
from functools import lru_cache

from dotenv import load_dotenv, find_dotenv

from backend.hybrid_path_mixin import HybridPathMixin
load_dotenv(find_dotenv())

import duckdb
import kuzu
import numpy as np
import faiss
from sentence_transformers import SentenceTransformer

DATASET_PARQUET_PATH = os.getenv("DATASET_PARQUET_PATH")
EMBEDDINGS_PARQUET_PATH = os.getenv("EMBEDDINGS_PARQUET_PATH")
FAISS_INDEX_PATH = os.getenv("FAISS_INDEX_PATH")
FAISS_ID_MAP_PATH = os.getenv("FAISS_ID_MAP_PATH")
KUZU_DB_PATH = os.getenv("KUZU_DB_PATH")
EMBEDDING_MODEL_NAME = os.getenv("EMBEDDING_MODEL_NAME")

ARXIV_URL_RE = re.compile(r"arxiv\.org/(?:abs|pdf)/([\w.\-]+?)(?:\.pdf)?(?:[?#]|$)", re.IGNORECASE)
ARXIV_DOI_RE = re.compile(r"10\.48550/arxiv\.([\w.\-]+)", re.IGNORECASE)

def _pick_url_and_arxiv_id(urls: list | None, doi: str | None) -> tuple[str | None, str | None]:
    urls = urls or []
    chosen_url = urls[0] if urls else None
    arxiv_id = None
    for u in urls:
        m = ARXIV_URL_RE.search(u)
        if m:
            arxiv_id = m.group(1)
            chosen_url = u
            break
    if not arxiv_id and doi:
        m = ARXIV_DOI_RE.search(doi)
        if m:
            arxiv_id = m.group(1)
    return chosen_url, arxiv_id

class PaperDB(HybridPathMixin):
    def __init__(self):
        print("[PaperDB] 데이터베이스 및 FAISS 인덱스 로드 중..")
        self._con = duckdb.connect(database=":memory:")
        self._con.execute(f"CREATE VIEW papers AS SELECT * FROM read_parquet('{DATASET_PARQUET_PATH}')")
        self._con.execute(f"CREATE VIEW embeddings AS SELECT * FROM read_parquet('{EMBEDDINGS_PARQUET_PATH}')")

        self._index = faiss.read_index(FAISS_INDEX_PATH)
        self._id_map = np.load(FAISS_ID_MAP_PATH, allow_pickle=True)

        self._kuzu_db = kuzu.Database(KUZU_DB_PATH)
        self._kuzu_conn = kuzu.Connection(self._kuzu_db)

        self._cache_con = duckdb.connect(database="vector_cache.duckdb", read_only=False)
        self._cache_con.execute("""
            CREATE TABLE IF NOT EXISTS chunk_vectors (
                chunk_hash VARCHAR PRIMARY KEY,
                vector FLOAT[768]
            )
        """)

        print(f"[PaperDB] 임베딩 모델({EMBEDDING_MODEL_NAME}) 초기 로드..")
        self._embedder = SentenceTransformer(EMBEDDING_MODEL_NAME)
        print("[PaperDB] 초기화 완료.")

    @property
    def embedder(self) -> SentenceTransformer:
        return self._embedder
    
    def _row_to_meta(self, row, cols) -> dict:
        meta = dict(zip(cols, row))
        url, arxiv_id = _pick_url_and_arxiv_id(meta.get("url"), meta.get("doi"))
        meta["url"] = url          
        meta["arxiv_id"] = arxiv_id
        return meta

    def get_paper_by_doi(self, doi: str) -> dict | None:
        cols = ["id", "title", "abstract", "doi", "url", "references"]
        select_cols = ", ".join([f'"{c}"' for c in cols])
        row = self._con.execute(
            f"SELECT {select_cols} FROM papers WHERE doi = ? LIMIT 1", [doi]
        ).fetchone()
        return self._row_to_meta(row, cols) if row else None

    def get_paper_by_id(self, paper_id: str) -> dict | None:
        cols = ["id", "title", "abstract", "doi", "url", "references"]
        select_cols = ", ".join([f'"{c}"' for c in cols])
        row = self._con.execute(
            f"SELECT {select_cols} FROM papers WHERE id = ? LIMIT 1", [paper_id]
        ).fetchone()
        return self._row_to_meta(row, cols) if row else None

    def get_references(self, paper_id: str, limit: int = 30) -> list[str]:
        row = self._con.execute(
            'SELECT "references" FROM papers WHERE id = ? LIMIT 1', [paper_id]
        ).fetchone()
        refs = (row[0] if row else None) or []
        return refs[:limit]
    
    def get_titles_by_ids(self, paper_ids: list[str]) -> list[str]:
        if not paper_ids:
            return []
        placeholders = ", ".join(["?"] * len(paper_ids))
        rows = self._con.execute(
            f'SELECT "title" FROM papers WHERE id IN ({placeholders})', 
            paper_ids
        ).fetchall()
        return [row[0] for row in rows if row[0]]
    
    def get_embedding_by_id(self, paper_id: str) -> np.ndarray | None:
        row = self._con.execute(
            "SELECT embedding FROM embeddings WHERE id = ? LIMIT 1", [paper_id]
        ).fetchone()
        if not row or row[0] is None:
            return None
        return np.asarray(row[0], dtype="float32").reshape(1, -1)

    def embed_query_text(self, text: str) -> np.ndarray:
        vec = self.embedder.encode(text, normalize_embeddings=True)
        return vec.reshape(1, -1).astype("float32")
    
    def embed_chunks_with_cache(self, chunks: list[str]) -> np.ndarray:
        import hashlib
        vectors = []
        for chunk in chunks:
            # 텍스트 해시 생성
            chunk_hash = hashlib.md5(chunk.encode('utf-8')).hexdigest()
            
            # 캐시 확인
            cached = self._cache_con.execute(
                "SELECT vector FROM chunk_vectors WHERE chunk_hash = ?", [chunk_hash]
            ).fetchone()
            
            if cached:
                vectors.append(cached[0])
            else:
                # 캐시에 없으면 임베딩 후 저장
                vec = self.embedder.encode(chunk, normalize_embeddings=True).astype("float32")
                self._cache_con.execute(
                    "INSERT INTO chunk_vectors VALUES (?, ?)", [chunk_hash, vec.tolist()]
                )
                vectors.append(vec)
                
        return np.array(vectors, dtype="float32")

    def _faiss_hits_to_papers(self, scores: np.ndarray, idxs: np.ndarray, exclude_id: str | None = None) -> list[dict]:
        results = []
        for score, row_idx in zip(scores, idxs):
            if row_idx < 0:
                continue
            paper_id = str(self._id_map[row_idx])
            if paper_id == exclude_id:
                continue
            meta = self.get_paper_by_id(paper_id)
            if meta:
                results.append({**meta, "score": float(score)})
        return results

    def similar_papers(self, query_text: str, k: int = 5) -> list[dict]:
        vec = self.embed_query_text(query_text)
        scores, idxs = self._index.search(vec, k)
        return self._faiss_hits_to_papers(scores[0], idxs[0])

    def similar_paper_ids(self, paper_id: str, k: int = 5) -> list[str]:
        vec = self.get_embedding_by_id(paper_id)
        if vec is None:
            meta = self.get_paper_by_id(paper_id)
            if not meta:
                return []
            query_text = f"{meta['title']}\n{meta.get('abstract') or ''}"
            vec = self.embed_query_text(query_text)

        scores, idxs = self._index.search(vec, k + 1)
        hits = self._faiss_hits_to_papers(scores[0], idxs[0], exclude_id=paper_id)
        return [h["id"] for h in hits[:k]]

@lru_cache(maxsize=1)
def get_paper_db() -> PaperDB:
    return PaperDB()

get_paper_db()