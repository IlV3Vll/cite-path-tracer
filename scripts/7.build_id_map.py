"""
FAISS 인덱스(kuju)를 만들 때 사용한 것과 동일한 순서로 id_map.npy를 생성한다.

전제: embedding_part_0000.parquet ~ embedding_part_0134.parquet 파일을
      "파일명 순서대로" 이어붙인 순서 == FAISS에 벡터를 add()한 순서.
      (각 파일 내부의 row 순서도 그대로 유지된다고 가정)

실행:
    python build_id_map.py
"""
import glob
import os
import duckdb
import numpy as np

EMBEDDINGS_CHUNK_DIR = os.getenv(
    "EMBEDDINGS_CHUNK_DIR", "data/processed/embeddings_chunks"
)
OUTPUT_PATH = os.getenv("FAISS_ID_MAP_PATH", "./kuju_id_map.npy")


def main():
    pattern = os.path.join(EMBEDDINGS_CHUNK_DIR, "embedding_part_*.parquet")
    files = sorted(glob.glob(pattern))  # 0000, 0001, ... 0134 순서 보장 (zero-padded)
    if not files:
        raise FileNotFoundError(f"파일을 못 찾았습니다: {pattern}")

    con = duckdb.connect()
    ids = []
    for f in files:
        rows = con.execute(f"SELECT id FROM read_parquet('{f}')").fetchall()
        ids.extend(r[0] for r in rows)
        print(f"{os.path.basename(f)}: {len(rows)}개 누적 {len(ids)}개")

    id_array = np.array(ids, dtype=object)
    np.save(OUTPUT_PATH, id_array)
    print(f"✅ 저장 완료: {OUTPUT_PATH} (총 {len(id_array)}개, FAISS 인덱스의 ntotal과 반드시 같아야 함)")


if __name__ == "__main__":
    main()