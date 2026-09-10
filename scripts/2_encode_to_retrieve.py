import duckdb
import pyarrow.parquet as pq
from sentence_transformers import SentenceTransformer

# 1. 초기 세팅
model = SentenceTransformer('allenai/specter2_base')
con = duckdb.connect('papers_graph.duckdb')
con.execute("INSTALL vss; LOAD vss;")
con.execute("""
    CREATE TABLE IF NOT EXISTS embeddings_specter2 (
        paper_id VARCHAR PRIMARY KEY,
        embedding FLOAT[768]
    );
""")

parquet_file = "data/processed/dataset.parquet"
safe_file_path = parquet_file.replace("'", "''")

# 2. PyArrow를 이용한 스트리밍 객체 생성
# 파일을 메모리에 다 올리지 않고 껍데기(메타데이터)만 읽습니다.
parquet_file = pq.ParquetFile(safe_file_path)
batch_size = 10000 # 한 번에 1만 건씩 처리

print("임베딩 및 스트리밍 적재 시작...")

# 3. iter_batches()로 데이터를 스트리밍하며 루프 돌기
for i, batch in enumerate(parquet_file.iter_batches(batch_size=batch_size)):
    
    # Arrow 포맷의 청크를 익숙한 Pandas DataFrame으로 변환
    df_chunk = batch.to_pandas()
    
    # 텍스트 결측치(Null) 방어 로직 (중요)
    df_chunk['title'] = df_chunk['title'].fillna('')
    df_chunk['abstract'] = df_chunk['abstract'].fillna('')
    
    # 임베딩 수행
    texts = df_chunk['title'] + " " + df_chunk['abstract']
    df_chunk['embedding'] = model.encode(texts.tolist()).tolist()
    
    # 추출한 ID와 임베딩을 DuckDB에 삽입 (df_chunk 메모리는 이 루프가 끝나면 자동으로 비워짐)
    vectors_df = df_chunk[['paper_id', 'embedding']]
    con.execute("INSERT INTO embeddings_specter2 SELECT * FROM vectors_df")
    
    print(f"{i+1}번째 청크 처리 완료 (누적 {(i+1)*batch_size}건)")

print("\n모든 데이터 적재 완료! 벡터 인덱스를 생성합니다...")
con.execute("""
    CREATE INDEX IF NOT EXISTS specter_idx 
    ON embeddings_specter2 
    USING HNSW (embedding)
    WITH (metric = 'cosine');
""")
print("파이프라인 구축 완료")