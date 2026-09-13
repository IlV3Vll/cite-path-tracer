import duckdb
import faiss
import kuzu
import numpy as np
import pandas as pd
import time
import os
import glob
import shutil

# 1. 파일 경로 설정
embeddings_pattern = "data/processed/embeddings_chunks/embedding_part_*.parquet"
original_file = "data/processed/dataset.parquet" # 로컬에 다운받은 원본 파일 경로로 수정하세요
kuzu_db_path = "data/processed/poc_kuzu_db"
faiss_index_path = "data/processed/global_faiss.index"

nodes_parquet = "data/processed/all_nodes.parquet"
edges_parquet = "data/processed/all_edges.parquet"

print("=== [Step 1] 전체 Node(논문 메타데이터) 병합 및 추출 ===")
start_time = time.time()
con = duckdb.connect(database=':memory:')

# DuckDB를 활용해 수많은 Parquet 파일을 한 번에 읽고 조인하여 단일 파일로 디스크에 바로 저장 (메모리 절약)
con.execute(f"""
COPY (
    SELECT e.id, o.title, o.abstract 
    FROM read_parquet('{embeddings_pattern}') AS e
    JOIN read_parquet('{original_file}') AS o 
    ON e.id = o.id
) TO '{nodes_parquet}' (FORMAT PARQUET);
""")
print(f"✅ 단일 Nodes 파일 생성 완료 (소요시간: {time.time() - start_time:.2f}초)")


# ==========================================
# [Step 2] FAISS 글로벌 인덱스 구축 (IVFPQ: 초고속 & 초경량 메모리 압축)
# ==========================================
print("\n=== [Step 2] FAISS 글로벌 인덱스 구축 (배치 처리) ===")
start_time = time.time()
dimension = 768

nlist = 4096  
m = 64        
quantizer = faiss.IndexFlatIP(dimension)

global_index = faiss.IndexIVFPQ(quantizer, dimension, nlist, m, 8, faiss.METRIC_INNER_PRODUCT)

chunk_files = sorted(glob.glob(embeddings_pattern))
all_paper_ids = []

# 2. 인덱스 훈련 (Train)
print("  -> FAISS 인덱스 훈련(Train) 중... (메모리 최적화)")
sample_dfs = []
for i in range(min(3, len(chunk_files))):
    df_temp = con.query(f"SELECT embedding FROM read_parquet('{chunk_files[i]}')").df()
    # 🚀 수정됨: .values 대신 .tolist() 사용 후 vstack
    temp_embeddings = np.vstack(df_temp['embedding'].tolist()).astype('float32')
    sample_dfs.append(temp_embeddings)

sample_embeddings = np.vstack(sample_dfs) # 리스트에 담긴 2D 배열들을 하나로 합침
global_index.train(sample_embeddings)
print("  -> 훈련 완료. 전체 데이터 적재 시작...")

# 3. 데이터 적재
for chunk_idx, chunk_file in enumerate(chunk_files):
    df_chunk = con.query(f"SELECT id, embedding FROM read_parquet('{chunk_file}')").df()
    all_paper_ids.extend(df_chunk['id'].tolist())
    
    # 🚀 수정됨: .values 대신 .tolist() 사용
    embeddings = np.vstack(df_chunk['embedding'].tolist()).astype('float32')
    global_index.add(embeddings)

faiss.write_index(global_index, faiss_index_path)
print(f"✅ FAISS 인덱스 구축 완료: 총 {len(all_paper_ids):,}건 (소요시간: {time.time() - start_time:.2f}초)")

# ==========================================
# [Step 3] 가상 인용 Edge 추출 (초고속 검색)
# ==========================================
print("\n=== [Step 3] 전체 가상 인용 Edge 추출 ===")
start_time = time.time()
K = 4
threshold = 0.7

global_index.nprobe = 64 
edges_list = []

for chunk_idx, chunk_file in enumerate(chunk_files):
    df_chunk = con.query(f"SELECT id, embedding FROM read_parquet('{chunk_file}')").df()
    
    # 🚀 수정됨: .values 대신 .tolist() 사용
    chunk_embeddings = np.vstack(df_chunk['embedding'].tolist()).astype('float32')
    
    distances, indices = global_index.search(chunk_embeddings, K)
    
    src_ids = df_chunk['id'].values
    for i in range(len(src_ids)):
        src_id = src_ids[i]
        for j in range(1, K):
            target_idx = indices[i][j]
            target_id = all_paper_ids[target_idx]
            score = float(distances[i][j])
            
            if score > threshold:
                edges_list.append((src_id, target_id, score))
                
    if (chunk_idx + 1) % 10 == 0:
        print(f"  ... {chunk_idx + 1}/{len(chunk_files)} 개 청크 검색 완료 (현재까지 엣지 수: {len(edges_list):,})")

pd.DataFrame(edges_list, columns=['FROM', 'TO', 'score']).to_parquet(edges_parquet)
print(f"✅ Edges 추출 완료: 총 {len(edges_list):,}개 (소요시간: {time.time() - start_time:.2f}초)")
# ==========================================
# [Step 4] Kùzu 그래프 데이터베이스 대량 적재 (COPY)
# ==========================================
print("\n=== [Step 4] Kùzu 그래프 데이터베이스 대량 적재 (COPY) ===")
start_time = time.time()

# 기존 DB 삭제 (초기화)
if os.path.exists(kuzu_db_path):
    if os.path.isdir(kuzu_db_path):
        shutil.rmtree(kuzu_db_path)
    else:
        os.remove(kuzu_db_path)
os.makedirs(os.path.dirname(kuzu_db_path), exist_ok=True)

db = kuzu.Database(kuzu_db_path)
kuzu_conn = kuzu.Connection(db)

# 스키마 정의
kuzu_conn.execute("CREATE NODE TABLE Paper(id STRING, title STRING, abstract STRING, PRIMARY KEY (id))")
kuzu_conn.execute("CREATE REL TABLE SIMILAR_TO(FROM Paper TO Paper, score DOUBLE)")

# 노드와 엣지 대량 병렬 로드 (가장 빠른 방식)
print("  -> 노드 데이터 로드 중...")
kuzu_conn.execute(f"COPY Paper FROM '{nodes_parquet}'")

print("  -> 엣지 데이터 로드 중...")
kuzu_conn.execute(f"COPY SIMILAR_TO FROM '{edges_parquet}'")

print(f"✅ Kùzu DB Bulk Insert 완료! (소요시간: {time.time() - start_time:.2f}초)")

print("\n🎉 모든 파이프라인이 성공적으로 종료되었습니다!")