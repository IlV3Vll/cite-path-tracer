import os
import duckdb
import pyarrow.parquet as pq
import torch
from sentence_transformers import SentenceTransformer

# 1. 초기 세팅 및 디바이스 지정
device = 'cuda' if torch.cuda.is_available() else 'cpu'
model = SentenceTransformer('allenai/specter2_base', device=device)
sep = model.tokenizer.sep_token  # SPECTER2 구분자 ([SEP])

con = duckdb.connect('papers_graph.duckdb')
con.execute("INSTALL vss; LOAD vss;")
con.execute("""
    CREATE TABLE IF NOT EXISTS embeddings_specter2 (
        paper_id VARCHAR PRIMARY KEY,
        embedding FLOAT[768]
    );
""")

parquet_path = "data/processed/dataset.parquet"

# 2. PyArrow 스트리밍 (필요한 컬럼만 디스크에서 읽기)
parquet_file = pq.ParquetFile(parquet_path)
chunk_size = 5000  # DataFrame 청크 단위 (메모리 안정권)

print(f"디바이스: {device} | 임베딩 및 스트리밍 적재 시작...")

# 3. 필요한 컬럼만 추출하여 스트리밍
columns_to_read = ['paper_id', 'title', 'abstract']
total_processed = 0

for i, batch in enumerate(parquet_file.iter_batches(batch_size=chunk_size, columns=columns_to_read)):
    df_chunk = batch.to_pandas()
    
    # 결측치 방어
    df_chunk['title'] = df_chunk['title'].fillna('')
    df_chunk['abstract'] = df_chunk['abstract'].fillna('')
    
    # SPECTER 전용 포맷 적용: title + [SEP] + abstract
    texts = (df_chunk['title'] + sep + df_chunk['abstract']).tolist()
    
    # 임베딩 추출 (GPU 배치 크기 지정, numpy array로 변환 후 list)
    embeddings = model.encode(
        texts,
        batch_size=128,          # GPU VRAM에 맞게 64~256 조절
        show_progress_bar=False,
        convert_to_numpy=True,
        normalize_embeddings=True # 코사인 유사도 검색 시 정규화 권장
    )
    
    # 컬럼 교체
    df_chunk['embedding'] = list(embeddings)
    vectors_df = df_chunk[['paper_id', 'embedding']]
    
    # DuckDB 적재
    con.register('temp_vectors', vectors_df)
    con.execute("INSERT INTO embeddings_specter2 SELECT * FROM temp_vectors")
    con.unregister('temp_vectors')
    
    total_processed += len(df_chunk)
    print(f"[{i+1}청크 완료] 누적 {total_processed:,}건 적재")

# 4. HNSW 인덱스 생성
print("\n모든 데이터 적재 완료! 벡터 인덱스를 생성합니다...")
con.execute("""
    CREATE INDEX IF NOT EXISTS specter_idx 
    ON embeddings_specter2 
    USING HNSW (embedding)
    WITH (metric = 'cosine');
""")
con.close()
print("파이프라인 구축 완료")