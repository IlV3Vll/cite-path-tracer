"""
코퍼스 임베딩을 specter2_base -> nemotron-3-embed-1b로 재생성하는 1회성 스크립트.
실행: python script/reembed_corpus.py  (프로젝트 루트에서)
"""
import os
import sys
from pathlib import Path

# ./src를 sys.path에 추가 (프로젝트 루트 기준 상대경로)
ROOT_DIR = Path(__file__).resolve().parent.parent
SRC_DIR = ROOT_DIR / "src"
sys.path.insert(0, str(SRC_DIR))

import numpy as np
import faiss
from server.db import PaperDB

def main():
    db = PaperDB()
    cloud = db.cloud_embedder  # nemotron-3-embed-1b

    rows = db._con.execute("SELECT id, title, abstract FROM papers").fetchall()
    ids = [r[0] for r in rows]
    texts = [f"{title}\n{abstract or ''}" for _, title, abstract in rows]

    print(f"총 {len(ids)}개 논문 재임베딩 시작...")
    vecs = cloud.encode(texts, normalize_embeddings=True)

    index = faiss.IndexFlatIP(vecs.shape[1])
    index.add(vecs)

    faiss_index_path = os.getenv("FAISS_INDEX_PATH")
    faiss_id_map_path = os.getenv("FAISS_ID_MAP_PATH")

    faiss.write_index(index, faiss_index_path)
    np.save(faiss_id_map_path, np.array(ids))

    print(f"재임베딩 완료: {len(ids)}개 논문, 차원 {vecs.shape[1]}")
    print(f"저장 위치: {faiss_index_path}, {faiss_id_map_path}")

if __name__ == "__main__":
    main()