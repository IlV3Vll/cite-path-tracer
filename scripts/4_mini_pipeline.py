import duckdb
import faiss
import kuzu
import numpy as np
import pandas as pd
import time
import os

# 1. 파일 경로 설정
sample_file = "data/processed/embeddings_chunks/embedding_part_0081.parquet"
original_file = "data/processed/dataset.parquet"
kuzu_db_path = "data/processed/poc_kuzu_db"

print("=== [Step 1] DuckDB로 원본 메타데이터와 임베딩 Join ===")
start_time = time.time()

# DuckDB 메모리 DB 생성
con = duckdb.connect(database=':memory:')

# 🚀 해결된 부분: read_parquet() 함수를 명시적으로 사용
query = f"""
SELECT 
    e.id, 
    o.title, 
    o.abstract, 
    e.embedding 
FROM read_parquet('{sample_file}') AS e
JOIN read_parquet('{original_file}') AS o 
ON e.id = o.id
"""

df = con.query(query).df()

print(f"✅ 데이터 로드 및 Join 완료: {len(df):,}건 (소요시간: {time.time() - start_time:.2f}초)")

print("\n=== [Step 2] FAISS를 이용한 가상 인용 엣지 생성 ===")
start_time = time.time()
# 임베딩 리스트를 2D NumPy 배열(float32)로 변환
embeddings = np.vstack(df['embedding'].values).astype('float32')
dimension = embeddings.shape[1]

# FAISS 인덱스 생성 (SPECTER2는 정규화되어 있으므로 내적(IP)이 곧 코사인 유사도)
index = faiss.IndexFlatIP(dimension)
index.add(embeddings)

# 각 논문당 가장 유사한 상위 4개 검색 (1위는 자기 자신이므로 제외)
K = 4
distances, indices = index.search(embeddings, K)

# FAISS 인덱스를 실제 논문 id로 매핑하여 엣지 리스트 생성
paper_ids = df['id'].values
edges = []

for i in range(len(paper_ids)):
    src_id = paper_ids[i]
    for j in range(1, K): # 0번(본인) 제외, 1~3위
        target_idx = indices[i][j]
        target_id = paper_ids[target_idx]
        score = float(distances[i][j])
        # 유사도 0.7 이상만 엣지로 취급 (임계값 설정)
        if score > 0.7:
            edges.append((src_id, target_id, score))

edges_df = pd.DataFrame(edges, columns=['FROM', 'TO', 'score'])
print(f"✅ 가상 인용 엣지 추출 완료: {len(edges_df):,}개 (소요시간: {time.time() - start_time:.2f}초)")

print("\n=== [Step 3] Kùzu 데이터베이스 구축 ===")
start_time = time.time()

# Kuzu의 COPY 기능을 위해 임시 Parquet로 저장
nodes_df = df[['id', 'title', 'abstract']]
nodes_df.to_parquet("temp_nodes.parquet")
edges_df.to_parquet("temp_edges.parquet")

import shutil
import os

# 👉 수정된 부분: 파일인지 폴더인지 확인하고 그에 맞게 삭제
if os.path.exists(kuzu_db_path):
    if os.path.isdir(kuzu_db_path):
        shutil.rmtree(kuzu_db_path)  # 폴더일 경우
    else:
        os.remove(kuzu_db_path)      # 파일일 경우

# Kuzu DB가 생성될 상위 폴더(data/processed/)가 없다면 미리 생성
os.makedirs(os.path.dirname(kuzu_db_path), exist_ok=True)

# Kuzu DB 구축
db = kuzu.Database(kuzu_db_path)
conn = kuzu.Connection(db)

# 스키마 정의
conn.execute("CREATE NODE TABLE Paper(id STRING, title STRING, abstract STRING, PRIMARY KEY (id))")
conn.execute("CREATE REL TABLE SIMILAR_TO(FROM Paper TO Paper, score DOUBLE)")

# 데이터 벌크 로드
conn.execute("COPY Paper FROM 'temp_nodes.parquet'")
conn.execute("COPY SIMILAR_TO FROM 'temp_edges.parquet'")
print(f"✅ Kùzu 그래프 구축 완료 (소요시간: {time.time() - start_time:.2f}초)")

print("\n=== [Step 4] Cypher 쿼리 테스트 (PoC 시연용) ===")

# 1. 제목이 똑같은 허수 데이터 제외하고 가장 유사도 높은 것 보기
print("\n[테스트 1: 제목이 서로 다르면서 유사도가 가장 높은 논문 Top 3]")
query1 = """
MATCH (a:Paper)-[e:SIMILAR_TO]->(b:Paper)
WHERE a.title <> b.title  // 제목이 완전히 똑같은 데이터 제외
RETURN a.title AS Source, b.title AS Similar_Paper, e.score AS Score
ORDER BY e.score DESC
LIMIT 3
"""
results1 = conn.execute(query1)
while results1.has_next():
    row = results1.get_next()
    print(f"• 기준 논문: {row[0]}")
    print(f"  -> 유사 논문: {row[1]} (유사도: {row[2]:.4f})\n")


# 2. 'Learning' 또는 'Data'가 포함된 실제 연구 논문의 추천 결과 보기
print("\n[테스트 2: AI/Data 관련 특정 논문의 추천 결과]")

# SQL의 ILIKE 대신 Cypher의 lower()와 CONTAINS 사용
query2 = """
MATCH (a:Paper)-[e:SIMILAR_TO]->(b:Paper)
WHERE (lower(a.title) CONTAINS 'learning' OR lower(a.title) CONTAINS 'data')
  AND a.title <> b.title
RETURN a.title AS Source, b.title AS Similar_Paper, e.score AS Score
ORDER BY e.score DESC
LIMIT 3
"""
results2 = conn.execute(query2)

while results2.has_next():
    row = results2.get_next()
    print(f"• 기준 논문: {row[0]}")
    print(f"  -> 유사 논문: {row[1]} (유사도: {row[2]:.4f})\n")

# 임시 파일 삭제
os.remove("temp_nodes.parquet")
os.remove("temp_edges.parquet")